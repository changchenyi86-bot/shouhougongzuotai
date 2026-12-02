import logging
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from app import attachments, db
from app.channels.dingtalk.dws import client, pick
from app.channels.dingtalk.events import _body
from app.config import settings
from app.models import Message, MessageType

log = logging.getLogger(__name__)
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='dingtalk-media')


def media_info(raw):
    body = _body((raw or {}).get('content'))
    key = pick(body, 'mediaId', 'media_id', 'downloadCode', 'download_code')
    name = pick(body, 'fileName', 'file_name', 'name')
    return (key, name) if key else None


def wants_media(msg):
    return msg.msg_type in (MessageType.IMAGE, MessageType.FILE, MessageType.VIDEO) and bool(media_info(msg.raw))


def submit(message_id):
    _executor.submit(fetch, message_id)


def fetch(message_id):
    with db.SessionLocal() as session:
        msg = session.get(Message, message_id)
        if not msg or msg.attachment_id:
            return bool(msg)
        try:
            info = media_info(msg.raw)
            if not info:
                raise ValueError('没有可下载的内容')
            key, name = info
            with tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / attachments.clean_name(name or '附件')
                client.download(msg.group_id, msg.external_id, key, path)
                limit = attachments.max_bytes(msg.msg_type == MessageType.VIDEO)
                if path.stat().st_size > limit:
                    raise attachments.AttachmentTooLarge(f'文件超过 {limit // (1024 * 1024)}MB')
                att = attachments.save(session, path.read_bytes(), name or '附件', 'channel', limit=limit)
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
            log.warning('钉钉媒体下载失败 message=%s: %s', message_id, exc)
            return False
