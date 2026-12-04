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


def mention_id(mention):
    """@ 的人的 open_id：长连接事件里 id 是 {open_id, union_id, user_id}，查消息/历史接口里直接是字符串。"""
    value = mention.get('id')
    return (value.get('open_id') if isinstance(value, dict) else value) or ''


def mention_names(message, names=None):
    """消息里 @ 的人：key（@_user_1）→ 显示的名字。飞书给的是打码名时换成管理员填的真名。"""
    out = {}
    for mention in message.get('mentions') or []:
        if not mention.get('key'):
            continue
        name = mention.get('name') or ''
        out[mention['key']] = names(mention_id(mention), name) if names else name
    return out


def _post(body, mentioned=None):
    body = body.get('zh_cn') or body.get('en_us') or body
    mentioned = mentioned or {}
    lines = [body.get('title', '')]
    for line in body.get('content', []):
        parts = []
        for item in line:
            tag = item.get('tag')
            if tag == 'a':
                parts.append(item.get('text', '') + (' ' + item['href'] if item.get('href') else ''))
            elif tag == 'at':
                # 富文本里的 @ 记的是 key（@_user_1），名字以消息的 mentions 为准
                parts.append('@' + (mentioned.get(item.get('user_id')) or item.get('user_name') or item.get('name') or ''))
            elif tag in ('text', 'md', 'code_block'):
                parts.append(item.get('text') or item.get('content') or '')
            elif tag in ('img', 'media'):
                parts.append('[图片]' if tag == 'img' else '[视频]')
        lines.append(''.join(parts))
    return '\n'.join(line for line in lines if line)


def content_of(message, names=None):
    """(类型, 显示的文字)。names(open_id, 飞书给的名字) → 显示的名字，用来把打码名换成真名。"""
    kind = message.get('message_type') or message.get('msg_type') or ''
    body = _body(message.get('content') or (message.get('body') or {}).get('content'))
    mentioned = mention_names(message, names)
    if kind == 'text':
        text = body.get('text', '')
        for key in sorted(mentioned, key=len, reverse=True):  # @_user_10 先于 @_user_1
            text = text.replace(key, '@' + mentioned[key])
        return MessageType.TEXT, text
    if kind == 'post':
        return MessageType.TEXT, _post(body, mentioned)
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


def to_message_in(event, directory, names=None):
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
    if names is None:
        from app.channels.feishu.names import display as names
    typ, content = content_of(message, names)
    return MessageIn(channel=Channel.FEISHU, external_id=message['message_id'], group_id=group_id,
                     group_name=name, is_external_group=external, sender_id=sender_id,
                     sender_name=names(sender_id, members.get(sender_id)), msg_type=typ, content=content,
                     sent_at=datetime.fromtimestamp(int(message['create_time']) / 1000, timezone.utc), raw=envelope)
