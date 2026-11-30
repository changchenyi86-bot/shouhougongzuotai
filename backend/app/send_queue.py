"""自动发送队列。

流程：技术支持在工作台确认发送 → 建一条发送任务排队 → 电脑端发送程序（windows-agent/）领取任务，
操作官方企业微信客户端打开对应的群、核对群名、粘贴并发送 → 回报成功或失败。

安全约束：
- 只有人在工作台点了确认才会建任务；
- 发送端离线、群名未知、有同名群时直接拒绝，提示人工发送，不排队碰运气；
- 两次发送之间有最小间隔，每个群每小时有条数上限；
- 排队太久的任务自动取消（避免发送端恢复后才发出过时的回复）；
- 发送中太久没回报的任务标记为「结果未知」，不自动重发，由人到群里确认，避免重复发送。
"""

import uuid
import time
from collections import Counter
from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, delete, distinct, func, or_, select, update
from sqlalchemy.orm import Session

from app.config import settings
from app.models import (Channel, GroupSendAgent, Message, SendAgent, SendMembership, SendStatus, SendTask,
                        Staff, Suggestion, Team)

S = SendStatus
# 发送还没有结果、需要人跟进的状态：这些建议留在「待处理」里
PENDING = {S.QUEUED, S.SENDING, S.FAILED, S.CANCELLED}
NEEDS_ACTION = {S.FAILED, S.CANCELLED}  # 没发出去，要有人重发或手动处理
SUPPORTED_CHANNELS = {Channel.WECOM}


class SendRejected(Exception):
    """不能自动发送（给人看的原因）。"""


class SendNeedsConfirm(SendRejected):
    def __init__(self, message: str, agent: SendAgent):
        self.agent_id, self.label = agent.agent_id, label(agent)
        super().__init__(f"{message}。要改用 {self.label} 发吗？")


def rejection_detail(exc: SendRejected):
    if isinstance(exc, SendNeedsConfirm):
        return {"code": "confirm_agent", "message": str(exc), "agent_id": exc.agent_id, "label": exc.label}
    return str(exc)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: datetime | None) -> datetime | None:
    # SQLite 读回的时间不带时区，统一按 UTC 处理
    return dt.replace(tzinfo=timezone.utc) if dt and dt.tzinfo is None else dt


def enabled() -> bool:
    return bool(settings.send_agent_token)


def online_agents(session: Session) -> list[SendAgent]:
    cutoff = _now() - timedelta(seconds=settings.send_agent_offline_seconds)
    return list(session.scalars(select(SendAgent).where(SendAgent.last_seen >= cutoff).order_by(SendAgent.agent_id)))


def ready_agents(session: Session) -> list[SendAgent]:
    return [a for a in online_agents(session) if a.wecom_ready]



def known_agents(session: Session) -> list[SendAgent]:
    cutoff = _now() - timedelta(days=settings.send_agent_forget_days)
    return list(session.scalars(select(SendAgent).where(SendAgent.last_seen >= cutoff).order_by(SendAgent.agent_id)))


def is_online(agent: SendAgent) -> bool:
    return bool(agent.last_seen and _aware(agent.last_seen) >= _now() - timedelta(seconds=settings.send_agent_offline_seconds))


def is_ready(agent: SendAgent) -> bool:
    return is_online(agent) and agent.wecom_ready


def label(agent: SendAgent) -> str:
    return f"{agent.agent_id}（{agent.account_name}）" if agent.account_name else agent.agent_id


def account_name(session: Session, account_id: str | None) -> str | None:
    if not account_id:
        return None
    return session.scalar(select(Message.sender_name).where(
        Message.channel == Channel.WECOM, Message.sender_id == account_id,
        Message.sender_name.is_not(None), Message.sender_name != "").order_by(Message.sent_at.desc()).limit(1))


def set_account(session: Session, agent: SendAgent, account_id: str | None, source: str | None) -> None:
    if agent.account_id != account_id:
        session.execute(delete(SendMembership).where(SendMembership.agent_id == agent.agent_id))
    agent.account_id, agent.account_source = account_id, source
    agent.account_name = account_name(session, account_id)


LEARN_DAYS = 30  # 认号只看最近这么多天发出的任务，库大了也不慢
_last_learned = float("-inf")  # 设置页上次认号的时间（心跳里另有每台 5 分钟一次的节流）


def learn_accounts(session: Session, min_interval: float = 0) -> None:
    """认出每台发送电脑登录的是哪个企业微信号：它发出的回复在会话存档里是谁说的。

    管理员指定过的不改。min_interval：距上次认号不到这么多秒就跳过（页面定时刷新时用）。
    """
    global _last_learned
    from app.channels.wecom.archive import sender_kind

    if min_interval:
        now = time.monotonic()
        if now - _last_learned < min_interval:
            return
        _last_learned = now
    learnable = list(session.scalars(select(SendAgent.agent_id).where(
        or_(SendAgent.account_source.is_(None), SendAgent.account_source != "admin"))))
    if not learnable:
        return
    since = _now() - timedelta(days=LEARN_DAYS)
    rows = session.execute(select(SendTask.agent_id, Message.sender_id, Message.sent_at, SendTask.created_at)
        .join(Message, and_(Message.channel == SendTask.channel, Message.group_id == SendTask.group_id,
                            Message.content == SendTask.content, Message.sent_at >= SendTask.created_at))
        .where(SendTask.channel == Channel.WECOM, SendTask.status == S.SENT, SendTask.created_at >= since,
               SendTask.agent_id.in_(learnable), SendTask.content != ""))
    counts: dict[str, Counter] = {}
    for agent_id, sender, sent, created in rows:
        if _aware(sent) <= _aware(created) + timedelta(minutes=10) and sender_kind(sender) == "internal":
            counts.setdefault(agent_id, Counter())[sender] += 1
    for agent in session.scalars(select(SendAgent)).all():
        if agent.account_source == "admin" or not counts.get(agent.agent_id):
            continue
        chosen = sorted(counts[agent.agent_id].items(), key=lambda pair: (-pair[1], pair[0]))[0][0]
        set_account(session, agent, chosen, "learned")
    session.flush()


def _directory_member_ids(channel: Channel, group_id: str) -> set[str]:
    if channel != Channel.WECOM:
        return set()
    from app.channels.wecom.archive import get_syncer
    syncer = get_syncer()
    return syncer.directory.member_ids(group_id) if syncer and syncer.directory else set()


def membership(session: Session, channel: Channel, group_id: str, agent: SendAgent) -> bool | None:
    recorded = session.get(SendMembership, (channel, group_id, agent.agent_id))
    if recorded is not None and recorded.account_id == agent.account_id:
        return recorded.member
    if not agent.account_id:
        return None
    if session.scalar(select(Message.id).where(Message.channel == channel, Message.group_id == group_id,
                                              Message.sender_id == agent.account_id).limit(1)):
        return True
    ids = _directory_member_ids(channel, group_id)
    return agent.account_id in ids if ids else None


def handling_team(session: Session, staff: Staff | None, channel: Channel, group_id: str) -> uuid.UUID | None:
    from app import routing
    if staff and staff.team_id:
        return staff.team_id
    owner = routing.owner_of(session, channel, group_id)
    return owner.team_id if owner else None


def primary(session: Session, agents: list[SendAgent], channel: Channel, group_id: str,
            team_id: uuid.UUID | None) -> SendAgent | None:
    if not agents:
        return None
    preferred = session.get(GroupSendAgent, (channel, group_id, str(team_id) if team_id else ""))
    if preferred:
        chosen = next((a for a in agents if a.agent_id == preferred.agent_id), None)
        if chosen:
            return chosen
    def key(a):
        sent_at = session.scalar(select(func.max(SendTask.finished_at)).where(
            SendTask.agent_id == a.agent_id, SendTask.status == S.SENT,
            SendTask.channel == channel, SendTask.group_id == group_id))
        spoke_at = session.scalar(select(func.max(Message.sent_at)).where(
            Message.channel == channel, Message.group_id == group_id, Message.sender_id == a.account_id)) if a.account_id else None
        recent = max((_aware(t).timestamp() for t in (sent_at, spoke_at) if t), default=0)
        total = session.scalar(select(func.count(SendTask.id)).where(SendTask.agent_id == a.agent_id, SendTask.status == S.SENT))
        return (-recent, -total, a.agent_id)
    return min(agents, key=key)


@dataclass
class Route:
    agent: SendAgent | None
    team_id: uuid.UUID | None
    confirm: SendAgent | None = None
    message: str | None = None


def route(session: Session, channel: Channel, group_id: str, team_id: uuid.UUID | None,
          agent_id: str | None = None, exclude: Collection[str] = ()) -> Route:
    agents = [a for a in known_agents(session) if a.agent_id not in exclude]
    if agent_id:
        agent = next ( (a for a in agents if a.agent_id == agent_id), None)
        if agent is None:
            return Route(None, team_id, message="找不到指定的发送程序")
        if not is_ready(agent):
            return Route(None, team_id, message="指定的发送程序不在线或企业微信未登录")
        if membership(session, channel, group_id, agent) is False:
            return Route(None, team_id, message="指定的发送号不在这个群里")
        return Route(agent, team_id)
    if len(agents) == 1 and len(known_agents(session)) == 1 and not exclude:
        return Route(agents[0] if is_ready(agents[0]) else None, team_id,
                     message=None if is_ready(agents[0]) else "电脑端发送程序不在线或企业微信未登录")
    if not agents:
        return Route(None, team_id, message="电脑端发送程序不在线或企业微信未登录")
    states = [(a, membership(session, channel, group_id, a)) for a in agents]
    pool = [a for a, member in states if member is True] or [a for a, member in states if member is None]
    if not pool:
        return Route(None, team_id, message="发送电脑登录的企业微信号都不在这个群里")
    same = [a for a in pool if team_id and a.team_id == team_id]
    if same:
        ready = [a for a in same if is_ready(a)]
        if ready:
            return Route(primary(session, ready, channel, group_id, team_id), team_id)
        team = session.get(Team, team_id)
        message = f"{team.name if team else '该组'}的发送号 {'、'.join(label(a) for a in same)} 现在不在线"
        other = [a for a in pool if a.team_id != team_id and is_ready(a)]
        other_primaries = []
        for other_team in {a.team_id for a in other}:
            choice = primary(session, [a for a in other if a.team_id == other_team], channel, group_id, other_team)
            if choice:
                other_primaries.append(choice)
        return Route(None, team_id, primary(session, other_primaries, channel, group_id, None), message)
    ready = [a for a in pool if is_ready(a)]
    return Route(primary(session, ready, channel, group_id, team_id), team_id,
                 message=None if ready else f"群里的发送号 {'、'.join(label(a) for a in pool)} 都不在线")


def _reroute(session: Session, task: SendTask, exclude: Collection[str]) -> Route:
    result = route(session, task.channel, task.group_id, task.team_id, exclude=exclude)
    # 失败或掉线不能因排除原号而静默跨组；原组在群里有号即需要确认。
    if result.agent and task.team_id and result.agent.team_id != task.team_id:
        same = [a for a in known_agents(session) if a.team_id == task.team_id and
                (a.agent_id in exclude or membership(session, task.channel, task.group_id, a) is not False)]
        if same:
            return Route(None, task.team_id, result.agent, "同组发送号暂时无法发送")
    return result


def _handoff(task: SendTask, text: str) -> None:
    task.handoff = f"{task.handoff}；{text}" if task.handoff else text


def _record_membership(session: Session, task: SendTask, agent_id: str, member: bool, source: str) -> None:
    agent = session.get(SendAgent, agent_id)
    row = session.get(SendMembership, (task.channel, task.group_id, agent_id))
    if row is None:
        row = SendMembership(channel=task.channel, group_id=task.group_id, agent_id=agent_id)
        session.add(row)
    row.member, row.source, row.account_id, row.updated_at = member, source, agent.account_id if agent else None, _now()
    session.flush()

def target_group_name(session: Session, channel: Channel, group_id: str) -> str:
    """群在企业微信客户端里显示的名字。发送程序靠它搜索并核对，不唯一时拒绝，宁可不发也不发错群。"""
    name = session.scalar(
        select(Message.group_name)
        .where(Message.channel == channel, Message.group_id == group_id,
               Message.group_name.is_not(None), Message.group_name != "")
        .order_by(Message.sent_at.desc())
        .limit(1)
    )
    if not name:
        raise SendRejected("还不知道这个群在企业微信里的名字，无法自动发送，请复制后手动发送")
    others = session.scalar(
        select(func.count(distinct(Message.group_id))).where(
            Message.channel == channel, Message.group_name == name, Message.group_id != group_id
        )
    )
    if others:
        raise SendRejected(f"有不止一个群叫「{name}」，为避免发错群，请复制后手动发送（或在企业微信里把群名改成不同的）")
    return name


def _check_group_rate(session: Session, group_id: str) -> None:
    since = _now() - timedelta(hours=1)
    count = session.scalar(
        select(func.count(SendTask.id)).where(
            SendTask.group_id == group_id, SendTask.created_at >= since,
            SendTask.status.in_([S.QUEUED, S.SENDING, S.SENT]),
        )
    )
    if count >= settings.send_group_max_per_hour:
        raise SendRejected(f"这个群 1 小时内已自动发送 {count} 条，达到上限，请复制后手动发送")


def latest_task(session: Session, suggestion_id: uuid.UUID) -> SendTask | None:
    return session.scalar(
        select(SendTask).where(SendTask.suggestion_id == suggestion_id).order_by(SendTask.created_at.desc()).limit(1)
    )


def _sync(session: Session, task: SendTask) -> None:
    """把任务状态同步到建议上（只同步该建议最近的一次任务）。"""
    if task.suggestion_id is None:
        return
    latest = latest_task(session, task.suggestion_id)
    if latest is not None and latest.id != task.id:
        return
    sug = session.get(Suggestion, task.suggestion_id)
    agent = session.get(SendAgent, task.agent_id or task.assigned_agent) if task.agent_id or task.assigned_agent else None
    sug.send_agent = label(agent) if agent else (task.agent_id or task.assigned_agent)
    sug.send_status = task.status
    sug.send_error = task.error if task.status == S.FAILED else None
    sug.sent_at = task.finished_at if task.status == S.SENT else None


def enqueue(session: Session, channel: Channel, group_id: str, content: str, attachment_ids: list[uuid.UUID],
            operator: str | None, sug: Suggestion | None = None, mentions: list[dict] | None = None,
            *, staff: Staff | None = None, agent_id: str | None = None) -> SendTask:
    """建发送任务（调用方负责 commit）。不能自动发送时抛 SendRejected。

    mentions：文字里要真正 @ 的群成员（mentions.check 核对过的），发送程序在企业微信里逐个 @。
    """
    if channel not in SUPPORTED_CHANNELS:
        raise SendRejected("这个渠道暂不支持自动发送，请复制后手动发送")
    if not enabled():
        raise SendRejected("自动发送未启用，请复制后手动发送")
    team_id = handling_team(session, staff, channel, group_id)
    selected = route(session, channel, group_id, team_id, agent_id)
    if selected.confirm:
        raise SendNeedsConfirm(selected.message or "同组发送号暂时无法发送", selected.confirm)
    if not selected.agent:
        raise SendRejected((selected.message or "无法选择发送号") + "，请复制后手动发送")
    if not content.strip() and not attachment_ids:
        raise SendRejected("没有要发送的内容")
    name = target_group_name(session, channel, group_id)
    _check_group_rate(session, group_id)
    task = SendTask(suggestion_id=sug.id if sug else None, channel=channel, group_id=group_id, group_name=name,
                    content=content, attachment_ids=[str(a) for a in attachment_ids] or None,
                    mentions=mentions or None, created_by=operator, created_at=_now(),
                    assigned_agent=selected.agent.agent_id, team_id=team_id)
    session.add(task)
    session.flush()
    _sync(session, task)
    if sug is not None:
        sug.delivery = "agent"
    return task


def expire_stale(session: Session) -> None:
    """取消排队太久的任务；发送中太久没回报的标记为结果未知。"""
    now = _now()
    queued_cutoff = now - timedelta(minutes=settings.send_queue_timeout_minutes)
    stale = select(SendTask).where(SendTask.status == S.QUEUED, SendTask.created_at < queued_cutoff).with_for_update(skip_locked=True)
    for task in session.scalars(stale).all():
        task.status, task.finished_at = S.FAILED, now
        task.error = (f"排队超过 {settings.send_queue_timeout_minutes} 分钟没有发出（发送程序可能离线），已取消，消息没有发出。"
                      "请重新发送或复制后手动发送")
        _sync(session, task)
    session.flush()
    for task in session.scalars(select(SendTask).where(
            SendTask.status == S.QUEUED, SendTask.assigned_agent.is_not(None))
            .with_for_update(skip_locked=True)).all():
        agent = session.get(SendAgent, task.assigned_agent)
        if agent and is_ready(agent):
            continue
        unavailable_since = (_aware(agent.last_seen) + timedelta(seconds=settings.send_agent_offline_seconds)
                             if agent and not is_online(agent) else
                             (_aware(agent.unready_since) if agent and agent.unready_since else _aware(task.created_at)))
        if max(unavailable_since, _aware(task.created_at)) > now - timedelta(seconds=15):
            continue
        result = _reroute(session, task, [task.assigned_agent])
        if result.agent:
            old = label(agent) if agent else task.assigned_agent
            task.assigned_agent = result.agent.agent_id
            _handoff(task, f"{old} 离线，改由 {label(result.agent)} 发送")
            _sync(session, task)
    sending_cutoff = now - timedelta(minutes=settings.send_result_timeout_minutes)
    for task in session.scalars(
        select(SendTask).where(SendTask.status == S.SENDING, SendTask.claimed_at < sending_cutoff).with_for_update(skip_locked=True)
    ).all():
        task.status, task.finished_at, task.timed_out = S.FAILED, now, True
        task.error = "发送程序一直没有回报结果，可能发出了也可能没有。请先到企业微信群里看一下，确认没发出再重新发送，避免重复"
        _sync(session, task)
    session.commit()


def has_queued(session: Session, agent_id: str) -> bool:
    """有没有在排队的任务（发送程序等任务时用来快速看一眼）。"""
    return session.scalar(select(SendTask.id).where(SendTask.status == S.QUEUED,
        or_(SendTask.assigned_agent == agent_id, SendTask.assigned_agent.is_(None))).limit(1)) is not None


OLD_AGENT_MENTION = "发送电脑上的发送程序是旧版本，{names}没 @ 上，按普通文字发出，对方收不到 @ 提醒。请更新发送程序"


def claim(session: Session, agent_id: str, features: list[str] | None = None) -> tuple[SendTask | None, float]:
    """发送程序领取下一条任务。返回 (任务或 None, 建议多少秒后再来)。

    features 是发送程序会做的事。旧版本没有 mentions：任务照常交给它（「@名字」按普通文字发出），
    并先记下提示，发出后工作台能看到这些人没有真正 @ 上。
    """
    expire_stale(session)
    last = _aware(session.scalar(select(func.max(SendTask.claimed_at)).where(SendTask.agent_id == agent_id)))
    agent = session.get(SendAgent, agent_id)
    retry_last = _aware(agent.retry_claimed_at) if agent else None
    if retry_last and (last is None or retry_last > last):
        last = retry_last
    if last is not None:
        wait = settings.send_min_interval_seconds - (_now() - last).total_seconds()
        if wait > 0:
            return None, wait
    task = session.scalar(
        select(SendTask).where(SendTask.status == S.QUEUED,
            or_(SendTask.assigned_agent == agent_id, SendTask.assigned_agent.is_(None))).order_by(SendTask.created_at)
        .limit(1).with_for_update(skip_locked=True)
    )
    if task is None:
        return None, 0
    # 条件更新：多个发送程序同时领取时只有一个能拿到
    claimed = session.execute(
        update(SendTask).where(SendTask.id == task.id, SendTask.status == S.QUEUED,
                               or_(SendTask.assigned_agent == agent_id, SendTask.assigned_agent.is_(None)))
        .values(status=S.SENDING, agent_id=agent_id, claimed_at=_now())
    ).rowcount
    if not claimed:
        session.rollback()
        return None, 0
    session.refresh(task)
    if task.mentions and "mentions" not in (features or []):
        names = "、".join(f"「{m.get('name')}」" for m in task.mentions)
        task.warning = OLD_AGENT_MENTION.format(names=names)
    _sync(session, task)
    session.commit()
    return task, 0


class ReportConflict(Exception):
    pass


def report(session: Session, task_id: uuid.UUID, agent_id: str, ok: bool, error: str | None,
           warning: str | None = None, nothing_sent: bool = False, reason: str | None = None) -> SendTask | None:
    """发送程序回报结果。重复回报同一结果是幂等的。warning：发出去了、但有没做到的（如有人没 @ 上）。"""
    task = session.get(SendTask, task_id, with_for_update=True)
    if task is None:
        return None
    if task.agent_id != agent_id:
        raise ReportConflict("这条任务不是由该发送程序领取的")
    if task.status == S.QUEUED:
        raise ReportConflict("任务已重新排队，不能回报")
    new_status = S.SENT if ok else S.FAILED
    # 超时被标记为「结果未知」后，迟到的真实结果仍然接受
    if task.status == S.SENDING or (task.status == S.FAILED and task.timed_out):
        if ok:
            _record_membership(session, task, agent_id, True, "sent")
        elif reason == "group_not_found":
            _record_membership(session, task, agent_id, False, "not_found")
        if not ok and nothing_sent and task.status == S.SENDING:
            tried = list(task.tried_agents or [])
            if agent_id not in tried:
                tried.append(agent_id)
            task.tried_agents = tried
            result = _reroute(session, task, tried)
            if result.agent:
                old = session.get(SendAgent, agent_id)
                if old:
                    old.retry_claimed_at = task.claimed_at
                _handoff(task, f"{label(old) if old else agent_id} 没发出（{(error or reason or '发送失败')[:60]}），改由 {label(result.agent)} 发送")
                task.status, task.assigned_agent, task.claimed_at, task.error = S.QUEUED, result.agent.agent_id, None, None
                task.agent_id = None
                _sync(session, task)
                session.commit()
                return task
            if result.confirm:
                error = (error or "发送失败") + f"。同组没有别的号能发，可以改用 {label(result.confirm)} 重新发送"
        task.status, task.finished_at, task.timed_out = new_status, _now(), False
        task.error = None if ok else (error or "发送失败")
        if warning:
            task.warning = warning
        _sync(session, task)
        session.commit()
    elif task.status != new_status:
        raise ReportConflict(f"任务当前状态为 {task.status.value}，不能改为 {new_status.value}")
    return task


_last_learning: dict[str, float] = {}


def heartbeat(session: Session, agent_id: str, wecom_ready: bool, detail: str | None, version: str | None) -> None:
    agent = session.get(SendAgent, agent_id) or SendAgent(agent_id=agent_id)
    if not agent.created_at:
        agent.created_at = _now()
    if wecom_ready:
        agent.unready_since = None
    elif not agent.unready_since or agent.wecom_ready:
        agent.unready_since = _now()
    agent.last_seen, agent.wecom_ready, agent.detail, agent.version = _now(), wecom_ready, detail, version
    session.add(agent)
    session.flush()
    now = time.monotonic()
    if now - _last_learning.get(agent_id, float("-inf")) >= 300:
        learn_accounts(session)
        _last_learning[agent_id] = now
    session.commit()


# ---------- 失败或取消后的处理（按任务） ----------


def resend_task(session: Session, task: SendTask, operator: str | None, staff: Staff | None = None,
                agent_id: str | None = None) -> SendTask:
    if task.status not in (S.FAILED, S.CANCELLED):
        raise ReportConflict("只有发送失败或已取消的可以重新发送")
    if task.replaced_by is not None:
        raise ReportConflict("已经重新发送过了")
    sug = session.get(Suggestion, task.suggestion_id) if task.suggestion_id else None
    new = enqueue(session, task.channel, task.group_id, task.content,
                  [uuid.UUID(a) for a in task.attachment_ids or []], operator, sug, task.mentions, staff=staff, agent_id=agent_id)
    task.replaced_by = new.id  # 原任务由新任务接替，不再算待处理
    return new


def cancel_task(session: Session, task: SendTask) -> None:
    if task.status != S.QUEUED:
        raise ReportConflict("只能取消还在排队的发送（已经在发送中的无法撤回）")
    claimed = session.execute(
        update(SendTask).where(SendTask.id == task.id, SendTask.status == S.QUEUED)
        .values(status=S.CANCELLED, finished_at=_now())
    ).rowcount
    if not claimed:
        session.rollback()
        raise ReportConflict("发送程序刚刚开始发送，无法取消")
    session.refresh(task)
    _sync(session, task)


def dismiss_task(session: Session, task: SendTask) -> None:
    """发送失败或取消后，技术支持已自己在企业微信里发出（或不再需要发）。"""
    if task.status not in (S.FAILED, S.CANCELLED):
        raise ReportConflict("只有发送失败或已取消的可以标记为已手动处理")
    task.status = S.MANUAL
    _sync(session, task)
    if task.suggestion_id:
        session.get(Suggestion, task.suggestion_id).delivery = "manual"


# ---------- 按建议（取该建议最近一次任务） ----------


def _latest_or_conflict(session: Session, sug: Suggestion) -> SendTask:
    task = latest_task(session, sug.id)
    if task is None:
        raise ReportConflict("这条回复没有自动发送过")
    return task


def resend(session: Session, sug: Suggestion, operator: str | None, staff: Staff | None = None,
           agent_id: str | None = None) -> SendTask:
    return resend_task(session, _latest_or_conflict(session, sug), operator, staff, agent_id)


def cancel(session: Session, sug: Suggestion) -> None:
    cancel_task(session, _latest_or_conflict(session, sug))


def mark_manual(session: Session, sug: Suggestion) -> None:
    dismiss_task(session, _latest_or_conflict(session, sug))
