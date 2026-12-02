"""把 dws 的事件和历史消息归一化。"""
import copy
import json
import logging
from app.channels.dingtalk.dws import pick, timestamp
from app.models import Channel, MessageType
from app.schemas import MessageIn

log = logging.getLogger(__name__)


def _body(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return value
    return value


def normalize(obj, source):
    if not isinstance(obj, dict):
        return None
    mid = pick(obj, 'message_id', 'openMessageId', 'open_message_id', 'messageId')
    cid = pick(obj, 'conversation_id', 'openConversationId', 'open_conversation_id', 'conversationId', 'cid')
    sent = timestamp(pick(obj, 'create_time', 'createTime', 'sent_at'))
    if not mid or not cid or not sent:
        log.warning('钉钉消息字段不全，跳过 message_id=%s', mid)
        return None
    sender = pick(obj, 'sender_open_dingtalk_id', 'senderOpenDingTalkId', 'sender_id', 'senderId') or ''
    name = pick(obj, 'senderNick', 'senderName', 'sender_name', 'sender')
    if isinstance(name, dict):
        sender = sender or pick(name, 'openDingTalkId', 'id') or ''
        name = pick(name, 'nick', 'name')
    body = _body(pick(obj, 'content', 'body'))
    typ = pick(obj, 'msg_type', 'message_type', 'msgType', 'messageType') or 'text'
    return dict(message_id=str(mid), cid=str(cid), sender_id=str(sender), sender_name=name, msg_type=str(typ),
                content=body, create_time=sent, media=body if isinstance(body, dict) else {},
                recalled=pick(obj, 'recalled', 'isRecalled', 'is_recalled') in (True, 1, 'true', '1'),
                title=pick(obj, 'conversation_title', 'conversation_name', 'conversationTitle'), raw=obj)


def _rich(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return ''.join(_rich(x) for x in value)
    if isinstance(value, dict):
        typ = str(pick(value, 'type', 'msgType') or '').lower()
        if typ in ('image', 'picture', 'img') or pick(value, 'image', 'picture'):
            return '[图片]'
        nested = pick(value, 'richText', 'rich_text', 'segments', 'items', 'content', 'text')
        return _rich(nested) if nested is not value else ''
    return ''


def content_of(n):
    kind = n['msg_type'].lower()
    body = n['content']
    if kind in ('text', 'markdown', 'richtext', 'rich_text'):
        return MessageType.TEXT, _rich(body)
    if kind in ('picture', 'image'):
        return MessageType.IMAGE, '[图片]'
    if kind == 'file':
        name = pick(body, 'fileName', 'file_name', 'name') or ''
        return MessageType.FILE, '[文件]' + (' ' + str(name) if name else '')
    if kind == 'video':
        return MessageType.VIDEO, '[视频]'
    if kind in ('audio', 'voice'):
        return MessageType.OTHER, '[语音]'
    if kind == 'link':
        return MessageType.TEXT, ' '.join(str(x) for x in (pick(body, 'title'), pick(body, 'url', 'link', 'messageUrl')) if x)
    if kind in ('interactivecard', 'interactive_card', 'card'):
        title = pick(body, 'title') or ''
        return MessageType.OTHER, '[卡片]' + (' ' + str(title) if title else '')
    return MessageType.OTHER, '[其他消息]'


def _safe(obj):
    if isinstance(obj, dict):
        return {k: _safe(v) for k, v in obj.items() if 'token' not in k.lower()}
    if isinstance(obj, list):
        return [_safe(x) for x in obj]
    if isinstance(obj, str) and obj.lstrip().startswith(('{', '[')):
        try:
            return json.dumps(_safe(json.loads(obj)), ensure_ascii=False)
        except ValueError:
            pass
    return copy.deepcopy(obj)


def to_message_in(n, chat_name, external, members):
    typ, content = content_of(n)
    member = members.get(n['sender_id']) or {}
    return MessageIn(channel=Channel.DINGTALK, external_id=n['message_id'], group_id=n['cid'], group_name=chat_name or n['title'],
                     is_external_group=bool(external), sender_id=n['sender_id'], sender_name=member.get('name') or n['sender_name'],
                     msg_type=typ, content=content, sent_at=n['create_time'], raw=_safe(n['raw']))
