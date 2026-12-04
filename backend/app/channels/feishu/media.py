import json
import logging
from concurrent.futures import ThreadPoolExecutor
from app import attachments, db
from app.channels.feishu.client import client_for_chat
from app.models import Message, MessageType
from app.config import settings

log = logging.getLogger(__name__)
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='feishu-media')


def media_info(raw):
    event = (raw or {}).get('event', raw or {})
    msg = event.get('message') or {}
    kind = msg.get('message_type') or msg.get('msg_type')
    body = msg.get('content') or (msg.get('body') or {}).get('content') or '{}'
    try:
        body = json.loads(body) if isinstance(body, str) else body
    except ValueError:
        return None
    if kind == 'post':
        # 一句话带截图（富文本）：按文字显示，下载第一张图挂在这条消息上（一条消息只能挂一个附件，其余的在飞书里看）
        keys = post_image_keys(body)
        return (keys[0], 'image', None) if keys else None
    if not isinstance(body, dict):
        return None
    key = body.get('image_key') if kind == 'image' else body.get('file_key')
    return (key, 'image' if kind == 'image' else 'file', body.get('file_name')) if key and kind in ('image', 'file', 'media') else None


def post_image_keys(body):
    """富文本里的图片编号，按出现顺序。"""
    if not isinstance(body, dict):
        return []
    body = body.get('zh_cn') or body.get('en_us') or body
    keys = []
    for line in body.get('content') or []:
        for item in line if isinstance(line, list) else []:
            if isinstance(item, dict) and item.get('tag') == 'img' and item.get('image_key'):
                keys.append(item['image_key'])
    return keys


def wants_media(msg):
    return (msg.msg_type in (MessageType.IMAGE, MessageType.FILE, MessageType.VIDEO, MessageType.TEXT)
            and media_info(msg.raw) is not None)


def submit(message_id):
    _executor.submit(fetch, message_id)


def fetch(message_id):
    with db.SessionLocal() as session:
        msg = session.get(Message, message_id)
        if not msg or msg.attachment_id:
            return bool(msg)
        info = media_info(msg.raw)
        client = client_for_chat(msg.group_id)
        try:
            if not info or not client:
                raise ValueError('没有可下载的内容或飞书未配置')
            key, kind, name = info
            data, downloaded_name = client.download_resource(msg.external_id, key, kind)
            limit = attachments.max_bytes(msg.msg_type == MessageType.VIDEO)
            att = attachments.save(session, data, downloaded_name or name or ('图片' if kind == 'image' else '文件'), 'channel', limit=limit)
            msg.attachment_id, msg.media_error = att.id, None
            session.commit()
            if settings.media_extract_enabled:
                from app.ai import media as ai_media, worker
                att.extract_status = 'pending'
                session.commit()
                worker.submit(ai_media.run, att.id)
            return True
        except Exception as exc:
            session.rollback()
            msg = session.get(Message, message_id)
            msg.media_error = f'下载失败：{exc}'
            session.commit()
            log.warning('飞书媒体下载失败 message=%s: %s', message_id, exc)
            return False
