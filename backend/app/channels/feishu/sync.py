import logging
from datetime import datetime, timedelta, timezone
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from app import db, ingest, send_queue
from app.channels.feishu import events, media
from app.channels.feishu.client import get_client
from app.channels.feishu.directory import directory
from app.config import settings
from app.models import Channel, FeishuChat, Message, SendStatus, SendTask, SyncCursor

log = logging.getLogger(__name__)


def now():
    return datetime.now(timezone.utc)


def receive(session, event):
    data = events.to_message_in(event, directory)
    if not data:
        return False
    msg, created = ingest.ingest(session, data)
    if created and media.wants_media(msg):
        media.submit(msg.id)
    return created


def recall_event(session, message_id):
    msg = session.scalar(select(Message).where(Message.channel == Channel.FEISHU, Message.external_id == message_id))
    if not msg:
        return
    msg.recalled_at = msg.recalled_at or now()
    for task in session.scalars(select(SendTask).where(SendTask.channel == Channel.FEISHU,
                                                       SendTask.group_id == msg.group_id,
                                                       SendTask.status == SendStatus.SENT)):
        if message_id in (task.external_ids or []):
            send_queue.update_feishu_recall(session, task)
    session.commit()


def sync_chat(session, chat_id, start=None):
    chat = session.get(FeishuChat, chat_id)
    if chat is None:
        raise ValueError('飞书群不存在')
    client = get_client()
    if not client:
        raise ValueError('飞书未配置')
    start = start or now() - timedelta(hours=settings.feishu_backfill_hours)
    from app.channels.feishu.listener import status
    cursor = session.get(SyncCursor, 'feishu_tenant_' + settings.feishu_app_id)
    tenant = status().get('tenant_key') or (cursor.value if cursor else None)
    count = 0
    for item in client.list_messages(chat_id, start.timestamp(), now().timestamp()):
        sender = item.get('sender') or {}
        # 历史接口与事件的消息结构略有不同。
        event = {'header': {'tenant_key': tenant}, 'event': {'sender': {
            'sender_id': {'open_id': sender.get('id') or sender.get('open_id') or ''},
            'sender_type': sender.get('sender_type') or sender.get('type'), 'tenant_key': sender.get('tenant_key')},
            'message': {**item, 'chat_id': chat_id, 'chat_type': 'group'}}}
        count += bool(receive(session, event))
    chat = session.get(FeishuChat, chat_id)
    chat.last_synced_at, chat.last_error = now(), None
    session.commit()
    return count


BOT_MEMBERSHIP = ('im.chat.member.bot.added_v1', 'im.chat.member.bot.deleted_v1', 'im.chat.disbanded_v1')


def _ensure_chat(session, chat_id):
    """收到某个群的消息或群事件，说明机器人在群里。进群事件错过了（比如当时工作台没开）就在这里补登记，
    不然这个群能收消息却发不了。已登记的群不动，免得晚到的事件把已移出的群又标回「在群里」。"""
    if session.get(FeishuChat, chat_id) is not None:
        return
    chat = FeishuChat(chat_id=chat_id, bot_in=True, external=False, joined_at=now())
    try:
        chat.name, chat.external = directory.chat(chat_id)
    except Exception as exc:
        chat.last_error = str(exc)
    session.add(chat)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()


def handle_event(event_type, event):
    data = event.get('event', event)
    with db.SessionLocal() as session:
        tenant = (event.get('header') or {}).get('tenant_key')
        if tenant:
            key = 'feishu_tenant_' + settings.feishu_app_id
            cursor = session.get(SyncCursor, key)
            if not cursor:
                session.add(SyncCursor(key=key, value=tenant))
            else:
                cursor.value = tenant
            try:
                session.commit()
            except IntegrityError:
                session.rollback()
        if event_type == 'im.message.receive_v1':
            message = data.get('message') or {}
            if message.get('chat_type') == 'group' and message.get('chat_id'):
                _ensure_chat(session, message['chat_id'])
            receive(session, event)
            return
        if event_type == 'im.message.recalled_v1':
            recall_event(session, data.get('message_id'))
            return
        chat_id = data.get('chat_id')
        if not chat_id:
            return
        directory.invalidate(chat_id)
        if event_type not in BOT_MEMBERSHIP:
            _ensure_chat(session, chat_id)
        chat = session.get(FeishuChat, chat_id)
        if chat is None:
            chat = FeishuChat(chat_id=chat_id, bot_in=False, external=False)
            session.add(chat)
        if event_type == 'im.chat.member.bot.added_v1':
            chat.bot_in, chat.joined_at, chat.left_at = True, now(), None
            session.commit()
            try:
                chat.name, chat.external = directory.chat(chat_id)
                session.commit()
                sync_chat(session, chat_id)
            except Exception as exc:
                session.rollback()
                chat = session.get(FeishuChat, chat_id)
                chat.last_error = str(exc)
                session.commit()
                log.warning('飞书进群同步失败 chat=%s: %s', chat_id, exc)
        elif event_type in ('im.chat.member.bot.deleted_v1', 'im.chat.disbanded_v1'):
            chat.bot_in, chat.left_at = False, now()
            session.commit()
        elif event_type == 'im.chat.updated_v1':
            name, external = directory.chat(chat_id)
            chat.name, chat.external = name, external
            session.commit()


def reconcile():
    with db.SessionLocal() as session:
        ids = list(session.scalars(select(FeishuChat.chat_id).where(FeishuChat.bot_in.is_(True))))
        for chat_id in ids:
            try:
                last = session.scalar(select(func.max(Message.sent_at)).where(Message.channel == Channel.FEISHU, Message.group_id == chat_id))
                if last and last.tzinfo is None:
                    last = last.replace(tzinfo=timezone.utc)
                sync_chat(session, chat_id, last - timedelta(minutes=10) if last else None)
            except Exception as exc:
                session.rollback()
                chat = session.get(FeishuChat, chat_id)
                if chat:
                    chat.last_error = str(exc)
                    session.commit()
                log.warning('飞书群对账失败 chat=%s: %s', chat_id, exc)
