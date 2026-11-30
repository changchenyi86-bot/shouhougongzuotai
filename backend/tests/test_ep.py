import base64
import concurrent.futures
import io
import logging
import threading
import time
from datetime import timedelta
from email.message import Message
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app import attachments, db
from app.config import settings
from app.ep import client as ep, queue
from app.ep.codec import encode_request, MAX_RESPONSE
from app.models import EpJob, SendAgent


@pytest.fixture
def ep_env(client, monkeypatch, tmp_path):
    # 调用方 request() 在后台线程里轮询，测试线程同时扮演发送程序：默认的内存库所有线程共用一条连接，
    # 两边的事务会互相干扰（偶发「EP 请求记录不存在」）。换成文件库，每个线程用自己的连接，和线上 PostgreSQL 一致。
    engine = create_engine('sqlite+pysqlite:///' + str(tmp_path / 'ep.db'),
                           connect_args={'check_same_thread': False, 'timeout': 30})
    db.Base.metadata.create_all(engine)
    monkeypatch.setattr(db, 'engine', engine)
    monkeypatch.setattr(db, 'SessionLocal', sessionmaker(bind=engine, expire_on_commit=False))
    r = client.post('/api/auth/setup', json={'name': '李四', 'username': 'lisi', 'password': 'password123'})
    assert r.status_code == 201, r.text
    monkeypatch.setattr(settings, 'send_agent_token', 'agent-token')
    monkeypatch.setattr(settings, 'ep_transport', 'agent')
    monkeypatch.setattr(settings, 'ep_claim_seconds', 0.25)
    monkeypatch.setattr(settings, 'ep_timeout_seconds', 1)
    monkeypatch.setattr(settings, 'attachment_dir', str(tmp_path))
    return {'Authorization': 'Bearer agent-token'}


def online(name='a'):
    with db.SessionLocal() as s:
        queue.seen(s, name)


def job_wait():
    for _ in range(100):
        with db.SessionLocal() as s:
            job = s.scalar(select(EpJob).where(EpJob.status == 'queued'))
            if job:
                return str(job.id)
        time.sleep(.01)
    raise AssertionError('任务没有入队')


def test_agent_roundtrip_file_and_http_error(client, ep_env):
    online()
    with db.SessionLocal() as s:
        a = attachments.save(s, b'file bytes', '中文.png', 'upload')
        aid = str(a.id)
        s.commit()
    files = [{'field': 'file', 'filename': '中文.png', 'content_type': 'image/png', 'attachment_id': aid}]
    for code in (200, 403):
        with concurrent.futures.ThreadPoolExecutor() as pool:
            future = pool.submit(ep.request, 'POST', '/api/test', email='a@example.com', form={'x': 'y'}, files=files)
            job_id = job_wait()
            claim = client.post('/api/agent/ep/claim', headers=ep_env, json={'agent_id': 'a', 'wait': 0}).json()['job']
            assert claim['id'] == job_id and claim['files'][0]['index'] == 0
            assert 'attachment_id' not in claim['files'][0]
            assert client.get(f'/api/agent/ep/jobs/{job_id}/files/0', headers=ep_env, params={'agent_id': 'b'}).status_code == 403
            assert client.get(f'/api/agent/ep/jobs/{job_id}/files/0', headers=ep_env, params={'agent_id': 'a'}).content == b'file bytes'
            payload = {'agent_id': 'b', 'status': code, 'content_type': 'application/json', 'body': '{"ok":true}', 'elapsed_ms': 12}
            assert client.post(f'/api/agent/ep/jobs/{job_id}/result', headers=ep_env, json=payload).status_code == 403
            payload['agent_id'] = 'a'
            assert client.post(f'/api/agent/ep/jobs/{job_id}/result', headers=ep_env, json=payload).status_code == 200
            assert client.post(f'/api/agent/ep/jobs/{job_id}/result', headers=ep_env, json=payload).status_code == 403
            if code == 200:
                response = future.result(timeout=3)
                assert response.json() == {'ok': True} and response.elapsed_ms == 12
            else:
                with pytest.raises(ep.EpHttpError) as exc:
                    future.result(timeout=3)
                assert exc.value.status == 403 and 'ok' in exc.value.body


def test_unavailable_and_claim_timeout(client, ep_env):
    before = time.monotonic()
    with pytest.raises(ep.EpUnavailable, match='发送电脑不在线'):
        ep.request('GET', '/api/a')
    assert time.monotonic() - before < .2
    online()
    with pytest.raises(ep.EpUnavailable, match='没有发送电脑来领'):
        ep.request('GET', '/api/a')
    with db.SessionLocal() as s:
        job = s.scalar(select(EpJob))
        assert job.status == 'failed' and job.error == '没有发送电脑来领'


def test_concurrent_claim_only_once(client, ep_env, monkeypatch, tmp_path):
    engine = create_engine('sqlite+pysqlite:///' + str(tmp_path / 'race.db'), connect_args={'check_same_thread': False})
    db.Base.metadata.create_all(engine)
    monkeypatch.setattr(db, 'SessionLocal', sessionmaker(bind=engine, expire_on_commit=False))
    with db.SessionLocal() as s:
        s.add(EpJob(method='GET', path='/api/a', status='queued'))
        s.commit()
    barrier = threading.Barrier(2)
    def get(name):
        with db.SessionLocal() as s:
            barrier.wait()
            job = queue.claim(s, name)
            return str(job.id) if job else None
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        values = list(pool.map(get, ['a', 'b']))
    assert sum(v is not None for v in values) == 1


class FakeResponse(io.BytesIO):
    def __init__(self, content=b'{"hello":1}', status=200, content_type='application/json'):
        super().__init__(content)
        self.status = status
        self.headers = Message()
        self.headers['Content-Type'] = content_type


def test_direct_off_and_secret(client, ep_env, monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger='app.ep.client')
    monkeypatch.setattr(settings, 'ep_transport', 'off')
    with pytest.raises(ep.EpOff, match='EP 对接没开'):
        ep.request('GET', '/api/a')
    monkeypatch.setattr(settings, 'ep_transport', 'direct')
    monkeypatch.setattr(settings, 'ep_app_key', 'SAMPLE_SECRET_X')
    captured = []
    def fake(req, timeout, proxy):
        captured.append(req)
        return FakeResponse()
    monkeypatch.setattr(ep, 'urlopen', fake)
    assert ep.request('POST', '/api/a', email='user@example.com', json={'a': 1}, purpose='check').json() == {'hello': 1}
    assert captured[0].get_header('Appkey') == 'SAMPLE_SECRET_X'
    assert captured[0].get_header('Email') == 'user@example.com'
    with db.SessionLocal() as s:
        job = s.scalar(select(EpJob))
        assert job.agent_id == 'direct' and job.status == 'done'
    monkeypatch.setattr(settings, 'ep_ping_path', '/api/a')
    response = client.post('/api/ep/ping')
    assert response.json()['ok'] is True
    assert 'SAMPLE_SECRET_X' not in response.text + client.get('/api/ep/status').text + caplog.text
    monkeypatch.setattr(ep, 'urlopen', lambda *a, **kw: (_ for _ in ()).throw(RuntimeError('SAMPLE_SECRET_X')))
    with pytest.raises(ep.EpUnavailable) as exc:
        ep.request('GET', '/api/a')
    assert 'SAMPLE_SECRET_X' not in str(exc.value)


def test_status_ping_and_cleanup(client, ep_env, monkeypatch):
    assert not client.get('/api/ep/status').json()['ready']
    assert client.post('/api/ep/ping').status_code == 422
    online()
    assert client.get('/api/ep/status').json()['ready']
    monkeypatch.setattr(settings, 'ep_ping_path', '/api/ping')
    monkeypatch.setattr(ep, 'request', lambda *a, **kw: (_ for _ in ()).throw(ep.EpUnavailable('不在线')))
    assert client.post('/api/ep/ping').json()['error'] == '不在线'
    with db.SessionLocal() as s:
        s.add_all([EpJob(method='GET', path='/api/a', status='running', claimed_at=ep.now() - timedelta(seconds=100)),
                   EpJob(method='GET', path='/api/b', status='done', created_at=ep.now() - timedelta(days=4))])
        s.commit()
    queue.sweep()
    with db.SessionLocal() as s:
        jobs = s.scalars(select(EpJob)).all()
        assert len(jobs) == 1 and jobs[0].error == '发送电脑没交回结果'
    assert client.get('/api/ep/status').json()['last_error']['error'] == '发送电脑没交回结果'


def test_encoding_validation_and_large_result(client, ep_env):
    for method, path in [('PATCH', '/api/a'), ('GET', 'https://example.com/api/a'), ('GET', '/api/../bad'), ('GET', '/api/a?bad=1')]:
        with pytest.raises(ValueError):
            encode_request(method, path)
    url, data, ct = encode_request('POST', '/api/a', params={'a': '中'}, form={'k': '中文'})
    assert 'a=%E4%B8%AD' in url and data == b'k=%E4%B8%AD%E6%96%87' and ct.startswith('application/x-www')
    _, data, ct = encode_request('POST', '/api/a', form={'x': '1'}, files=[{'field': 'file', 'filename': '中文.png', 'content': b'img', 'content_type': 'image/png'}])
    assert 'boundary=' in ct and '中文.png'.encode() in data and b'img' in data
    online()
    with db.SessionLocal() as s:
        job = EpJob(method='GET', path='/api/a', status='running', agent_id='a', claimed_at=ep.now())
        s.add(job); s.commit(); jid = str(job.id)
    payload = {'agent_id': 'a', 'status': 200, 'content_type': 'application/octet-stream', 'body': base64.b64encode(b'x' * (MAX_RESPONSE + 20)).decode(), 'body_base64': True}
    assert client.post(f'/api/agent/ep/jobs/{jid}/result', headers=ep_env, json=payload).status_code == 200
    with db.SessionLocal() as s:
        job = s.get(EpJob, __import__('uuid').UUID(jid))
        assert len(base64.b64decode(job.response_body)) == MAX_RESPONSE and '截断' in job.error


def test_ping_permissions_and_http_failure(client, ep_env, monkeypatch):
    monkeypatch.setattr(settings, 'ep_ping_path', '/api/test')
    monkeypatch.setattr(ep, 'request', lambda *a, **kw: (_ for _ in ()).throw(ep.EpHttpError(503, 'unavailable')))
    data = client.post('/api/ep/ping').json()
    assert data['ok'] is False and data['status'] == 503
    assert client.post('/api/agent/ep/claim', json={'agent_id': 'a', 'wait': 0}).status_code == 401
    assert client.post('/api/agent/ep/claim', headers=ep_env, json={'agent_id': 'a', 'wait': 26}).status_code == 422


def test_claimed_job_timeout(client, ep_env, monkeypatch):
    online()
    # 时钟前移，避免为测试等待额外的十秒。
    monkeypatch.setattr(settings, 'ep_timeout_seconds', -9.8)
    with concurrent.futures.ThreadPoolExecutor() as pool:
        future = pool.submit(ep.request, 'GET', '/api/a')
        job_id = job_wait()
        assert client.post('/api/agent/ep/claim', headers=ep_env, json={'agent_id': 'a', 'wait': 0}).json()['job']['id'] == job_id
        with pytest.raises(ep.EpTimeout):
            future.result(timeout=3)
    with db.SessionLocal() as s:
        assert s.scalar(select(EpJob)).status == 'failed'


def test_parallel_claim_endpoints(client, ep_env, monkeypatch, tmp_path):
    engine = create_engine('sqlite+pysqlite:///' + str(tmp_path / 'api-race.db'), connect_args={'check_same_thread': False})
    db.Base.metadata.create_all(engine)
    monkeypatch.setattr(db, 'SessionLocal', sessionmaker(bind=engine, expire_on_commit=False))
    with db.SessionLocal() as s:
        s.add(EpJob(method='GET', path='/api/a', status='queued'))
        s.commit()
    barrier = threading.Barrier(2)
    def claim(name):
        barrier.wait()
        return client.post('/api/agent/ep/claim', headers=ep_env, json={'agent_id': name, 'wait': 0}).json()['job']
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        got = list(pool.map(claim, ['a', 'b']))
    assert sum(job is not None for job in got) == 1


def test_ping_email_and_admin_access(client, ep_env, monkeypatch):
    from app.models import Staff
    with db.SessionLocal() as s:
        staff = s.scalar(select(Staff))
        staff.email = 'admin@example.com'
        s.commit()
    monkeypatch.setattr(settings, 'ep_ping_path', '/api/ping')
    calls = []
    def fake(*args, **kwargs):
        calls.append((args, kwargs))
        return ep.EpResponse(200, 'text/plain', b'hello', 5)
    monkeypatch.setattr(ep, 'request', fake)
    assert client.post('/api/ep/ping').json()['preview'] == 'hello'
    assert calls[0][1]['email'] == 'admin@example.com'
    client.cookies.clear()
    assert client.get('/api/ep/status').status_code == 401
    assert client.post('/api/ep/ping').status_code == 401


def test_direct_redirect_is_http_error(client, ep_env, monkeypatch):
    import urllib.error
    monkeypatch.setattr(settings, 'ep_transport', 'direct')
    monkeypatch.setattr(settings, 'ep_app_key', 'key')
    def redirect(req, timeout, proxy):
        raise urllib.error.HTTPError(req.full_url, 302, 'redirect', {'Content-Type': 'text/plain'}, io.BytesIO(b'redirect'))
    monkeypatch.setattr(ep, 'urlopen', redirect)
    with pytest.raises(ep.EpHttpError) as exc:
        ep.request('GET', '/api/a')
    assert exc.value.status == 302
    assert ep.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://other.invalid') is None


def test_uuid_attachment_ids_and_relay_list(client, ep_env):
    # 调用方直接传 Attachment.id（UUID 对象）也要能排进队列
    with db.SessionLocal() as s:
        a = attachments.save(s, b'x', 'a.txt', 'upload')
        s.add(SendAgent(agent_id='plain-sender'))  # 只发企业微信、从没来领过 EP 任务
        s.commit()
        aid = a.id
    online('relay')
    files = [{'field': 'file', 'filename': 'a.txt', 'content_type': 'text/plain', 'attachment_id': aid}]
    with concurrent.futures.ThreadPoolExecutor() as pool:
        future = pool.submit(ep.request, 'POST', '/api/upload', files=files)
        job_id = job_wait()
        client.post('/api/agent/ep/claim', headers=ep_env, json={'agent_id': 'relay', 'wait': 0})
        assert client.get(f'/api/agent/ep/jobs/{job_id}/files/0', headers=ep_env, params={'agent_id': 'relay'}).content == b'x'
        client.post(f'/api/agent/ep/jobs/{job_id}/result', headers=ep_env,
                    json={'agent_id': 'relay', 'status': 200, 'content_type': 'text/plain', 'body': 'ok'})
        assert future.result(timeout=3).text() == 'ok'
    relays = client.get('/api/ep/status').json()['relays']
    assert [r['agent_id'] for r in relays] == ['relay'] and relays[0]['online']


def test_failure_reasons_and_bad_ping_path(client, ep_env, monkeypatch):
    import urllib.error
    monkeypatch.setattr(settings, 'ep_transport', 'direct')
    monkeypatch.setattr(settings, 'ep_app_key', 'SAMPLE_SECRET_X')
    monkeypatch.setattr(ep, 'urlopen', lambda *a, **kw: (_ for _ in ()).throw(TimeoutError('timed out')))
    with pytest.raises(ep.EpTimeout, match='请求 EP 超时'):
        ep.request('GET', '/api/a')
    monkeypatch.setattr(ep, 'urlopen', lambda *a, **kw: (_ for _ in ()).throw(urllib.error.URLError(ConnectionRefusedError())))
    with pytest.raises(ep.EpUnavailable, match='连不上 EP'):
        ep.request('GET', '/api/a')
    with db.SessionLocal() as s:
        # 两条可能在同一微秒建出来，按时间排不稳定：只比内容
        assert sorted(j.error for j in s.scalars(select(EpJob))) == sorted(['请求 EP 超时', '连不上 EP'])
    # 发送电脑交回的超时也按超时报
    monkeypatch.setattr(settings, 'ep_transport', 'agent')
    online()
    with concurrent.futures.ThreadPoolExecutor() as pool:
        future = pool.submit(ep.request, 'GET', '/api/slow')
        job_id = job_wait()
        client.post('/api/agent/ep/claim', headers=ep_env, json={'agent_id': 'a', 'wait': 0})
        client.post(f'/api/agent/ep/jobs/{job_id}/result', headers=ep_env, json={'agent_id': 'a', 'error': '请求 EP 超时'})
        with pytest.raises(ep.EpTimeout):
            future.result(timeout=3)
    # 测试路径配错不该 500
    monkeypatch.setattr(settings, 'ep_ping_path', 'https://example.com/api/a')
    response = client.post('/api/ep/ping')
    assert response.status_code == 200 and response.json()['ok'] is False
