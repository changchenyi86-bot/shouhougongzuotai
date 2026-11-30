from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from app.tickets.worktime import add_work_seconds, work_seconds_between

TZ = ZoneInfo("Asia/Shanghai")


def dt(day, hour, minute=0):
    return datetime(2026, 11, day, hour, minute, tzinfo=TZ)


def test_weekend_and_after_hours():
    assert add_work_seconds(dt(27, 17), 7200) == dt(30, 9, 30)
    monday = dt(30, 18, 40)
    assert add_work_seconds(monday, 9.5 * 3600) == datetime(2026, 12, 1, 18, 30, tzinfo=TZ)
    assert work_seconds_between(dt(27, 17), dt(30, 9, 30)) == 7200


def test_holiday_and_makeup_workday():
    assert add_work_seconds(dt(27, 17), 7200, holidays="2026-11-30") == datetime(2026, 12, 1, 9, 30, tzinfo=TZ)
    assert add_work_seconds(dt(27, 17), 7200, workdays="2026-11-28") == dt(28, 9, 30)
    assert work_seconds_between(dt(27, 18), dt(28, 10), workdays="2026-11-28") == 5400
    assert work_seconds_between(dt(30, 10), dt(30, 9)) == -3600
    assert add_work_seconds(dt(30, 18, 30), 0) == dt(30, 18, 30)


def test_p0_and_paused_resolution():
    from types import SimpleNamespace
    from app.tickets.sla import change_pause, describe, recalculate

    start = dt(27, 17)
    ticket = SimpleNamespace(created_at=start, priority="P0", paused_seconds=0, accepted_at=start,
                             paused_at=None, status="doing")
    recalculate(ticket)
    assert ticket.first_response_due == dt(27, 17, 30)
    assert ticket.resolve_due == dt(27, 21)
    change_pause(ticket, "doing", "wait_customer", dt(27, 18))
    ticket.status = "wait_customer"
    assert describe(ticket, dt(28, 10))["state"] == "paused"
    change_pause(ticket, "wait_customer", "doing", dt(28, 10))
    ticket.status = "doing"
    assert ticket.paused_seconds == 16 * 3600
    assert ticket.resolve_due == dt(28, 13)


def test_work_pause_extends_only_by_work_hours():
    from types import SimpleNamespace
    from app.tickets.sla import change_pause, recalculate

    ticket = SimpleNamespace(created_at=dt(27, 17), priority="P1", paused_seconds=0, paused_at=None)
    recalculate(ticket)
    original_due = ticket.resolve_due
    change_pause(ticket, "doing", "wait_rd", dt(27, 18))
    change_pause(ticket, "wait_rd", "doing", dt(30, 10))
    assert ticket.paused_seconds == 5400
    assert work_seconds_between(original_due, ticket.resolve_due) == 5400


def test_priority_recalculates_each_pause_interval(client):
    from app import db
    from app.models import Staff, Ticket
    from app.tickets import sla
    from app.tickets.service import transition
    from sqlalchemy import select

    with db.SessionLocal() as session:
        actor = session.scalar(select(Staff).where(Staff.username == 'lisi'))
        ticket = Ticket(number='GD-261127-120', title='暂停时限', kind='follow_up', source='manual',
                        created_by=actor.name, status='doing', priority='P1', created_at=dt(27, 17),
                        status_changed_at=dt(27, 17), accepted_at=dt(27, 17), paused_seconds=0)
        session.add(ticket)
        session.flush()
        sla.recalculate(ticket)
        transition(session, ticket, 'wait_customer', actor, note='截图', at=dt(27, 18))
        transition(session, ticket, 'doing', actor, at=dt(30, 10))
        session.flush()
        assert ticket.paused_seconds == 5400
        ticket.priority = 'P0'
        sla.recalculate_priority(session, ticket)
        assert ticket.paused_seconds == 64 * 3600
        assert ticket.resolve_due == dt(30, 13)
        ticket.priority = 'P2'
        sla.recalculate_priority(session, ticket)
        assert ticket.paused_seconds == 5400
        transition(session, ticket, 'wait_rd', actor, at=dt(30, 11))
        session.flush()
        ticket.priority = 'P0'
        sla.recalculate_priority(session, ticket)
        assert ticket.paused_at == dt(30, 11)
        transition(session, ticket, 'doing', actor, at=dt(30, 12))
        assert ticket.paused_seconds == 65 * 3600


def test_late_pause_does_not_erase_overdue_deadline(client):
    from app import db
    from app.models import Staff, Ticket
    from app.tickets import sla
    from app.tickets.service import transition
    from sqlalchemy import select

    with db.SessionLocal() as session:
        actor = session.scalar(select(Staff).where(Staff.username == 'lisi'))
        ticket = Ticket(number='GD-261127-121', title='逾期暂停', kind='follow_up', source='manual',
                        created_by=actor.name, status='doing', priority='P0', created_at=dt(27, 9),
                        status_changed_at=dt(27, 9), accepted_at=dt(27, 9), paused_seconds=0)
        session.add(ticket)
        session.flush()
        sla.recalculate(ticket)
        transition(session, ticket, 'wait_rd', actor, at=dt(27, 14))
        transition(session, ticket, 'doing', actor, at=dt(27, 15))
        session.flush()
        assert ticket.resolve_breached and ticket.paused_seconds == 3600
        assert ticket.resolve_due == dt(27, 13)
        sla.recalculate_priority(session, ticket)
        assert ticket.resolve_due == dt(27, 13)
