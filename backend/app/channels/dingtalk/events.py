"""把 dws 的事件和历史消息归一化。"""
import copy
import json
import logging
from app.channels.dingtalk.dws import pick, timestamp
from app.models import Channel, MessageType
from app.schemas import MessageIn

log = logging.getLogger(__name__)


def _body(value):
    """content 可能是 JSON 字符串；只有解析出对象或列表才算，客户只发一串数字（单号、手机号）、true 之类的照原文用。"""
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except ValueError:
            return value
        return parsed if isinstance(parsed, (dict, list)) else value
    return value


MID = ('message_id', 'openMessageId', 'open_message_id', 'messageId', 'msgId', 'msg_id', 'openMsgId')
CID = ('conversation_id', 'openConversationId', 'open_conversation_id', 'conversationId', 'cid', 'chatId', 'chat_id')
SENT = ('create_time', 'createTime', 'sent_at', 'createAt', 'createdAt', 'sendTime', 'send_time', 'timestamp')
_WRAPPERS = ('data', 'event', 'payload', 'message', 'msg', 'detail')
_shapes_logged = set()


def _unwrap(obj, depth=0):
    """不带 --flatten 时消息可能套在 data / event / payload / message 里：本层没有消息编号就往里找，外层的键补进来。"""
    if not isinstance(obj, dict) or depth > 3 or pick(obj, *MID):
        return obj
    for key in _WRAPPERS:
        inner = _body(obj.get(key))
        if isinstance(inner, dict) and inner:
            found = _unwrap(inner, depth + 1)
            if pick(found, *MID):
                return {**{k: v for k, v in obj.items() if k != key}, **found}
    return obj


def shape(obj, depth=0):
    """只要键名和层级、不要值，用来在日志里记下没认出来的格式。"""
    if isinstance(obj, dict) and depth < 3:
        return '{' + ','.join(f'{k}{shape(v, depth + 1)}' for k, v in list(obj.items())[:40]) + '}'
    if isinstance(obj, list) and obj and depth < 3:
        return '[' + shape(obj[0], depth + 1) + ']'
    return ''


def normalize(obj, source):
    if not isinstance(obj, dict):
        return None
    obj = _unwrap(obj)
    mid = pick(obj, *MID)
    cid = pick(obj, *CID)
    sent = timestamp(pick(obj, *SENT))
    if not mid or not cid or not sent:
        form = shape(obj)
        if form not in _shapes_logged and len(_shapes_logged) < 50:
            _shapes_logged.add(form)
            log.warning('钉钉%s字段不全，跳过；字段结构：%s', '事件' if source == 'event' else '消息', form)
        return None
    sender = pick(obj, 'sender_open_dingtalk_id', 'senderOpenDingTalkId', 'sender_id', 'senderId', 'senderDingtalkId',
                  'senderDingTalkId', 'senderUserId', 'senderStaffId') or ''
    name = pick(obj, 'senderNick', 'senderName', 'sender_name', 'sender_nick', 'sender')
    if isinstance(name, dict):
        sender = sender or pick(name, 'openDingTalkId', 'dingtalkId', 'id') or ''
        name = pick(name, 'nick', 'name')
    body = _body(pick(obj, 'content', 'body', 'text', 'msgContent'))
    typ = pick(obj, 'msg_type', 'message_type', 'msgType', 'messageType', 'contentType', 'content_type', 'msgtype') or 'text'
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
