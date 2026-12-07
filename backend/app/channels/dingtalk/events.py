"""把 dws 的事件和历史消息归一化。"""
import copy
import json
import logging
import re
from pathlib import Path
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


# dws 的事件和历史消息都没有消息类型：图片、语音、视频写成「[图片消息](mediaId=…)」，
# 文件写成「[文件] 文件名 fileId: …」（fileId 是钉盘 dentryUuid），后面跟一句下载提示（12-04 实测）
_HINT = re.compile(r'\s*注意：如需下载使用\s*dws\s+(?:chat message download-media|drive download)\s*命令下载\s*')
_TAG = re.compile(r'\[([^\[\]\n]{0,20})\]\(mediaId=([^\s)]+)\)')
_FILE = re.compile(r'^\s*\[文件\]\s*(.*?)\s+fileId:\s*(\S+)', re.S)
_IMAGE_EXT = {'.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.heic'}
_VIDEO_EXT = {'.mp4', '.mov', '.m4v', '.avi', '.mkv', '.wmv', '.flv', '.3gp'}
_SHOWN = {'image': '[图片]', 'video': '[视频]', 'audio': '[语音]', 'file': '[文件]'}


def _tag_kind(label):
    for word, kind in (('图片', 'image'), ('视频', 'video'), ('语音', 'audio')):
        if word in label:
            return kind
    return 'file'


def parse_text(text):
    """认出写成文字的图片、文件、语音、视频。返回 (类型, 显示的文字, 下载信息)，普通文字返回 None。

    类型是 image / video / file / audio / text；下载信息是 {'mediaId'} 或 {'fileId', 'fileName'}，没有可下载的为 {}。
    文字里夹着图片（图文混排，钉钉里截图带一句话大多是这样）按文字处理，图片位置显示「[图片]」，
    下载第一张图片挂在这条文字消息上（一条消息只能挂一个附件，其余的在钉钉里看）。
    """
    if not isinstance(text, str) or ('mediaId=' not in text and 'fileId:' not in text):
        return None
    if m := _FILE.match(text):
        name, file_id = _HINT.sub('', m.group(1)).strip(), m.group(2)
        ext = Path(name).suffix.lower()
        kind = 'image' if ext in _IMAGE_EXT else 'video' if ext in _VIDEO_EXT else 'file'
        shown = '[文件]' + (' ' + name if name else '') if kind == 'file' else _SHOWN[kind]
        return kind, shown, {'fileId': file_id, 'fileName': name}
    tags = list(_TAG.finditer(text))
    if not tags:
        return None
    rest = _HINT.sub(' ', _TAG.sub(' ', text)).strip()
    if len(tags) == 1:
        kind, media_id = _tag_kind(tags[0].group(1)), tags[0].group(2)
        if kind == 'audio':  # 语音前面是钉钉转好的文字
            return ('text', '[语音] ' + rest, {}) if rest else ('audio', '[语音]', {})
        if not rest:
            return kind, _SHOWN[kind], {'mediaId': media_id}
    shown = _HINT.sub(' ', _TAG.sub(lambda t: _SHOWN[_tag_kind(t.group(1))], text))
    first = next((t.group(2) for t in tags if _tag_kind(t.group(1)) in ('image', 'video')), None)
    return 'text', re.sub(r'[ \t]{2,}', ' ', shown).strip(), {'mediaId': first} if first else {}


def message_type(kind):
    return {'image': MessageType.IMAGE, 'video': MessageType.VIDEO, 'file': MessageType.FILE,
            'audio': MessageType.OTHER}.get(kind, MessageType.TEXT)


def media_of(raw):
    """消息原文里能下载的图片、文件：{'mediaId'} / {'fileId', 'fileName'}，没有返回 {}。"""
    body = _body(pick(raw or {}, 'content', 'body', 'text', 'msgContent'))
    if isinstance(body, dict):
        key = pick(body, 'mediaId', 'media_id', 'downloadCode', 'download_code')
        return {'mediaId': key, 'fileName': pick(body, 'fileName', 'file_name', 'name')} if key else {}
    parsed = parse_text(body)
    return parsed[2] if parsed else {}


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


def message_id(obj):
    """消息编号，其他字段不全也取得到；取不到返回 None。"""
    mid = pick(_unwrap(obj), *MID) if isinstance(obj, dict) else None
    return str(mid) if mid else None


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
        if parsed := parse_text(body):
            return message_type(parsed[0]), parsed[1]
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
