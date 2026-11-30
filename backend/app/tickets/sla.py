"""工单计时与暂停规则。"""
from datetime import datetime, timedelta, timezone
import math

from app.config import settings
from app.tickets.worktime import DAY_SECONDS, add_work_seconds, work_seconds_between

LIMITS = {"P0": (1800, 14400), "P1": (7200, DAY_SECONDS), "P2": (DAY_SECONDS, DAY_SECONDS * 3)}
PAUSED = {"wait_customer", "wait_rd"}
DONE = {"solved", "closed"}


def utc(value):
    return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)


def elapsed(start, end, priority):
    start, end = utc(start), utc(end)
    if priority == "P0":
        return (end - start).total_seconds()
    return work_seconds_between(start, end, settings.ticket_holidays, settings.ticket_workdays)


def add(start, seconds, priority):
    start = utc(start)
    if priority == "P0":
        return start + timedelta(seconds=seconds)
    return add_work_seconds(start, seconds, settings.ticket_holidays, settings.ticket_workdays)


def recalculate(ticket):
    first, resolve = LIMITS[ticket.priority]
    ticket.first_response_due = add(ticket.created_at, first, ticket.priority)
    ticket.resolve_due = add(ticket.created_at, resolve + (ticket.paused_seconds or 0), ticket.priority)


def recalculate_priority(session, ticket):
    """按新优先级重新度量每段暂停；旧优先级下的秒数不能直接换算。"""
    from sqlalchemy import select
    from app.models import TicketEvent

    events = session.scalars(select(TicketEvent).where(
        TicketEvent.ticket_id == ticket.id, TicketEvent.kind == "status"
    ).order_by(TicketEvent.at, TicketEvent.id)).all()
    started = None
    seconds = 0
    first, resolve = LIMITS[ticket.priority]
    ticket.first_response_due = add(ticket.created_at, first, ticket.priority)
    due = add(ticket.created_at, resolve, ticket.priority)
    for event in events:
        data = event.data or {}
        old, new = data.get("from"), data.get("to")
        if old not in PAUSED and new in PAUSED:
            started = event.at
        elif old in PAUSED and new not in PAUSED and started is not None:
            duration = max(0, int(elapsed(started, event.at, ticket.priority)))
            seconds += duration
            if utc(started) < utc(due):
                due = add(due, duration, ticket.priority)
            started = None
    ticket.paused_seconds = seconds
    ticket.resolve_due = due


def change_pause(ticket, old_status, new_status, now):
    if old_status in PAUSED and new_status not in PAUSED and ticket.paused_at:
        paused = max(0, int(elapsed(ticket.paused_at, now, ticket.priority)))
        ticket.paused_seconds = (ticket.paused_seconds or 0) + paused
        if utc(ticket.paused_at) < utc(ticket.resolve_due):
            ticket.resolve_due = add(ticket.resolve_due, paused, ticket.priority)
        ticket.paused_at = None
    elif old_status not in PAUSED and new_status in PAUSED:
        ticket.paused_at = now


def describe(ticket, now=None):
    now = utc(now or datetime.now(timezone.utc))
    kind = "first_response" if ticket.accepted_at is None else "resolve"
    due = ticket.first_response_due if kind == "first_response" else ticket.resolve_due
    if ticket.status in DONE:
        return {"state": "done", "kind": kind, "due_at": due, "remaining_seconds": 0,
                "label": "已解决" if ticket.status == "solved" else "已关闭"}
    if ticket.status in PAUSED and kind == "resolve":
        return {"state": "paused", "kind": kind, "due_at": due, "remaining_seconds": None, "label": "暂停计时"}
    remaining = elapsed(now, due, ticket.priority) if due else 0
    limit = LIMITS[ticket.priority][0 if kind == "first_response" else 1]
    overdue = bool(due and now >= utc(due))
    state = "overdue" if overdue else "warning" if remaining <= max(900, limit * .2) else "ok"
    seconds = abs(remaining)
    amount = max(1, math.ceil(seconds / (3600 if seconds >= 3600 else 60)))
    unit = "小时" if seconds >= 3600 else "分钟"
    label = ("超时 " if overdue else "剩 ") + str(amount) + " " + unit
    return {"state": state, "kind": kind, "due_at": due, "remaining_seconds": int(remaining), "label": label}
