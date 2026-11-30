"""在进程内串起真实后端接口和发送程序转发线程，不访问网络。"""
import io
import json
import sys
import threading
import time
from email.message import Message
from pathlib import Path
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import db
from app.config import settings
from app.ep import client as ep
from app.models import SendAgent
from app.main import app

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'windows-agent'))
from wecom_agent.config import EpConfig, ServerConfig  # noqa: E402
from wecom_agent.ep import Relay  # noqa: E402
from wecom_agent.server import Server  # noqa: E402


def test_in_process_backend_relay_fake_ep(monkeypatch, tmp_path):
    engine = create_engine('sqlite+pysqlite:///' + str(tmp_path / 'local.db'), connect_args={'check_same_thread': False})
    db.Base.metadata.create_all(engine)
    monkeypatch.setattr(db, 'SessionLocal', sessionmaker(bind=engine, expire_on_commit=False))
    monkeypatch.setattr(settings, 'ep_transport', 'agent')
    monkeypatch.setattr(settings, 'ep_claim_seconds', 2)
    monkeypatch.setattr(settings, 'ep_timeout_seconds', 3)
    monkeypatch.setattr(settings, 'send_agent_token', 'local-token')
    calls = []

    class FakeResponse(io.BytesIO):
        status = 201
        def __init__(self):
            super().__init__(b'{"result":"ok"}')
            self.headers = Message()
            self.headers['Content-Type'] = 'application/json'

    with TestClient(app) as http:
        def fake_urlopen(req, timeout):
            url = urlsplit(req.full_url)
            if url.netloc == 'fake-ep.invalid':
                calls.append((url.path, req.get_header('Appkey'), req.get_header('Email'), json.loads(req.data)))
                return FakeResponse()
            assert url.netloc == 'fake-workbench.invalid'
            r = http.request(req.get_method(), url.path + (('?' + url.query) if url.query else ''),
                             headers=dict(req.header_items()), content=req.data)
            if r.status_code >= 400:
                raise AssertionError(f'本地后端返回 {r.status_code}')
            response = io.BytesIO(r.content)
            response.status = r.status_code
            response.headers = Message()
            response.headers['Content-Type'] = r.headers.get('content-type', '')
            return response

        monkeypatch.setattr('urllib.request.urlopen', fake_urlopen)
        monkeypatch.setattr('wecom_agent.ep.urlopen', fake_urlopen)
        srv = Server(ServerConfig(url='http://fake-workbench.invalid', token='local-token', agent_id='local-agent'))
        original_claim = srv.ep_claim
        srv.ep_claim = lambda wait: original_claim(.3)
        relay = Relay(srv, EpConfig(enabled=True, app_key='local-fake-key', base_url='http://fake-ep.invalid'))
        thread = threading.Thread(target=relay.run, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                with db.SessionLocal() as session:
                    agent = session.get(SendAgent, 'local-agent')
                    if agent and agent.ep_seen_at:
                        break
                time.sleep(.02)
            else:
                raise AssertionError('转发线程没有签到')
            response = ep.request('POST', '/api/fake', email='staff@example.com', json={'hello': '中文'}, purpose='本机测试')
            assert response.status == 201 and response.json() == {'result': 'ok'}
            assert calls == [('/api/fake', 'local-fake-key', 'staff@example.com', {'hello': '中文'})]
        finally:
            relay.stop.set()
            thread.join(timeout=3)
            assert not thread.is_alive()
    engine.dispose()
