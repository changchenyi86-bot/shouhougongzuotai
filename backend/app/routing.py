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
- 企业微信群里接入的发送号一个都不在（工作台回不了）：不开会话、不分给人，列表里也不显示（见 app/reach.py）。
- 管理员看全部群；其他人只看自己负责的群（含混合群里负责的产品线），和正在替别人处理的群。
- 技术支持可以主动发起会话（start）：任何群都能发起，会话直接归自己，不按上面的规则分；
  别人正在处理的群可以「我来接」（take_over）直接接过来，原来处理的人收到提醒。
"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import auth, send_queue
from app.models import (OPEN_SUGGESTION, Channel, Conversation, ConversationJoin, ConversationTakeover, GroupLineOwner, GroupOwner,
                        GroupTeamOwner, Message, Role, SendAgent, SendTask, Staff, Suggestion, Team)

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
    return row.owner if row and row.owner.can_own else None


def open_counts(session: Session) -> dict[uuid.UUID, int]:
    """每人手上进行中的会话数（两组一起处理的会话，两个人各算一个）。"""
    counts: dict[uuid.UUID, int] = {}
    for col in (Conversation.assignee_id, Conversation.co_assignee_id):
        for sid, n in session.execute(
            select(col, func.count(Conversation.id))
            .where(Conversation.ended_at.is_(None), col.is_not(None)).group_by(col)
        ).all():
            counts[sid] = counts.get(sid, 0) + n
    return counts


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

    stmt = select(Staff).where(Staff.active.is_(True), Staff.role == Role.SUPPORT, Staff.team_id.is_not(None))
    team = _line_team(session, channel, group_id)
    if team is not None:
        stmt = stmt.where(Staff.team_id == team.id)
    else:
        lines = [t.id for t in session.scalars(select(Team)) if knowledge_owners.line_of_team(t)]
        stmt = stmt.where(Staff.team_id.in_(lines))
    online = [s for s in session.scalars(stmt) if auth.is_online(s)]
    return _least_busy(session, online) if online else None


# 进行中的会话只有一个组的号在群里：另一个组的号可能刚被拉进群（12-04 广州地铁刚拉进数帆小易，
# 名单缓存 10 分钟，BI 过了几分钟才补上人）。补人那一轮名单超过这么多秒就重查
CO_RECHECK = 180


def account_teams(session: Session, channel: Channel, group_id: str, recheck: float | None = None,
                  network: bool = True) -> list[Team]:
    """按群里的发送号定这个群归哪些组：勾了「所在群归本组」的号在群里，就归它所属的组。没有返回空。

    几个组的号都在同一个群（如 BI 的数帆小易和中台运维的平台-小数）时都算，按群名先写的产品线排先后：
    数据中台在前的不是 BI 的组在前，BI 在前或看不出的 BI 组在前。排第一的组接会话，其余的组各分一个人一起处理。
    recheck：企业微信成员名单缓存超过这么多秒就重查（默认 10 分钟）。
    network=False：只用缓存的成员名单，不去企业微信查。
    """
    from app import knowledge_owners

    agents = list(session.scalars(select(SendAgent).where(SendAgent.takes_groups.is_(True),
                                                          SendAgent.team_id.is_not(None))))
    ids = {a.team_id for a in agents
           if send_queue.membership(session, channel, group_id, a, fresh=False, recheck=recheck, network=network) is True}
    teams = [t for t in (session.get(Team, tid) for tid in ids) if t is not None]
    if len(teams) > 1:
        line = _line_team(session, channel, group_id)
        want_bi = line is None or knowledge_owners.line_of_team(line) != "ed"
        teams.sort(key=lambda t: (want_bi != (knowledge_owners.line_of_team(t) == "bi"), t.sort, t.name))
    return teams


def account_team(session: Session, channel: Channel, group_id: str) -> Team | None:
    """这个群的新会话归哪个组（见 account_teams）；群里没有勾了「所在群归本组」的号时返回 None。"""
    teams = account_teams(session, channel, group_id)
    return teams[0] if teams else None


def _pick_in_team(session: Session, team: Team) -> Staff | None:
    """专用发送号所在的群、负责人不在这个组：给组里在线、手上最少的人，都不在线先等着。"""
    mates = session.scalars(select(Staff).where(Staff.team_id == team.id, Staff.active.is_(True),
                                                Staff.role == Role.SUPPORT))
    online = [s for s in mates if auth.is_online(s)]
    return _least_busy(session, online) if online else None


def team_owner(session: Session, channel: Channel, group_id: str, team: Team) -> Staff | None:
    """这个组在这个群的负责人：单独绑的（如按任务表绑的中台运维）；没有就看群负责人、
    混合群这个组那条产品线的负责人，是这个组的人才算。"""
    from app import knowledge_owners

    row = session.get(GroupTeamOwner, (channel, group_id, team.id))
    if row is not None and row.owner.can_own:
        return row.owner
    candidates = [owner_of(session, channel, group_id)]
    line = knowledge_owners.line_of_team(team)
    if line:
        line_row = session.get(GroupLineOwner, (channel, group_id, line))
        candidates.append(line_row.owner if line_row else None)
    if team.ops_for_team_id:
        candidates.append(team.lead)
    return next((s for s in candidates if s is not None and s.can_own and s.team_id == team.id), None)


def pick(session: Session, channel: Channel, group_id: str) -> Staff | None:
    """按规则选人。返回 None 表示先等着（等有人上线或管理员分配）。自动分流永远不分给管理员。"""
    team = account_team(session, channel, group_id)
    if team is not None:
        owner = team_owner(session, channel, group_id, team)
        return _pick_for_owner(session, owner) if owner is not None else _pick_in_team(session, team)
    owner = owner_of(session, channel, group_id)
    if owner is None:
        return _pick_without_owner(session, channel, group_id)
    return _pick_for_owner(session, owner)


def _pick_for_owner(session: Session, owner: Staff) -> Staff | None:
    """有负责人：他在线给他；不在线给同组在线、手上最少的人；同组都不在线还是给他（管理员、开发除外）。"""
    owner_takes = owner.role == Role.SUPPORT
    if owner_takes and auth.is_online(owner):
        return owner
    if owner.team_id:
        mates = list(session.scalars(
            select(Staff).where(Staff.team_id == owner.team_id, Staff.active.is_(True), Staff.id != owner.id,
                                Staff.role == Role.SUPPORT)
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


def assign_co(conv: Conversation, staff: Staff | None) -> None:
    conv.co_assignee_id = staff.id if staff else None
    conv.co_assigned_at = _now() if staff else None


def _team_of(session: Session, staff_id: uuid.UUID | None) -> uuid.UUID | None:
    staff = session.get(Staff, staff_id) if staff_id else None
    return staff.team_id if staff else None


def missing_teams(session: Session, conv: Conversation, recheck: float | None = None) -> list[Team]:
    """几个组的号都在的群：还没有人在处理的组（按 account_teams 的先后）。都有人、或不是这种群返回空。"""
    teams = account_teams(session, conv.channel, conv.group_id, recheck)
    if len(teams) < 2:
        return []
    covered = {_team_of(session, conv.assignee_id), _team_of(session, conv.co_assignee_id)}
    for tid in list(covered):
        team = session.get(Team, tid) if tid else None
        if team and team.ops_for_team_id:
            covered.add(team.ops_for_team_id)
    return [t for t in teams if t.id not in covered]


def _side_team(session: Session, staff: Staff) -> uuid.UUID | None:
    """他算哪个组那一边：BI 运维这种「某组的运维」算它服务的那个组（和 missing_teams 的算法一致）。"""
    team = session.get(Team, staff.team_id) if staff.team_id else None
    return (team.ops_for_team_id or team.id) if team else None


def mark_left(session: Session, conv: Conversation, staff: Staff) -> None:
    """两组一起处理的会话，他自己点了结束（leave 返回 True 之后调）：记下他那组，
    客户再发消息前 assign_waiting 不再给这组补人。成员停用、改管理员交出会话时不记，那组照常补人。"""
    conv.left_team_id = _side_team(session, staff)


def fill_co(session: Session, conv: Conversation, skip_left: bool = False) -> bool:
    """几个组的号都在的群：还没人的那个组，给它在线、手上最少的人（这个组在群里的负责人在线就给负责人）。
    排第一的组没人在线、会话还没分出去时，先给后面那组的人。都没人在线先空着，有人上线后 assign_waiting 再分。
    skip_left：后台定时补人时不给自己结束了的那组补（见 mark_left）。返回这次有没有分出去。"""
    if conv.co_assignee_id is not None:
        return False
    for team in missing_teams(session, conv):
        if skip_left and team.id == conv.left_team_id:
            continue
        owner = team_owner(session, conv.channel, conv.group_id, team)
        staff = _pick_for_owner(session, owner) if owner is not None else _pick_in_team(session, team)
        if staff is None or staff.id in handlers(conv):
            continue
        if conv.assignee_id is None:
            assign(conv, staff)
        else:
            assign_co(conv, staff)
        return True
    return False


def handlers(conv: Conversation | None) -> set[uuid.UUID]:
    """正在处理这个会话的人（两组一起处理时是两个人）。"""
    if conv is None:
        return set()
    return {i for i in (conv.assignee_id, conv.co_assignee_id) if i is not None}


def leave(conv: Conversation, staff: Staff) -> bool:
    """两组一起处理的会话，一个人点了结束：只是他这边结束，另一个人接着处理。返回 False 表示他是最后一个，要真的结束会话。"""
    if conv.co_assignee_id is None:
        return False
    if conv.co_assignee_id == staff.id:
        assign_co(conv, None)
        return True
    if conv.assignee_id == staff.id:
        conv.assignee_id, conv.assigned_at = conv.co_assignee_id, conv.co_assigned_at
        assign_co(conv, None)
        return True
    return False


def open_conversation(session: Session, channel: Channel, group_id: str, at: datetime | None = None) -> Conversation:
    """客户发来要处理的消息时调用：群里没有进行中的会话就开一个，并按规则分配。"""
    conv = current(session, channel, group_id)
    if conv is not None:
        # 两组一起处理的群：之前有一组结束了，客户又发消息，那一组再分一个人（那组当时没人在线的，之后定时补）
        cleared = conv.left_team_id is not None
        conv.left_team_id = None
        if fill_co(session, conv) or cleared:
            session.commit()
        return conv
    conv = Conversation(channel=channel, group_id=group_id, opened_at=at or _now())
    assign(conv, pick(session, channel, group_id))
    fill_co(session, conv)  # 两组一起处理的群：另一组也分一个人（第一组没人在线时先给另一组）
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
    elif staff.id not in handlers(conv):
        pair = duty_pair(session, channel, group_id)
        side = side_of(staff, pair)
        present = {side_of(session.get(Staff, sid), pair) for sid in handlers(conv)}
        if pair and side and side not in present and conv.co_assignee_id is None:
            _add_side(session, conv, staff, side, "invite", by=staff)
        elif conv.co_assignee_id is None and staff.team_id in {t.id for t in missing_teams(session, conv)}:
            assign_co(conv, staff)  # 两组一起处理的群，另一组还没人：发起的人接这一组
        else:
            raise Busy(conv.assignee)
    return conv


class NoConversation(Exception):
    """群里没有进行中的会话：直接发起就行，不用接。"""


def take_over(session: Session, staff: Staff, channel: Channel, group_id: str) -> Staff | None:
    """「我来接」：把别人手上进行中的会话接过来，返回原来处理的人（本来就是自己的、或还没分给人的返回 None）。

    两组一起处理的群：接和自己同组的那一份；都不同组时接主处理人那一份。记一条接手记录，不提交。
    """
    conv = current(session, channel, group_id, lock=True)
    if conv is None:
        raise NoConversation("这个群现在没有进行中的会话，直接发起就行")
    if staff.id in handlers(conv):
        return None
    if conv.assignee_id is None:
        assign(conv, staff)
        return None
    co_same = conv.co_assignee_id is not None and staff.team_id is not None and \
        _team_of(session, conv.co_assignee_id) == staff.team_id and _team_of(session, conv.assignee_id) != staff.team_id
    previous = conv.co_assignee if co_same else conv.assignee
    if co_same:
        assign_co(conv, staff)
    else:
        assign(conv, staff)
    session.add(ConversationTakeover(conversation_id=conv.id, channel=channel, group_id=group_id, by_id=staff.id,
                                     by_name=staff.name, from_id=previous.id if previous else None,
                                     from_name=previous.name if previous else "", at=_now()))
    return previous


def taken_from(session: Session, staff: Staff, channel: Channel, group_id: str) -> ConversationTakeover | None:
    """这个群进行中的会话是不是从这个人手里接走的（他再看这个群时告诉他被谁接走了）。"""
    conv = current(session, channel, group_id)
    if conv is None or staff.id in handlers(conv):
        return None
    return session.scalar(select(ConversationTakeover).where(
        ConversationTakeover.conversation_id == conv.id, ConversationTakeover.from_id == staff.id)
        .order_by(ConversationTakeover.at.desc()).limit(1))


def assign_waiting(session: Session) -> int:
    """还没分出去的进行中会话（没负责人的群当时没人在线、刚补上负责人等）按规则再分一次，返回分出去几个。"""
    from app import reach

    moved = 0
    for conv in session.scalars(select(Conversation).where(Conversation.ended_at.is_(None),
                                                           Conversation.assignee_id.is_(None)).with_for_update()):
        if reach.unreachable(session, conv.channel, conv.group_id):
            continue  # 接入的企业微信号都不在的群：工作台回不了，不分给人
        staff = pick(session, conv.channel, conv.group_id)
        if staff is not None:
            assign(conv, staff)
        if staff is not None or fill_co(session, conv, skip_left=True):  # 两组一起处理的群：第一组没人在线先给另一组
            session.flush()  # 会话不自动 flush：先写进去，下一个挑「手上最少」时才算上刚分的
            moved += 1
    session.commit()
    # 两组一起处理的群：另一组当时没人在线的，现在有人上线了就补上；另一组的号刚被拉进群的，也补上
    # （成员名单按 CO_RECHECK 重查，不等默认的 10 分钟）。
    # 先不加锁挑出缺一组的会话（判断群里有哪些号可能要查企业微信成员名单），再只锁这几个
    takers = session.scalar(select(func.count()).select_from(SendAgent).where(
        SendAgent.takes_groups.is_(True), SendAgent.team_id.is_not(None))) or 0
    if takers < 2:
        return moved
    # 自己点了结束的那组不算缺人（客户再发消息才补，见 mark_left）
    ids = [c.id for c in session.scalars(select(Conversation).where(
        Conversation.ended_at.is_(None), Conversation.assignee_id.is_not(None), Conversation.co_assignee_id.is_(None)))
        if any(t.id != c.left_team_id for t in missing_teams(session, c, CO_RECHECK))]
    session.commit()
    if not ids:
        return moved
    for conv in session.scalars(select(Conversation).where(
            Conversation.id.in_(ids), Conversation.ended_at.is_(None), Conversation.co_assignee_id.is_(None))
            .with_for_update().execution_options(populate_existing=True)):
        if fill_co(session, conv, skip_left=True):
            session.flush()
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
    from app import reach

    opened = 0
    for (c, g), at in groups.items():
        if current(session, c, g) is None and not reach.unreachable(session, c, g):
            open_conversation(session, c, g, at)
            opened += 1
    return opened


# ---------- 可见范围 ----------


def visible(session: Session, staff: Staff) -> set[GroupKey] | None:
    """这个人能看的群；管理员返回 None 表示全部。"""
    if staff.role == Role.ADMIN:
        return None
    owned = list(session.execute(select(GroupOwner.channel, GroupOwner.group_id).where(GroupOwner.owner_id == staff.id)))
    team = session.get(Team, staff.team_id) if staff.team_id else None
    if team and team.ops_for_team_id:
        owned += list(session.execute(select(GroupOwner.channel, GroupOwner.group_id)
            .join(Staff, GroupOwner.owner_id == Staff.id).where(Staff.team_id == team.ops_for_team_id)))
    # 混合群里某条产品线的负责人（审核那条线的知识时要能回到会话看上下文）
    owned += list(session.execute(
        select(GroupLineOwner.channel, GroupLineOwner.group_id).where(GroupLineOwner.owner_id == staff.id)))
    # 某个组在群里的负责人（如按任务表绑的中台运维）
    owned += list(session.execute(
        select(GroupTeamOwner.channel, GroupTeamOwner.group_id).where(GroupTeamOwner.owner_id == staff.id)))
    handling = session.execute(
        select(Conversation.channel, Conversation.group_id)
        .where(or_(Conversation.assignee_id == staff.id, Conversation.co_assignee_id == staff.id),
               Conversation.ended_at.is_(None))
    )
    return {(c, g) for c, g in owned} | {(c, g) for c, g in handling}


def ensure_access(session: Session, staff: Staff, channel: Channel, group_id: str) -> None:
    keys = visible(session, staff)
    if keys is not None and (channel, group_id) not in keys:
        took = taken_from(session, staff, channel, group_id)
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"这个群已被{took.by_name}接走" if took else "这个群没有分给你")


def can_reassign(session: Session, staff: Staff, channel: Channel, group_id: str, conv: Conversation) -> bool:
    """管理员、群负责人、正在处理的人（含两组一起处理时的另一人）可以把会话转给别人。"""
    if staff.role == Role.ADMIN or staff.id in handlers(conv):
        return True
    owner = owner_of(session, channel, group_id)
    return owner is not None and owner.id == staff.id


def release(session: Session, staff: Staff) -> int:
    """成员被停用或改成管理员：手上进行中的会话按规则重新分配（调用方先把改动写进库，再负责 commit）。"""
    moved = 0
    for conv in session.scalars(
        select(Conversation).where(Conversation.co_assignee_id == staff.id, Conversation.ended_at.is_(None))
    ).all():
        assign_co(conv, None)
        fill_co(session, conv)
        session.flush()
        moved += 1
    for conv in session.scalars(
        select(Conversation).where(Conversation.assignee_id == staff.id, Conversation.ended_at.is_(None))
    ).all():
        if leave(conv, staff):  # 两组一起处理：另一人接过来，他那组再分一个
            fill_co(session, conv)
        else:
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


@dataclass
class DutyPair:
    support: Team
    ops: Team


def team_sides(session: Session) -> dict[uuid.UUID, str]:
    """配了运维搭档的组各算哪一边：{组 id: "support" | "ops"}。一个都没配就是空的。

    一次查完，用来在列表、提醒这些按人判断的地方免掉逐群查发送号（那会查企业微信成员名单）。
    """
    sides: dict[uuid.UUID, str] = {}
    for ops in session.scalars(select(Team).where(Team.ops_for_team_id.is_not(None)).order_by(Team.name)):
        sides.setdefault(ops.ops_for_team_id, "support")
        sides[ops.id] = "ops"
    return sides


def duty_pair(session: Session, channel: Channel, group_id: str, network: bool = True) -> DutyPair | None:
    """这个群要分技术支持和运维吗：群里的发送号归的组配了运维搭档就返回这一对，否则 None。

    network=False：判断群里有哪些号时只用缓存的企业微信成员名单（打开群、刷新聊天记录用，不让页面等企业微信）。
    """
    if not session.scalar(select(Team.id).where(Team.ops_for_team_id.is_not(None)).limit(1)):
        return None  # 没有组配运维搭档：不用查群里有哪些发送号
    from app.channels.wecom import single
    if channel == Channel.WECOM and single.parse(group_id):
        return None
    for team in account_teams(session, channel, group_id, network=network):
        ops = session.scalar(select(Team).where(Team.ops_for_team_id == team.id).order_by(Team.name))
        if ops:
            return DutyPair(team, ops)
    return None


def side_of(staff: Staff | None, pair: DutyPair | None) -> str | None:
    if not staff or not pair:
        return None
    if staff.team_id == pair.support.id:
        return "support"
    if staff.team_id == pair.ops.id:
        return "ops"
    return None


def pick_side(session: Session, conv: Conversation, side: str, pair: DutyPair) -> Staff | None:
    team = pair.support if side == "support" else pair.ops
    owner = team_owner(session, conv.channel, conv.group_id, team)
    return _pick_for_owner(session, owner) if owner else _pick_in_team(session, team)


def _add_side(session: Session, conv: Conversation, staff: Staff, side: str, kind: str,
              by: Staff | None = None, reason: str | None = None) -> ConversationJoin:
    if conv.assignee_id is None:
        assign(conv, staff)
    elif conv.co_assignee_id is None:
        old = session.get(Staff, conv.assignee_id)
        pair = duty_pair(session, conv.channel, conv.group_id)
        if side == "support" and side_of(old, pair) == "ops":
            old_at = conv.assigned_at
            assign(conv, staff)
            conv.co_assignee_id, conv.co_assigned_at = old.id, old_at
        else:
            assign_co(conv, staff)
    else:
        raise HTTPException(status.HTTP_409_CONFLICT, "这个群已经有两人在处理")
    record = ConversationJoin(conversation_id=conv.id, channel=conv.channel, group_id=conv.group_id,
                              staff_id=staff.id, staff_name=staff.name, by_id=by.id if by else None,
                              by_name=by.name if by else None, kind=kind, side=side, reason=reason, at=_now())
    session.add(record)
    return record


def apply_duty(session: Session, conv: Conversation, sug: Suggestion, duty: str, reason: str,
               round_messages: list[Message] | None = None) -> list[ConversationJoin]:
    pair = duty_pair(session, conv.channel, conv.group_id)
    if not pair or duty == "none":
        return []
    result = []
    for side in (["support", "ops"] if duty == "both" else [duty]):
        present = {side_of(session.get(Staff, sid), pair) for sid in handlers(conv)}
        if side in present:
            continue
        staff = pick_side(session, conv, side, pair)
        if not staff:
            continue
        main = session.get(Staff, conv.assignee_id) if conv.assignee_id else None
        first = min((m.sent_at for m in (round_messages or [session.get(Message, sug.message_id)])))
        aware = lambda dt: dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        fresh = (not conv.started_by and aware(conv.opened_at) >= aware(first) - timedelta(seconds=2)
                 and not session.scalar(select(ConversationTakeover.id).where(ConversationTakeover.conversation_id == conv.id).limit(1))
                 and not session.scalar(select(ConversationJoin.id).where(ConversationJoin.conversation_id == conv.id).limit(1))
                 and not session.scalar(select(SendTask.id).where(SendTask.channel == conv.channel,
                         SendTask.group_id == conv.group_id, SendTask.created_at >= conv.opened_at).limit(1)))
        # 另一发送号已占 co 时，只替换 BI 侧，保留中台成员。
        co = session.get(Staff, conv.co_assignee_id) if conv.co_assignee_id else None
        support = main if side_of(main, pair) == "support" else (co if side_of(co, pair) == "support" else None)
        if side == "ops" and duty == "ops" and fresh and support:
            if support.id == conv.assignee_id:
                assign(conv, staff)
            else:
                assign_co(conv, staff)
            record = ConversationJoin(conversation_id=conv.id, channel=conv.channel, group_id=conv.group_id,
                staff_id=staff.id, staff_name=staff.name, kind="ai_switch", side=side,
                from_name=support.name, reason=reason, at=_now())
            session.add(record)
            result.append(record)
        elif conv.assignee_id is None or conv.co_assignee_id is None:
            result.append(_add_side(session, conv, staff, side, "ai_add", reason=reason))
        else:
            label = "技术支持" if side == "support" else "运维"
            sug.duty_reason = (sug.duty_reason or reason or "") + f"（已有两个组在处理，没能自动拉 {label} 那边的人，需要时请转给他们）"
    if duty == "both" and conv.assignee_id and conv.co_assignee_id:
        if side_of(session.get(Staff, conv.assignee_id), pair) == "ops" and side_of(session.get(Staff, conv.co_assignee_id), pair) == "support":
            conv.assignee_id, conv.co_assignee_id = conv.co_assignee_id, conv.assignee_id
            conv.assigned_at, conv.co_assigned_at = conv.co_assigned_at, conv.assigned_at
    return result


def invite(session: Session, staff: Staff, channel: Channel, group_id: str, side: str,
           target_id: uuid.UUID | None = None) -> Staff:
    pair = duty_pair(session, channel, group_id)
    if not pair:
        raise HTTPException(status.HTTP_409_CONFLICT, "这个群不分技术支持和运维")
    conv = current(session, channel, group_id, lock=True)
    if not conv:
        raise HTTPException(status.HTTP_409_CONFLICT, "这个群现在没有进行中的会话")
    if not can_reassign(session, staff, channel, group_id, conv) and not (target_id == staff.id and side_of(staff, pair) == side):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权邀请处理人")
    for sid in handlers(conv):
        person = session.get(Staff, sid)
        if side_of(person, pair) == side:
            raise HTTPException(status.HTTP_409_CONFLICT, f"{person.name} 已经在处理{'运维' if side == 'ops' else '技术支持'}这边了")
    target = session.get(Staff, target_id) if target_id else pick_side(session, conv, side, pair)
    if target_id and (not target or not target.active or side_of(target, pair) != side):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "指定成员不在对应组或已离职")
    if target_id:
        auth.not_developer(target)
    if not target:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{pair.ops.name if side == 'ops' else pair.support.name}还没有人")
    if conv.assignee_id and conv.co_assignee_id:
        names = [session.get(Staff, sid).name for sid in (conv.assignee_id, conv.co_assignee_id)]
        raise HTTPException(status.HTTP_409_CONFLICT, f"这个群已经有{names[0]}、{names[1]}在处理，请先让一人结束或转给运维")
    _add_side(session, conv, target, side, "invite", by=staff)
    return target
