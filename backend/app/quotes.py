"""引用回复：回复时引用群里的某一条消息。

各渠道能做真引用就做真引用（企业微信由发送电脑在客户端里右键「引用」，钉钉用引用回复命令，飞书用回复接口），
做不到时退回在回复开头写明引用的是谁的哪句话（和微信里复制引用消息的格式一样）。
"""
import re

from app.models import Message, MessageType

DIVIDER = "- - - - - - - - - - - - - - -"
SUMMARY_CHARS = 30

_PLACEHOLDER = {MessageType.IMAGE: "[图片]", MessageType.VIDEO: "[视频]"}


class QuoteError(Exception):
    pass


def who(msg: Message) -> str:
    return (msg.sender_name or "").strip() or "群成员"


def summary(msg: Message, limit: int = SUMMARY_CHARS) -> str:
    """被引用消息的一句话摘要：文字压成一行、太长截断；图片、文件等用「[图片]」「[文件] 名字」。"""
    if msg.msg_type == MessageType.TEXT:
        text = re.sub(r"\s+", " ", msg.content or "").strip()
    elif msg.msg_type == MessageType.FILE:
        name = msg.attachment.filename if msg.attachment else re.sub(r"^\[文件\]\s*", "", msg.content or "")
        text = f"[文件] {name.strip()}"
    else:
        text = _PLACEHOLDER.get(msg.msg_type) or (msg.content or "").strip() or "[消息]"
    return text if len(text) <= limit else text[:limit] + "…"


def prefix(msg: Message) -> str:
    """真引用做不到时加在回复开头的几行。"""
    return f"「{who(msg)}：{summary(msg)}」\n{DIVIDER}\n"


def with_prefix(msg: Message | None, content: str) -> str:
    return prefix(msg) + content if msg is not None else content


def check(session, channel, group_id: str, message_id, content: str) -> Message | None:
    """发送前核对要引用的消息：同一个群、没被撤回，回复里有文字。"""
    if message_id is None:
        return None
    msg = session.get(Message, message_id)
    if msg is None or msg.channel != channel or msg.group_id != group_id:
        raise QuoteError("要引用的消息不存在或不在这个群里")
    if msg.recalled_at is not None:
        raise QuoteError("要引用的消息已经在群里撤回了，换一条引用或去掉引用")
    if not content.strip():
        raise QuoteError("引用回复要写几句文字")
    return msg


def brief(msg: Message | None) -> dict | None:
    """给页面显示的引用：谁、说了什么（摘要）。"""
    if msg is None:
        return None
    return {"message_id": msg.id, "sender_name": who(msg), "summary": summary(msg), "msg_type": msg.msg_type.value}
