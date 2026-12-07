import shutil
import tempfile
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from app import attachments, db, send_queue
from app.channels.dingtalk import self_info
from app.channels.dingtalk import listener
from app.channels.dingtalk.directory import directory
from app.channels.dingtalk.dws import client, DwsError
from app.config import settings
from app.models import Attachment, Channel, DingTalkChat, Message, MessageType, SendStatus, SendTask, Suggestion

_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='dingtalk-send')


def enqueue(session, group_id, content, attachment_ids, operator, sug, mentions):
    if not settings.dingtalk_enabled or not listener.status()['logged_in']:
        raise send_queue.SendRejected(send_queue.not_sent('钉钉账号没登录'))
    allowed = {x.strip() for x in settings.dingtalk_send_allow_chats.split(',') if x.strip()}
    if allowed and group_id not in allowed:
        raise send_queue.SendRejected(send_queue.not_sent('钉钉发送目前只开放测试群'))
    chat = session.get(DingTalkChat, group_id)
    if not chat or not chat.in_group:
        raise send_queue.SendRejected(send_queue.not_sent('工作台的钉钉账号不在这个群里'))
    if not content.strip() and not attachment_ids:
        raise send_queue.SendRejected('没有要发送的内容')
    send_queue._check_group_rate(session, group_id)
    task = SendTask(suggestion_id=sug.id if sug else None, channel=Channel.DINGTALK, group_id=group_id,
                    group_name=chat.name or group_id, content=content, attachment_ids=[str(a) for a in attachment_ids] or None,
                    mentions=mentions or None, created_by=operator, created_at=send_queue._now(),
                    assigned_agent='dingtalk-account', agent_id='dingtalk-account')
    session.add(task)
    session.flush()
    send_queue._sync(session, task)
    if sug:
        sug.delivery = 'agent'
    return task


def kick(task_id):
    _executor.submit(send, task_id)


def kick_recall(task_id):
    _executor.submit(recall, task_id)


def resume():
    with db.SessionLocal() as session:
        ids = list(session.scalars(select(SendTask.id).where(SendTask.channel == Channel.DINGTALK,
                                                              SendTask.status == SendStatus.QUEUED)))
    for task_id in ids:
        kick(task_id)


def _result(task_id):
    if not task_id:
        raise ValueError('钉钉没有返回发送任务编号')
    for i in range(15):
        try:
            result = client.send_status(task_id)
        except DwsError:
            return None
        if result['status'] == 'failed':
            raise ValueError(result.get('error') or '钉钉发送失败')
        if result['status'] == 'sent' and result.get('message_id'):
            return result['message_id']
        if i < 14:
            time.sleep(1)
    return None


def _record(session, task, chat, me, external_id, typ, content, att):
    existing = session.scalar(select(Message).where(Message.channel == Channel.DINGTALK, Message.external_id == external_id))
    if not existing:
        try:
            with session.begin_nested():
                session.add(Message(channel=Channel.DINGTALK, external_id=external_id, group_id=task.group_id,
                    group_name=task.group_name, is_external_group=chat.external, sender_id=me.get('open_dingtalk_id') or '',
                    sender_name=me.get('user_name'), msg_type=typ, content=content, sent_at=send_queue._now(),
                    attachment_id=att.id if att else None, raw={'source': 'workbench', 'send_task_id': str(task.id)}))
                session.flush()
            return
        except IntegrityError:
            existing = session.scalar(select(Message).where(Message.channel == Channel.DINGTALK, Message.external_id == external_id))
            if not existing:
                raise
    existing.raw = {'source': 'workbench', 'send_task_id': str(task.id)}
    existing.attachment_id = att.id if att else None
    if att:  # 群里事件先到、先存了一份：发出去的图片文件按工作台这边的类型和文字
        existing.msg_type, existing.content = typ, content


def send(task_id):
    with db.SessionLocal() as session:
        task = session.get(SendTask, task_id)
        if not task or task.channel != Channel.DINGTALK:
            return
        claimed = session.execute(update(SendTask).where(SendTask.id == task_id, SendTask.status == SendStatus.QUEUED)
                                  .values(status=SendStatus.SENDING, claimed_at=send_queue._now())).rowcount
        if not claimed:
            session.rollback()
            return
        session.refresh(task)
        send_queue._sync(session, task)
        session.commit()
        try:
            chat = session.get(DingTalkChat, task.group_id)
            if not settings.dingtalk_enabled or not listener.status()['logged_in'] or not chat or not chat.in_group:
                raise ValueError('钉钉账号未登录或不在这个群里')
            me = self_info(session)
            parts = []
            if task.content.strip():
                text, at_ids, warnings = _with_mentions(session, task.group_id, task.content, task.mentions)
                task.warning = '；'.join(warnings) or None
                parts.append(('文字', text, at_ids, None))
            quoted = session.get(Message, task.quote_message_id) if task.quote_message_id else None
            for i, aid in enumerate(task.attachment_ids or [], 1):
                parts.append((f'第 {i} 个附件', None, None, session.get(Attachment, uuid.UUID(aid))))
            for index, (label, text, ids, att) in enumerate(parts, 1):
                try:
                    if label == '文字':
                        key = f'{task.id}-{index}'
                        open_task, external_id = (_reply(task, quoted, text, ids, key) if quoted is not None else
                                                  (client.send_text(task.group_id, _markdown(text), ids, key), None))
                        typ, content = MessageType.TEXT, send_queue.sent_text(session, task)
                    else:
                        if not att:
                            raise ValueError('附件不存在')
                        with tempfile.TemporaryDirectory() as temp:
                            path = Path(temp) / attachments.clean_name(att.filename)
                            shutil.copyfile(attachments.path_of(att.id), path)
                            open_task = client.send_file(task.group_id, path, f'{task.id}-{index}')
                        typ = MessageType.IMAGE if att.is_image else MessageType.FILE
                        content = '[图片]' if att.is_image else '[文件] ' + att.filename
                    if label != '文字' or not external_id:
                        external_id = _result(open_task)
                    task.external_ids = (task.external_ids or []) + [external_id or 'task:' + open_task]
                    if external_id:
                        _record(session, task, chat, me, external_id, typ, content, att)
                    else:
                        task.warning = '；'.join(filter(None, (task.warning, '发送结果待确认')))
                    session.commit()
                except Exception as exc:
                    raise RuntimeError(f'{"已有消息发出，" if task.external_ids else ""}{label}没发出：{exc}') from exc
            task.status, task.finished_at, task.error = SendStatus.SENT, send_queue._now(), None
        except Exception as exc:
            session.rollback()
            task = session.get(SendTask, task_id)
            task.status, task.finished_at, task.error = SendStatus.FAILED, send_queue._now(), str(exc)
        send_queue._sync(session, task)
        session.commit()


def _with_mentions(session, group_id, content, mentions):
    """把「@名字」换成钉钉的 <@编号>，返回 (正文, 要 @ 的编号, 没 @ 上的提示)。

    @ 要用 openDingTalkId：在群里发过言的人用消息里的发言人编号；成员名单里带 openDingtalkId 的也行。
    只有 memberDingtalkId 的不能拿来 @（12-02 实测），这些人按普通文字发、提示没提醒到。
    """
    text, at_ids, warnings = content, [], []
    if not mentions:
        return text, at_ids, warnings
    spoke = set(session.scalars(select(Message.sender_id).where(
        Message.channel == Channel.DINGTALK, Message.group_id == group_id).distinct()))
    try:
        members = directory.members(group_id)
    except Exception:
        members = {}
    for mention in mentions:
        name, user_id = mention.get('name', ''), mention.get('user_id') or mention.get('open_dingtalk_id')
        if not user_id or (user_id not in spoke and not (members.get(user_id) or {}).get('open')):
            warnings.append(f'未能提醒 {name}')
        else:
            text = text.replace('@' + name, f'<@{user_id}>', 1)
            at_ids.append(user_id)
    return text, at_ids, warnings


def edit_block(task):
    """这条能不能在钉钉里直接改（「重新编辑」）：能改返回 None，不能改返回原因。

    只能改本账号发的 Markdown 文字消息（dws chat message edit）；引用回复按纯文本发的、图片文件都改不了。
    """
    if task.channel != Channel.DINGTALK or task.status != SendStatus.SENT:
        return '只有已发到钉钉群的消息能修改'
    if task.recall_status in ('queued', 'recalling', 'recalled', 'partial'):
        return '已撤回或正在撤回的消息不能修改'
    if not task.content.strip():
        return '这条没有文字，图片和文件改不了'
    if task.quote_mode == 'native':
        return '钉钉的引用回复改不了，可以撤回后重新编辑'
    text_id = (task.external_ids or [None])[0]
    if not text_id or text_id.startswith('task:'):
        return '还没确认这条在钉钉里的编号，改不了'
    return None


def edit(session, task, content, mentions, staff_name):
    """直接改群里那条文字消息，改完同步发送记录和聊天记录。调用方负责 commit。"""
    reason = edit_block(task)
    if reason:
        raise send_queue.ReportConflict(reason)
    if not settings.dingtalk_enabled or not listener.status()['logged_in']:
        raise send_queue.SendRejected('钉钉账号没登录，改不了')
    text, at_ids, warnings = _with_mentions(session, task.group_id, content, mentions)
    message_id = task.external_ids[0]
    try:
        client.edit_text(task.group_id, message_id, _markdown(text), at_ids)
    except DwsError as exc:
        raise send_queue.ReportConflict(f'钉钉没改成：{exc.message[:200]}') from exc
    task.content, task.mentions = content, mentions or None
    task.warning = '；'.join(warnings) or None
    task.edited_at, task.edited_by = send_queue._now(), staff_name
    msg = session.scalar(select(Message).where(Message.channel == Channel.DINGTALK, Message.external_id == message_id))
    if msg is not None:
        msg.content = send_queue.sent_text(session, task)
        msg.raw = {**(msg.raw or {}), 'edited_at': task.edited_at.isoformat(), 'edited_by': staff_name}
    if task.suggestion_id:
        sug = session.get(Suggestion, task.suggestion_id)
        if sug is not None and sug.final_content is not None:
            sug.final_content = content


def _markdown(text):
    # 普通发送按 Markdown 显示，换行要写成两个空格加换行
    return text.replace('\n', '  \n')


def _reply(task, quoted, text, at_ids, key):
    """钉钉引用回复；引用不了（原消息没有编号、命令报错）就在开头写明引用的话、按普通消息发出。"""
    from app import quotes
    reason = None
    if quoted.external_id and quoted.sender_id:
        try:
            open_task, message_id = client.reply_text(task.group_id, quoted.external_id, quoted.sender_id, text, at_ids, key)
            if open_task or message_id:
                task.quote_mode = 'native'
                return open_task, message_id
            reason = '钉钉没有返回发送编号'
        except DwsError as exc:
            reason = exc.message
    else:
        reason = '找不到原消息'
    task.quote_mode = 'text'
    task.warning = '；'.join(filter(None, (task.warning, f'钉钉没能引用原消息（{reason[:80]}），改成在开头写明引用的话')))
    return client.send_text(task.group_id, _markdown(quotes.prefix(quoted) + text), at_ids, key + '-q'), None


def update_recall(session, task):
    ids = task.external_ids or []
    messages = list(session.scalars(select(Message).where(Message.channel == Channel.DINGTALK, Message.external_id.in_(ids)))) if ids else []
    gone = [m for m in messages if m.recalled_at]
    if not gone:
        return
    task.recall_status = 'recalled' if len(gone) == len(ids) else 'partial'
    task.recall_finished_at = send_queue._now()
    task.recall_error = None if task.recall_status == 'recalled' else '只撤回了一部分，请到群里看一下'
    if any(m.msg_type == MessageType.TEXT for m in gone) or (not task.content.strip() and gone):
        send_queue._after_recall(session, task)


def recall(task_id):
    with db.SessionLocal() as session:
        task = session.get(SendTask, task_id)
        if not task or task.channel != Channel.DINGTALK or task.recall_status != 'recalling':
            return
        errors = []
        for external_id in task.external_ids or []:
            msg = session.scalar(select(Message).where(Message.channel == Channel.DINGTALK, Message.external_id == external_id))
            if msg and msg.recalled_at:
                continue
            try:
                if external_id.startswith('task:'):
                    raise ValueError('发送结果待确认，无法撤回')
                client.recall(task.group_id, external_id)
                if msg:
                    msg.recalled_at = send_queue._now()
                session.commit()
            except Exception as exc:
                errors.append(str(exc))
        update_recall(session, task)
        if errors:
            task.recall_error = '；'.join(errors)
            if task.recall_status != 'partial':
                task.recall_status = 'failed'
        elif not task.external_ids:
            task.recall_status, task.recall_error = 'failed', '没有可撤回的消息'
        task.recall_finished_at = send_queue._now()
        session.commit()
