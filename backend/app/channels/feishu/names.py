"""飞书给不了真名的人：跨企业、对方企业不让应用看成员信息时，飞书只给「用户481061」这样的打码名
（事件、群成员、查单条消息接口都一样，12-04 实测）。管理员在会话页给这些人填上真名（sender_aliases 表），
工作台里的发言人、消息里的 @、引用、@ 选人名单都显示真名。名单很短，缓存在内存里，改的时候立即刷新。
"""
import re
import threading
import time

from sqlalchemy import select

from app.models import Channel, SenderAlias

MASKED = re.compile(r'^用户\d{4,}$')
REFRESH_SECONDS = 60

_lock = threading.Lock()
_cache: tuple[float, dict[str, str]] = (float('-inf'), {})


def is_masked(name):
    return bool(name and MASKED.match(name.strip()))


def refresh(session=None):
    global _cache
    from app import db

    def read(s):
        return {sid: name for sid, name in s.execute(
            select(SenderAlias.sender_id, SenderAlias.name).where(SenderAlias.channel == Channel.FEISHU)) if name}
    if session is not None:
        data = read(session)
    else:
        with db.SessionLocal() as s:
            data = read(s)
    with _lock:
        _cache = (time.monotonic(), data)
    return data


def aliases():
    global _cache
    if time.monotonic() - _cache[0] > REFRESH_SECONDS:
        try:
            refresh()
        except Exception:  # noqa: BLE001  数据库暂时连不上时沿用上次的，过一会儿再读
            _cache = (time.monotonic(), _cache[1])
    return _cache[1]


def display(open_id, name):
    """open_id 有管理员填的真名就用真名，没有就用飞书给的名字。"""
    return (aliases().get(open_id) if open_id else None) or name
