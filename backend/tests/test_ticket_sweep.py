from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app import db
from app.models import Ticket, TicketEvent
from app.tickets.sweep import sweep


def test_overdue_once_and_auto_close(client):
    now = datetime(2026, 11, 30, 12, tzinfo=timezone.utc)
    with db.SessionLocal() as session:
        overdue = Ticket(number="GD-261130-001", title="测试", kind="follow_up", priority="P0",
                         source="manual", created_by="张三", status="new", created_at=now - timedelta(hours=1),
                         status_changed_at=now - timedelta(hours=1), first_response_due=now - timedelta(minutes=30),
                         resolve_due=now + timedelta(hours=3))
        solved = Ticket(number="GD-261130-002", title="已解决", kind="follow_up", priority="P0",
                        source="manual", created_by="张三", status="solved", created_at=now - timedelta(days=4),
                        status_changed_at=now - timedelta(days=3), solved_at=now - timedelta(hours=72))
        session.add_all([overdue, solved])
        session.commit()
        first_id, solved_id = overdue.id, solved.id
    sweep(now)
    sweep(now)
    with db.SessionLocal() as session:
        assert session.get(Ticket, first_id).first_breached
        events = session.scalars(select(TicketEvent).where(TicketEvent.ticket_id == first_id,
                                                           TicketEvent.kind == "sla_overdue")).all()
        assert len(events) == 1
        assert session.get(Ticket, solved_id).status == "closed"
        assert session.get(Ticket, solved_id).close_reason == "auto"


def test_customer_replies_from_link_and_internal_does_not_trigger(client, monkeypatch):
    from app import colleagues
    from app.models import Channel, ColleagueAccount, Message, TicketLink
    now = datetime(2026, 11, 30, 12, tzinfo=timezone.utc)
    with db.SessionLocal() as session:
        ticket = Ticket(number='GD-261130-010', title='等待客户', kind='follow_up', priority='P0', source='manual',
                        created_by='张三', status='wait_customer', channel=Channel.WECOM, group_id='source',
                        created_at=now - timedelta(hours=2), accepted_at=now - timedelta(hours=2),
                        status_changed_at=now - timedelta(hours=1), paused_at=now - timedelta(hours=1),
                        first_response_due=now - timedelta(hours=1), resolve_due=now + timedelta(hours=2))
        session.add(ticket)
        session.flush()
        session.add(TicketLink(ticket_id=ticket.id, channel=Channel.WECOM, group_id='linked', linked_by='张三'))
        session.add(Message(channel=Channel.WECOM, external_id='internal', group_id='source', sender_id='staff',
                            content='我查一下', sent_at=now - timedelta(minutes=10)))
        session.add(ColleagueAccount(channel=Channel.WECOM, sender_id='wm' + 'b' * 24, name='同事'))
        session.add(Message(channel=Channel.WECOM, external_id='colleague', group_id='source', sender_id='wm' + 'b' * 24,
                            content='我再核实', sent_at=now - timedelta(minutes=9)))
        session.commit()
        tid = ticket.id
    monkeypatch.setattr(colleagues, '_cache', (0.0, frozenset(), frozenset()))
    sweep(now)
    with db.SessionLocal() as session:
        assert session.get(Ticket, tid).status == 'wait_customer'
        session.add(Message(channel=Channel.WECOM, external_id='customer', group_id='linked', sender_id='wm' + 'a' * 24,
                            content='这是客户回复的内容', sent_at=now - timedelta(minutes=5)))
        session.commit()
    sweep(now)
    sweep(now)
    with db.SessionLocal() as session:
        ticket = session.get(Ticket, tid)
        assert ticket.status == 'doing' and ticket.paused_seconds == 3300
        assert ticket.resolve_due.replace(tzinfo=timezone.utc) == now + timedelta(hours=2, minutes=55)
        events = session.scalars(select(TicketEvent).where(TicketEvent.ticket_id == tid,
                                                           TicketEvent.kind == 'customer_replied')).all()
        assert len(events) == 1 and '这是客户回复的内容' in events[0].text


def test_ep_stale_every_three_workdays(client):
    from zoneinfo import ZoneInfo
    tz = ZoneInfo('Asia/Shanghai')
    monday = datetime(2026, 11, 23, 9, tzinfo=tz).astimezone(timezone.utc)
    thursday = datetime(2026, 11, 26, 9, tzinfo=tz).astimezone(timezone.utc)
    with db.SessionLocal() as session:
        ticket = Ticket(number='GD-261123-011', title='等待研发', kind='rd_support', priority='P2', source='manual',
                        created_by='张三', status='wait_rd', created_at=monday, accepted_at=monday,
                        status_changed_at=monday, paused_at=monday, first_response_due=monday,
                        resolve_due=thursday)
        session.add(ticket)
        session.flush()
        session.add(TicketEvent(ticket_id=ticket.id, at=monday, actor='张三', kind='status', text='等研发'))
        session.commit()
        tid = ticket.id
    sweep(thursday)
    sweep(thursday + timedelta(minutes=1))
    with db.SessionLocal() as session:
        events = session.scalars(select(TicketEvent).where(TicketEvent.ticket_id == tid, TicketEvent.kind == 'ep_stale')).all()
        assert len(events) == 1 and '3 个工作日' in events[0].text


def test_warning_once_per_sla_kind(client):
    now = datetime.now(timezone.utc)
    with db.SessionLocal() as session:
        ticket = Ticket(number='GD-261130-012', title='即将超时', kind='follow_up', priority='P0', source='manual',
                        created_by='张三', status='new', created_at=now - timedelta(minutes=20),
                        status_changed_at=now - timedelta(minutes=20), first_response_due=now + timedelta(minutes=10),
                        resolve_due=now + timedelta(hours=3))
        session.add(ticket)
        session.commit()
        tid = ticket.id
    sweep(now)
    sweep(now + timedelta(minutes=1))
    with db.SessionLocal() as session:
        events = session.scalars(select(TicketEvent).where(TicketEvent.ticket_id == tid,
                                                           TicketEvent.kind == 'sla_warning')).all()
        assert len(events) == 1 and events[0].data['kind'] == 'first_response'
