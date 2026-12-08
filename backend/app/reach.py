"""企业微信群里有没有接入工作台的发送号（12-08 用户定）。

会话存档收的是企业里所有开了存档的员工所在群的消息，可工作台只能用接入的发送号（发送电脑上登录的企业微信，
现在是数帆小易、平台-小数）往群里发。这些号一个都不在的群（如只有还没接入的平台-小帆在的群）工作台回不了：
消息照常入库，但不开会话、不分给人、不生成 AI 建议，会话列表和发起会话的选群里也不显示。
以后把那个号接成发送号、或者把已接入的号拉进群，群里再来消息时（新接的号：马上）就照常显示、按规则分。

怎么判断：会话存档里每条群消息的 tolist 是收到这条的群成员，加上发的人 from，就是发这条时群里的人
（12-08 正式库核对：两个号都在的测试1群等，tolist 里两个号都有）。看群里最新一条带 tolist 的消息，
接入的号一个都不在就算没接入。判断不了的都照旧（显示、分配）：飞书、钉钉（机器人只收得到自己在的群）、单聊、
最近几条消息都没有 tolist、还没有发送电脑、或有发送电脑还没认出登录的是哪个号。
"""

import logging
import threading
from datetime import datetime, timezone

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.models import (OPEN_SUGGESTION, Channel, Conversation, Message, SendAgent, SendTask, Suggestion,
                        SuggestionStatus, SyncCursor)

log = logging.getLogger(__name__)

GroupKey = tuple[Channel, str]
LOOK_BACK = 5  # 最新一条没有 tolist（很少见）时，往前最多再看这么多条
ENDED_BY = "系统"
NOTE = "群里没有接入工作台的企业微信号（数帆小易、平台-小数等），工作台回不了，会话自动结束"
RELEASE_KEY = "reach_release_v1"

_lock = threading.Lock()
# 群 → (看过的最新一条消息的时间, 那条消息时群里我方员工的企业微信 id；最近几条都没有 tolist 时为 None)
_seen: dict[str, tuple[datetime, frozenset[str] | None]] = {}


def _aware(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def _applies(channel: Channel, group_id: str) -> bool:
    from app.channels.wecom import single
    return channel == Channel.WECOM and not single.is_single(group_id)


def _staff_ids(raw, sender: str | None) -> frozenset[str] | None:
    """这条消息发出时群里我方员工的 id（tolist 加上发的人，去掉客户）。没有 tolist 返回 None。"""
    tolist = raw.get("tolist") if isinstance(raw, dict) else None
    if not isinstance(tolist, list) or not tolist:
        return None
    from app.channels.wecom.archive import sender_kind
    ids = {x for x in tolist if isinstance(x, str) and x} | ({sender} if sender else set())
    return frozenset(x for x in ids if sender_kind(x) == "internal")


def accounts(session: Session) -> frozenset[str] | None:
    """接入的发送号：发送电脑上登录的企业微信号（发送电脑离线多久都算，免得电脑一停群就不见了）。
    还没有发送电脑、或最近连过的发送电脑还没认出登录的号时返回 None：判断不了，全都照旧。"""
    from app import send_queue
    if any(not a.account_id for a in send_queue.known_agents(session)):
        return None
    ids = frozenset(session.scalars(select(SendAgent.account_id).where(SendAgent.account_id.is_not(None))))
    return ids or None


def note(msg: Message) -> None:
    """新入库的企业微信群消息：记下这时群里有哪些我方员工（只认比记过的新的）。"""
    if not _applies(msg.channel, msg.group_id):
        return
    ids, at = _staff_ids(msg.raw, msg.sender_id), _aware(msg.sent_at)
    with _lock:
        cached = _seen.get(msg.group_id)
        if cached is not None and at < cached[0]:
            return
        if ids is not None:
            _seen[msg.group_id] = (at, ids)
        elif cached is not None:
            _seen[msg.group_id] = (at, cached[1])  # 这条没有 tolist：沿用上一条的
        # 没记过、这条又没有 tolist：等用到时从库里往前找


def _load(session: Session, latest: dict[str, datetime]) -> None:
    """这些群（群 → 最新一条消息的时间）读最新一条消息里的成员进缓存。"""
    if not latest:
        return
    found: dict[str, frozenset[str] | None] = {}
    items = list(latest.items())
    for i in range(0, len(items), 100):
        # 按（群, 时间）直接找那一条，走群 id / 时间的索引，不用再按群算一遍最新时间
        latest_rows = or_(*(and_(Message.group_id == gid, Message.sent_at == at) for gid, at in items[i:i + 100]))
        for gid, sender, raw in session.execute(select(Message.group_id, Message.sender_id, Message.raw)
                                                .where(Message.channel == Channel.WECOM, latest_rows)):
            staff = _staff_ids(raw, sender)
            if staff is not None or gid not in found:
                found[gid] = staff
    for gid in latest:
        if found.get(gid) is None:  # 最新一条没有 tolist：往前再看几条
            for sender, raw in session.execute(
                    select(Message.sender_id, Message.raw)
                    .where(Message.channel == Channel.WECOM, Message.group_id == gid)
                    .order_by(Message.sent_at.desc()).limit(LOOK_BACK)):
                staff = _staff_ids(raw, sender)
                if staff is not None:
                    found[gid] = staff
                    break
    with _lock:
        for gid, at in latest.items():
            cached = _seen.get(gid)
            if cached is None or cached[0] <= at:
                _seen[gid] = (at, found.get(gid))


def _staff_in(session: Session, latest: dict[str, datetime]) -> dict[str, frozenset[str] | None]:
    with _lock:
        stale = {gid: at for gid, at in latest.items()
                 if (c := _seen.get(gid)) is None or c[0] < at}
    _load(session, stale)
    with _lock:
        return {gid: (_seen.get(gid) or (None, None))[1] for gid in latest}


def unreachable_keys(session: Session, latest: dict[GroupKey, datetime]) -> set[GroupKey]:
    """这些群（群 → 最新一条消息的时间）里，接入的发送号一个都不在的。群列表用：一次判断一批。"""
    wanted = {g: _aware(at) for (c, g), at in latest.items() if at is not None and _applies(c, g)}
    if not wanted:
        return set()
    accs = accounts(session)
    if accs is None:
        return set()
    staff = _staff_in(session, wanted)
    return {(Channel.WECOM, g) for g, ids in staff.items() if ids is not None and not ids & accs}


def unreachable(session: Session, channel: Channel, group_id: str) -> bool:
    """这个群里接入的发送号一个都不在（工作台回不了）。判断不了时返回 False。"""
    if not _applies(channel, group_id):
        return False
    at = session.scalar(select(func.max(Message.sent_at)).where(
        Message.channel == Channel.WECOM, Message.group_id == group_id))
    return bool(at) and (channel, group_id) in unreachable_keys(session, {(channel, group_id): at})


def release(session: Session, conv: Conversation, now: datetime | None = None) -> int:
    """结束没接入的群里进行中的会话：还没回复的客户消息随会话结束（不删，留记录，和手动结束一样），
    没发出去的回复不再发。返回随会话结束的客户消息数。不提交。"""
    from app import send_queue
    now = now or datetime.now(timezone.utc)
    open_sugs = session.scalars(
        select(Suggestion).join(Message, Message.id == Suggestion.message_id)
        .where(Message.channel == conv.channel, Message.group_id == conv.group_id,
               Suggestion.status.in_(OPEN_SUGGESTION))).all()
    for sug in open_sugs:
        sug.status, sug.handled_by, sug.handled_at = SuggestionStatus.CLOSED, ENDED_BY, now
        sug.note = NOTE
    for task in session.scalars(select(SendTask).where(
            SendTask.channel == conv.channel, SendTask.group_id == conv.group_id, SendTask.replaced_by.is_(None),
            SendTask.status.in_(send_queue.NEEDS_ACTION))).all():
        send_queue.dismiss_task(session, task)
    conv.ended_at, conv.ended_by, conv.closed_count = now, ENDED_BY, len(open_sugs)
    return len(open_sugs)


def release_group(session: Session, channel: Channel, group_id: str) -> bool:
    """群里来了新消息、看出接入的号都不在（号被移出群等）：有进行中的会话就结束。返回有没有结束。"""
    from app import routing
    conv = routing.current(session, channel, group_id, lock=True)
    if conv is None:
        return False
    names = _handler_names(session, conv)
    release(session, conv)
    session.commit()
    log.info("群 %s 里接入的企业微信号都不在了，结束进行中的会话（%s）", group_id, names or "没分给人")
    return True


def _handler_names(session: Session, conv: Conversation) -> str:
    from app.models import Staff
    return "、".join(s.name for s in (session.get(Staff, i) for i in (conv.assignee_id, conv.co_assignee_id) if i) if s)


def release_once(session: Session) -> int:
    """上线前已经开在这类群里的会话（如分给了姜瑜、王博的几个）：结束一次。之后靠来消息时判断，不再整体扫。
    判断不了（发送电脑还没认出号）时不记「跑过」，下次启动再试。"""
    if session.get(SyncCursor, RELEASE_KEY) is not None:
        return 0
    if accounts(session) is None:
        return 0
    convs = list(session.scalars(select(Conversation).where(
        Conversation.channel == Channel.WECOM, Conversation.ended_at.is_(None))))
    latest = dict(session.execute(select(Message.group_id, func.max(Message.sent_at)).where(
        Message.channel == Channel.WECOM, Message.group_id.in_([c.group_id for c in convs]))
        .group_by(Message.group_id)).all()) if convs else {}
    hidden = unreachable_keys(session, {(Channel.WECOM, g): at for g, at in latest.items()})
    ended = 0
    for conv in convs:
        if (conv.channel, conv.group_id) in hidden:
            names = _handler_names(session, conv)
            closed = release(session, conv)
            log.info("群 %s 里没有接入的企业微信号，结束进行中的会话（%s，随会话结束的客户消息 %d 条）",
                     conv.group_id, names or "没分给人", closed)
            ended += 1
    session.add(SyncCursor(key=RELEASE_KEY, value=str(ended)))
    session.commit()
    return ended


def forget() -> None:
    """测试用：清掉缓存。"""
    with _lock:
        _seen.clear()
