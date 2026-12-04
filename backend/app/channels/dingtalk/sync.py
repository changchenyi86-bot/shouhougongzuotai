import logging
from datetime import datetime, timedelta, timezone
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from app import db, ingest
from app.channels.dingtalk import events, media
from app.channels.dingtalk.directory import directory
from app.channels.dingtalk.dws import client, DwsError
from app.config import settings
from app.models import Channel, DingTalkChat, Message, SendStatus, SendTask

log = logging.getLogger(__name__)


def now():
    return datetime.now(timezone.utc)


def internal_chat(chat):
    """公司内部群（钉钉群类型 INTERNAL）和「工作通知」会话：里面全是同事或系统通知。

    钉钉消息里没有发言人的企业，收进来同事的话都会被当成客户问题、开会话出建议，所以不设白名单时不收。
    """
    return chat is not None and (chat.external is False or (chat.name or '').startswith('工作通知'))


def receive_allowed(cid, chat=None):
    """设了 DINGTALK_RECEIVE_CHATS 就只收名单里的群（名单里的内部群也收）；没设就收账号所在的全部客户群。"""
    allowed = {x.strip() for x in settings.dingtalk_receive_chats.split(',') if x.strip()}
    if allowed:
        return cid in allowed
    return not internal_chat(chat)


def _ensure_chat(session, cid, title=None):
    chat = session.get(DingTalkChat, cid)
    if chat:
        return chat
    try:
        data = directory.groups().get(cid, {})
    except Exception as exc:
        log.warning('获取钉钉群信息失败 cid=%s: %s', cid, exc)
        data = {}
    # 群列表里查不到类型时当客户群：宁可多收一个群，也不漏客户消息
    chat = DingTalkChat(cid=cid, name=data.get('name') or title, external=data.get('external') is not False,
                        member_count=data.get('member_count'), in_group=True, joined_at=now())
    session.add(chat)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        chat = session.get(DingTalkChat, cid)
    return chat


def receive(session, raw, source='event'):
    n = events.normalize(raw, source)
    if not n or not receive_allowed(n['cid']):
        return False
    if n['recalled']:
        recall_event(session, n['message_id'])
        return False
    chat = _ensure_chat(session, n['cid'], n['title'])
    if not receive_allowed(n['cid'], chat):
        return False
    try:
        members = directory.members(n['cid'], n['sender_id'])
    except Exception as exc:
        log.debug('获取钉钉成员失败 cid=%s: %s', n['cid'], exc)
        members = {}
    data = events.to_message_in(n, chat.name, chat.external, members)
    member = members.get(n['sender_id']) or {}
    if member.get('corp_id'):
        data.raw['sender_corp_id'] = member['corp_id']
    msg, created = ingest.ingest(session, data)
    if created and media.wants_media(msg):
        media.submit(msg.id)
    return created


def recall_event(session, message_id):
    from app.channels.dingtalk.sending import update_recall
    msg = session.scalar(select(Message).where(Message.channel == Channel.DINGTALK, Message.external_id == message_id))
    if not msg:
        return
    msg.recalled_at = msg.recalled_at or now()
    session.flush()
    from app.ai import worker

    worker.after_recall(session, msg)  # 客户撤回的消息不再生成 AI 建议
    for task in session.scalars(select(SendTask).where(SendTask.channel == Channel.DINGTALK,
                            SendTask.group_id == msg.group_id, SendTask.status == SendStatus.SENT)):
        if message_id in (task.external_ids or []):
            update_recall(session, task)
    session.commit()


def sync_chat(session, cid, since=None):
    chat = session.get(DingTalkChat, cid)
    if not chat:
        raise ValueError('钉钉群不存在')
    since = since or now() - timedelta(hours=settings.dingtalk_backfill_hours)
    count = 0
    for obj in client.list_messages(cid, since):
        if not any(k in obj for k in ('openConversationId', 'open_conversation_id', 'conversation_id', 'conversationId', 'cid')):
            obj = {**obj, 'conversation_id': cid}
        count += bool(receive(session, obj, 'history'))
    chat = session.get(DingTalkChat, cid)
    chat.last_synced_at, chat.last_error = now(), None
    session.commit()
    return count


def discover(session):
    groups = client.my_groups()
    seen, new = set(), []
    for item in groups:
        cid = item.get('cid')
        if not cid:
            continue
        seen.add(cid)
        chat = session.get(DingTalkChat, cid)
        if not chat:
            chat = DingTalkChat(cid=cid, in_group=True, joined_at=now(), external=True)  # 类型不明当客户群
            session.add(chat)
            new.append(cid)
        elif not chat.in_group:
            chat.in_group, chat.left_at = True, None
        if item.get('name'):
            chat.name = item['name']
        if item.get('external') is not None:
            chat.external = bool(item['external'])
        chat.member_count = item.get('member_count')
    for chat in session.scalars(select(DingTalkChat).where(DingTalkChat.in_group.is_(True))).all():
        if chat.cid not in seen:
            chat.in_group, chat.left_at = False, now()
    session.commit()
    for cid in new:
        if receive_allowed(cid, session.get(DingTalkChat, cid)):
            try:
                sync_chat(session, cid)
            except Exception as exc:
                _record_error(session, cid, exc)
    return new


def _record_error(session, cid, exc):
    session.rollback()
    chat = session.get(DingTalkChat, cid)
    if chat:
        chat.last_error = str(exc)
        session.commit()
    log.warning('钉钉群同步失败 cid=%s: %s', cid, exc)


def _sync_groups(deep):
    from app.channels.dingtalk import listener
    if not settings.dingtalk_enabled or not listener.status()['logged_in']:
        return
    errors, successes = [], 0
    with db.SessionLocal() as session:
        if deep:
            try:
                discover(session)
            except Exception as exc:
                if not (isinstance(exc, DwsError) and listener.check_auth(exc)):
                    listener._state.update(detail=str(exc), poll_ok=False)
                return
        chats = session.scalars(select(DingTalkChat).where(DingTalkChat.in_group.is_(True))).all()
        for chat in chats:
            cid = chat.cid
            if not receive_allowed(cid, chat):
                continue
            last = session.scalar(select(func.max(Message.sent_at)).where(Message.channel == Channel.DINGTALK, Message.group_id == cid))
            last = last.replace(tzinfo=timezone.utc) if last and not last.tzinfo else last
            joined = chat.joined_at.replace(tzinfo=timezone.utc) if chat.joined_at and not chat.joined_at.tzinfo else chat.joined_at
            if not deep and not ((last and last >= now() - timedelta(hours=2)) or (joined and joined >= now() - timedelta(hours=1))):
                continue
            since = (last - timedelta(minutes=2)) if last else now() - timedelta(hours=settings.dingtalk_backfill_hours)
            if deep:
                since = max(since, now() - timedelta(hours=24))
            try:
                sync_chat(session, cid, since)
                successes += 1
            except Exception as exc:
                errors.append(exc)
                _record_error(session, cid, exc)
    if (errors and not successes and all(isinstance(e, DwsError) and (e.auth or e.suspect) for e in errors)
            and listener.check_auth(errors[-1])):
        return
    if not errors or successes:
        listener._state.update(poll_ok=True, detail=None)
    else:
        listener._state.update(poll_ok=False, detail=str(errors[-1]))


def poll():
    _sync_groups(False)


def reconcile():
    from app.channels.dingtalk import listener
    # 启动时 dws 一时没响应会停在未登录；没确认失效就每轮再试，确认失效的等人重新登录
    state = listener.status()
    if settings.dingtalk_enabled and not state['logged_in'] and not state['expired']:
        listener.start()
    _sync_groups(True)
