import copy
import json
import logging
from datetime import datetime, timezone

from app.models import Channel, MessageType
from app.schemas import MessageIn

log = logging.getLogger(__name__)


def _body(value):
    if isinstance(value, dict):
        return value
    try:
        return json.loads(value or '{}')
    except (ValueError, TypeError):
        return {}


def _post(body):
    body = body.get('zh_cn', body)
    lines = [body.get('title', '')]
    for line in body.get('content', []):
        parts = []
        for item in line:
            tag = item.get('tag')
            if tag == 'a':
                parts.append(item.get('text', '') + (' ' + item['href'] if item.get('href') else ''))
            elif tag == 'at':
                parts.append('@' + (item.get('user_name') or item.get('name') or ''))
            elif tag in ('text', 'md', 'code_block'):
                parts.append(item.get('text') or item.get('content') or '')
            elif tag in ('img', 'media'):
                parts.append('[图片]' if tag == 'img' else '[视频]')
        lines.append(''.join(parts))
    return '\n'.join(line for line in lines if line)


def content_of(message):
    kind = message.get('message_type') or message.get('msg_type') or ''
    body = _body(message.get('content') or (message.get('body') or {}).get('content'))
    if kind == 'text':
        text = body.get('text', '')
        for mention in message.get('mentions') or []:
            text = text.replace(mention.get('key', ''), '@' + (mention.get('name') or '')) if mention.get('key') else text
        return MessageType.TEXT, text
    if kind == 'post':
        return MessageType.TEXT, _post(body)
    types = {'image': (MessageType.IMAGE, '图片'), 'file': (MessageType.FILE, '文件'),
             'media': (MessageType.VIDEO, '视频'), 'audio': (MessageType.OTHER, '语音'),
             'sticker': (MessageType.OTHER, '表情'), 'interactive': (MessageType.OTHER, '卡片'),
             'share_chat': (MessageType.OTHER, '群名片'), 'share_user': (MessageType.OTHER, '个人名片'),
             'merge_forward': (MessageType.OTHER, '合并转发')}
    typ, label = types.get(kind, (MessageType.OTHER, '其他消息'))
    title = body.get('file_name') or body.get('title') or (body.get('header') or {}).get('title') or ''
    if isinstance(title, dict):
        title = title.get('content', '')
    return typ, f'[{label}]' + (f' {title}' if title and kind in ('file', 'media', 'interactive') else '')


def to_message_in(event, directory):
    envelope = copy.deepcopy(event)
    envelope.get('header', {}).pop('token', None)
    data = envelope.get('event', envelope)
    message = data.get('message') or {}
    if message.get('chat_type') != 'group':
        log.debug('忽略非普通群消息')
        return None
    if (message.get('message_type') or message.get('msg_type')) == 'system':
        # 建群、改群名、拉人进群这类飞书系统提示，不是谁说的话，不进会话
        return None
    sender = data.get('sender') or {}
    sender_id = (sender.get('sender_id') or {}).get('open_id') or sender.get('id') or ''
    group_id = message['chat_id']
    name, external = directory.chat(group_id)
    members = directory.members(group_id, sender_id)
    typ, content = content_of(message)
    return MessageIn(channel=Channel.FEISHU, external_id=message['message_id'], group_id=group_id,
                     group_name=name, is_external_group=external, sender_id=sender_id,
                     sender_name=members.get(sender_id), msg_type=typ, content=content,
                     sent_at=datetime.fromtimestamp(int(message['create_time']) / 1000, timezone.utc), raw=envelope)
