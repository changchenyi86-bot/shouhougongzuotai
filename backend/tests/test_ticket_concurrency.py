"""用文件 SQLite 的独立连接验证并发编号和巡检幂等，不访问外部服务。"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from fastapi import Header

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app import auth, db
from app.main import app
from app.models import Role, Staff, Ticket, TicketEvent
from app.tickets.sweep import sweep


def test_concurrent_create_and_sweep(tmp_path, monkeypatch):
    engine = create_engine('sqlite+pysqlite:///' + str(tmp_path / 'tickets.sqlite'),
                           connect_args={'check_same_thread': False, 'timeout': 15})
    db.Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(db, 'SessionLocal', sessions)
    with sessions() as session:
        staff = Staff(name='并发测试', username='parallel', password_hash='unused', role=Role.ADMIN)
        session.add(staff)
        session.commit()
    def override_session():
        with sessions() as session:
            yield session
    app.dependency_overrides[db.get_session] = override_session
    app.dependency_overrides[auth.current_staff] = lambda: staff
    try:
        def create_one(index):
            response = TestClient(app).post('/api/tickets', json={'title': f'并发问题{index}'})
            assert response.status_code == 200, response.text
            return response.json()['number']
        with ThreadPoolExecutor(max_workers=6) as executor:
            numbers = list(executor.map(create_one, range(12)))
        assert len(set(numbers)) == 12
        now = datetime.now(timezone.utc)
        with sessions() as session:
            ticket = session.scalar(select(Ticket).where(Ticket.number == numbers[0]))
            ticket.first_response_due = now - timedelta(minutes=1)
            ticket.status = 'new'
            tid = ticket.id
            session.commit()
        with ThreadPoolExecutor(max_workers=4) as executor:
            list(executor.map(lambda _: sweep(now), range(4)))
        with sessions() as session:
            events = session.scalars(select(TicketEvent).where(TicketEvent.ticket_id == tid,
                                                               TicketEvent.kind == 'sla_overdue')).all()
            assert len(events) == 1
            assert session.get(Ticket, tid).first_breached
            a = Staff(name='接单人甲', username='parallel_a', password_hash='unused', role=Role.SUPPORT)
            b = Staff(name='接单人乙', username='parallel_b', password_hash='unused', role=Role.SUPPORT)
            session.add_all([a, b])
            session.commit()
        def current_for_test(x_test_member: str = Header()):
            return a if x_test_member == 'a' else b
        app.dependency_overrides[auth.current_staff] = current_for_test
        def accept_one(member):
            return TestClient(app).post(f'/api/tickets/{tid}/accept', headers={'x-test-member': member}).status_code
        with ThreadPoolExecutor(max_workers=2) as executor:
            codes = list(executor.map(accept_one, ['a', 'b']))
        assert codes.count(200) == 1 and next(code for code in codes if code != 200) in (403, 409)
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
