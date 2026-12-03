"""会话分流和可见范围。

- 新会话先给群负责人；负责人不在线，给同组在线、手上会话最少的人；同组都不在线，还是给负责人，
  负责人上线时在工作台里提醒。
- 没有负责人的群（任务表定不了、新群还没补上）：给在线、手上会话最少的技术支持——群名看得出产品线的
  只给那条线的组（有数/知数 → BI 组，数据中台 → 中台组），看不出的给各组在线的人。都不在线就先等着，
  有人上线后由定时任务分出去（assign_waiting）；管理员也可以手动分。
- 管理员不接会话（只分配）：负责人是管理员的群，按同组技术支持分——先挑在线的，都不在线就给手上最少的；
  组里没有技术支持就等管理员分配。管理员手动把会话转给自己不受影响。
- 专用发送号所在的群（发送号设置里勾了「它所在的群归本组」，如中台运维的平台-小数）：新会话分给那个号所属的组——
  负责人在这个组就照上面的规则；不在，就给这个组在线、手上最少的人，都不在线先等着。
  几个组的号都在同一个群时，按群名先写的产品线：数据中台在前的归运维这类组，BI 在前或看不出的归 BI 组。
  运维组只通过专用发送号接群，没有负责人的群不分给运维组。
- 管理员看全部群；其他人只看自己负责的群（含混合群里负责的产品线），和正在替别人处理的群。
- 技术支持可以主动发起会话（start）：任何群都能发起，会话直接归自己，不按上面的规则分；
  别人正在处理的群不能发起，要请他转过来。
"""

import uuid
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import auth, send_queue
from app.models import (OPEN_SUGGESTION, Channel, Conversation, GroupLineOwner, GroupOwner, Message, Role, SendAgent,
                        SendTask, Staff, Suggestion, Team)

GroupKey = tuple[Channel, str]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def current(session: Session, channel: Channel, group_id: str, lock: bool = False) -> Conversation | None:
    """这个群进行中的会话。"""
    stmt = select(Conversation).where(Conversation.channel == channel, Conversation.group_id == group_id,
                                      Conversation.ended_at.is_(None))
    if lock:
        stmt = stmt.with_for_update()
    return session.scalar(stmt)


def owner_of(session: Session, channel: Channel, group_id: str) -> Staff | None:
    row = session.get(GroupOwner, (channel, group_id))
    return row.owner if row and row.owner.active else None


def open_counts(session: Session) -> dict[uuid.UUID, int]:
    """每人手上进行中的会话数。"""
    rows = session.execute(
        select(Conversation.assignee_id, func.count(Conversation.id))
        .where(Conversation.ended_at.is_(None), Conversation.assignee_id.is_not(None))
        .group_by(Conversation.assignee_id)
    )
    return dict(rows.all())


def _least_busy(session: Session, pool: list[Staff]) -> Staff:
    """手上进行中的会话最少的；一样多时给最近一天接得少的。"""
    counts = open_counts(session)
    since = _now() - timedelta(hours=24)
    recent = dict(session.execute(
        select(Conversation.assignee_id, func.count(Conversation.id))
        .where(Conversation.opened_at >= since).group_by(Conversation.assignee_id)
    ).all())
    return min(pool, key=lambda s: (counts.get(s.id, 0), recent.get(s.id, 0), s.name))


def _line_team(session: Session, channel: Channel, group_id: str) -> Team | None:
    """群属于哪条产品线的组（按管理员指定的产品或群名；混合群看群名里先写的那条线）。看不出时返回 None。"""
    from app import knowledge_owners

    name = knowledge_owners._group_name(session, channel, group_id)
    codes = knowledge_owners.group_codes(session, channel, group_id, name)
    line = knowledge_owners.line_of_products(codes)
    if line is None and knowledge_owners.is_mixed(codes):
        line = knowledge_owners._first_line(name)
    if line is None:
        return None
    return next((t for t in session.scalars(select(Team)) if knowledge_owners.line_of_team(t) == line), None)


def _pick_without_owner(session: Session, channel: Channel, group_id: str) -> Staff | None:
    """没有负责人的群：给在线、手上最少的技术支持（有产品线的只在那条线的组里挑）。都不在线返回 None。
    运维组这类不对应产品线的组不在这里挑（它们只接专用发送号所在的群）。"""
    from app import knowledge_owners

    stmt = select(Staff).where(Staff.active.is_(True), Staff.role != Role.ADMIN, Staff.team_id.is_not(None))
    team = _line_team(session, channel, group_id)
    if team is not None:
        stmt = stmt.where(Staff.team_id == team.id)
    else:
        lines = [t.id for t in session.scalars(select(Team)) if knowledge_owners.line_of_team(t)]
        stmt = stmt.where(Staff.team_id.in_(lines))
    online = [s for s in session.scalars(stmt) if auth.is_online(s)]
    return _least_busy(session, online) if online else None


def account_team(session: Session, channel: Channel, group_id: str) -> Team | None:
    """按群里的发送号定这个群的新会话归哪个组：勾了「所在群归本组」的号在群里，就归它所属的组；没有返回 None。

    几个组的号都在同一个群（如 BI 的数帆小易和中台运维的平台-小数）时，按群名先写的产品线：
    数据中台在前的归不是 BI 的那个组，BI 在前或看不出的归 BI 组。
    """
    from app import knowledge_owners

    agents = list(session.scalars(select(SendAgent).where(SendAgent.takes_groups.is_(True),
                                                          SendAgent.team_id.is_not(None))))
    teams = {a.team_id for a in agents
             if send_queue.membership(session, channel, group_id, a, fresh=False) is True}
    if not teams:
        return None
    candidates = [t for t in (session.get(Team, tid) for tid in teams) if t is not None]
    if len(candidates) == 1:
        return candidates[0]
    line = _line_team(session, channel, group_id)
    want_bi = line is None or knowledge_owners.line_of_team(line) != "ed"
    candidates.sort(key=lambda t: (want_bi != (knowledge_owners.line_of_team(t) == "bi"), t.sort, t.name))
    return candidates[0]


def _pick_in_team(session: Session, team: Team) -> Staff | None:
    """专用发送号所在的群、负责人不在这个组：给组里在线、手上最少的人，都不在线先等着。"""
    mates = session.scalars(select(Staff).where(Staff.team_id == team.id, Staff.active.is_(True),
                                                Staff.role != Role.ADMIN))
    online = [s for s in mates if auth.is_online(s)]
    return _least_busy(session, online) if online else None


def pick(session: Session, channel: Channel, group_id: str) -> Staff | None:
    """按规则选人。返回 None 表示先等着（等有人上线或管理员分配）。自动分流永远不分给管理员。"""
    owner = owner_of(session, channel, group_id)
    team = account_team(session, channel, group_id)
    if team is not None and (owner is None or owner.team_id != team.id):
        return _pick_in_team(session, team)
    if owner is None:
        return _pick_without_owner(session, channel, group_id)
    owner_takes = owner.role != Role.ADMIN
    if owner_takes and auth.is_online(owner):
        return owner
    if owner.team_id:
        mates = list(session.scalars(
            select(Staff).where(Staff.team_id == owner.team_id, Staff.active.is_(True), Staff.id != owner.id,
                                Staff.role != Role.ADMIN)
        ))
        online = [s for s in mates if auth.is_online(s)]
        # 负责人是管理员时，同组都不在线也照样给同组的人（上线时提醒），不留给管理员
        pool = online or ([] if owner_takes else mates)
        if pool:
            return _least_busy(session, pool)
    return owner if owner_takes else None


def assign(conv: Conversation, staff: Staff | None) -> None:
    conv.assignee_id = staff.id if staff else None
    conv.assigned_at = _now() if staff else None


def open_conversation(session: Session, channel: Channel, group_id: str, at: datetime | None = None) -> Conversation:
    """客户发来要处理的消息时调用：群里没有进行中的会话就开一个，并按规则分配。"""
    conv = current(session, channel, group_id)
    if conv is not None:
        return conv
    conv = Conversation(channel=channel, group_id=group_id, opened_at=at or _now())
    assign(conv, pick(session, channel, group_id))
    session.add(conv)
    try:
        session.commit()
    except IntegrityError:
        # 同一个群的两条消息同时进来：另一边已经开了会话
        session.rollback()
        conv = current(session, channel, group_id)
    return conv


class Busy(Exception):
    """群里有进行中的会话，别人在处理，不能再发起。"""

    def __init__(self, assignee: Staff):
        super().__init__(f"{assignee.name} 正在处理这个群，请他转给你")
        self.assignee = assignee


def start(session: Session, staff: Staff, channel: Channel, group_id: str) -> Conversation:
    """技术支持主动发起会话：群里没有进行中的会话就开一个归自己；有、但还没分给人的，接过来。

    别人正在处理时抛 Busy。不提交，由调用方 commit（发消息时和发送任务一起提交，发不出去就一起撤销）。
    """
    conv = current(session, channel, group_id, lock=True)
    if conv is None:
        conv = Conversation(channel=channel, group_id=group_id, opened_at=_now(), started_by=staff.name)
        assign(conv, staff)
        try:
            with session.begin_nested():  # 同一个群同时有人发起、或客户刚好发来消息：以先开的为准
                session.add(conv)
        except IntegrityError:
            conv = current(session, channel, group_id, lock=True)
    if conv.assignee_id is None:
        assign(conv, staff)
    elif conv.assignee_id != staff.id:
        raise Busy(conv.assignee)
    return conv


def assign_waiting(session: Session) -> int:
    """还没分出去的进行中会话（没负责人的群当时没人在线、刚补上负责人等）按规则再分一次，返回分出去几个。"""
    moved = 0
    for conv in session.scalars(select(Conversation).where(Conversation.ended_at.is_(None),
                                                           Conversation.assignee_id.is_(None)).with_for_update()):
        staff = pick(session, conv.channel, conv.group_id)
        if staff is not None:
            assign(conv, staff)
            session.flush()  # 会话不自动 flush：先写进去，下一个挑「手上最少」时才算上刚分的
            moved += 1
    session.commit()
    return moved


def backfill(session: Session) -> int:
    """还有待处理的消息、却没有进行中会话的群（如分流上线前就在待处理里的），补开会话。"""
    pending = select(Message.channel, Message.group_id, func.min(Message.sent_at)).join(
        Suggestion, Suggestion.message_id == Message.id
    ).where(Suggestion.status.in_(OPEN_SUGGESTION)).group_by(Message.channel, Message.group_id)
    groups: dict[GroupKey, datetime | None] = {(c, g): at for c, g, at in session.execute(pending)}
    for c, g in session.execute(
        select(SendTask.channel, SendTask.group_id).where(
            SendTask.replaced_by.is_(None), SendTask.status.in_(send_queue.NEEDS_ACTION))
    ):
        groups.setdefault((c, g), None)
    opened = 0
    for (c, g), at in groups.items():
        if current(session, c, g) is None:
            open_conversation(session, c, g, at)
            opened += 1
    return opened


# ---------- 可见范围 ----------


def visible(session: Session, staff: Staff) -> set[GroupKey] | None:
    """这个人能看的群；管理员返回 None 表示全部。"""
    if staff.role == Role.ADMIN:
        return None
    owned = list(session.execute(select(GroupOwner.channel, GroupOwner.group_id).where(GroupOwner.owner_id == staff.id)))
    # 混合群里某条产品线的负责人（审核那条线的知识时要能回到会话看上下文）
    owned += list(session.execute(
        select(GroupLineOwner.channel, GroupLineOwner.group_id).where(GroupLineOwner.owner_id == staff.id)))
    handling = session.execute(
        select(Conversation.channel, Conversation.group_id)
        .where(Conversation.assignee_id == staff.id, Conversation.ended_at.is_(None))
    )
    return {(c, g) for c, g in owned} | {(c, g) for c, g in handling}


def ensure_access(session: Session, staff: Staff, channel: Channel, group_id: str) -> None:
    keys = visible(session, staff)
    if keys is not None and (channel, group_id) not in keys:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "这个群没有分给你")


def can_reassign(session: Session, staff: Staff, channel: Channel, group_id: str, conv: Conversation) -> bool:
    """管理员、群负责人、正在处理的人可以把会话转给别人。"""
    if staff.role == Role.ADMIN or conv.assignee_id == staff.id:
        return True
    owner = owner_of(session, channel, group_id)
    return owner is not None and owner.id == staff.id


def release(session: Session, staff: Staff) -> int:
    """成员被停用或改成管理员：手上进行中的会话按规则重新分配（调用方先把改动写进库，再负责 commit）。"""
    moved = 0
    for conv in session.scalars(
        select(Conversation).where(Conversation.assignee_id == staff.id, Conversation.ended_at.is_(None))
    ).all():
        assign(conv, pick(session, conv.channel, conv.group_id))
        session.flush()  # 同上：一次交出好几个时，按刚分完的人数挑下一个
        moved += 1
    from app.tickets.service import release_assigned
    release_assigned(session, staff)
    return moved


def message_scope(staff_keys: set[GroupKey] | None):
    """把可见范围变成查询条件（用在按消息查的地方）。"""
    if staff_keys is None:
        return None
    if not staff_keys:
        return Message.id.is_(None)  # 一个都看不到
    return or_(*[(Message.channel == c) & (Message.group_id == g) for c, g in staff_keys])
