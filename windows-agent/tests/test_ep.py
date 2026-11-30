import base64
import io
import logging
import urllib.error
from email.message import Message

import pytest

from wecom_agent.config import EpConfig, Config, load, save
from wecom_agent.ep import Relay
from wecom_agent.ep_codec import MAX_RESPONSE
from wecom_agent.server import Server, ServerConfig


class ServerFake:
    def __init__(self, job=None):
        self.job = job
        self.results = []
        self.downloaded = []

    def ep_claim(self, wait):
        assert wait == 20
        job, self.job = self.job, None
        return job

    def ep_file(self, job_id, index):
        self.downloaded.append((job_id, index))
        return b'FILE'

    def ep_result(self, job_id, result):
        self.results.append((job_id, result))


class Response(io.BytesIO):
    def __init__(self, data=b'ok', status=200, content_type='text/plain'):
        super().__init__(data)
        self.status = status
        self.headers = Message()
        self.headers['Content-Type'] = content_type


def job(**kwargs):
    return {'id': 'job-1', 'method': 'POST', 'path': '/api/upload', 'email': 'user@example.com', **kwargs}


@pytest.mark.parametrize('values', [{'method': 'PATCH'}, {'path': '/other'}, {'path': '/api/../bad'}, {'path': 'https://example.com'}])
def test_rejected_before_network(values, monkeypatch):
    server = ServerFake()
    relay = Relay(server, EpConfig(enabled=True, app_key='test-secret'))
    monkeypatch.setattr('wecom_agent.ep.urlopen', lambda *a, **k: pytest.fail('不应联网'))
    assert relay.execute(job(**values))['error'] == '本机拒绝'
    assert not server.downloaded


@pytest.mark.parametrize('payload,ctype,expected', [
    ({'json': {'name': '中文'}}, 'application/json', '中文'.encode()),
    ({'form': {'name': '中文'}}, 'application/x-www-form-urlencoded', b'name=%E4%B8%AD%E6%96%87'),
    ({'form': {'x': '1'}, 'files': [{'field': 'file', 'filename': '中文.png', 'content_type': 'image/png', 'index': 0}]}, 'multipart/form-data; boundary=', '中文.png'.encode()),
])
def test_request_bodies_and_headers(payload, ctype, expected, monkeypatch):
    server = ServerFake()
    relay = Relay(server, EpConfig(enabled=True, app_key='test-secret'))
    requests = []
    def fake(req, timeout):
        requests.append(req)
        assert timeout == 30
        return Response()
    monkeypatch.setattr('wecom_agent.ep.urlopen', fake)
    result = relay.execute(job(**payload))
    req = requests[0]
    assert req.get_header('Appkey') == 'test-secret' and req.get_header('Email') == 'user@example.com'
    assert ctype in req.get_header('Content-type') and expected in req.data and result['status'] == 200
    if payload.get('files'):
        boundary = req.get_header('Content-type').split('boundary=')[1].encode()
        assert b'--' + boundary + b'--' in req.data and b'FILE' in req.data
        assert server.downloaded == [('job-1', 0)]


def test_large_response_and_http_error(monkeypatch):
    relay = Relay(ServerFake(), EpConfig(app_key='test-secret'))
    monkeypatch.setattr('wecom_agent.ep.urlopen', lambda *a, **kw: Response(b'x' * (MAX_RESPONSE + 1), content_type='application/octet-stream'))
    result = relay.execute(job())
    assert result['body_base64'] and len(base64.b64decode(result['body'])) == MAX_RESPONSE and '截断' in result['error']
    def fail(req, timeout):
        raise urllib.error.HTTPError(req.full_url, 403, 'no', {'Content-Type': 'text/plain'}, io.BytesIO(b'denied'))
    monkeypatch.setattr('wecom_agent.ep.urlopen', fail)
    result = relay.execute(job())
    assert result['status'] == 403 and result['body'] == 'denied' and result['error'] is None


def test_flow_and_no_secret_in_logs(monkeypatch, caplog):
    server = ServerFake(job(json={'a': 1}))
    relay = Relay(server, EpConfig(enabled=True, app_key='test-secret'))
    monkeypatch.setattr('wecom_agent.ep.urlopen', lambda *a, **k: Response(b'{"ok":true}', content_type='application/json'))
    assert relay.step() == 0 and relay.pending
    relay.step()
    assert server.results[0][0] == 'job-1' and server.results[0][1]['status'] == 200
    monkeypatch.setattr('wecom_agent.ep.urlopen', lambda *a, **k: (_ for _ in ()).throw(RuntimeError('test-secret')))
    with caplog.at_level(logging.INFO):
        result = relay.execute(job(path='/api/test-secret'))
    assert 'test-secret' not in caplog.text + str(result)


def test_config_and_features(tmp_path):
    cfg = Config()
    cfg.ep.enabled, cfg.ep.app_key = True, 'test-secret'
    path = tmp_path / 'config.ini'
    save(cfg, path)
    loaded = load(path)
    assert loaded.ep.enabled and loaded.ep.app_key == 'test-secret'
    assert 'ep' in Server(ServerConfig(), ep_enabled=True).features
    assert 'ep' not in Server(ServerConfig()).features


def test_retry_report_and_supervision(monkeypatch, caplog):
    from wecom_agent.server import ServerError
    server = ServerFake(job())
    relay = Relay(server, EpConfig(app_key='test-secret'))
    monkeypatch.setattr('wecom_agent.ep.urlopen', lambda *a, **kw: Response())
    relay.step()
    real_report = server.ep_result
    server.ep_result = lambda *a: (_ for _ in ()).throw(ServerError('test-secret'))
    assert relay.step() == 10 and relay.pending
    server.ep_result = real_report
    relay.step()
    assert len(server.results) == 1
    def broken():
        relay.stop.set()
        raise RuntimeError('test-secret')
    relay.step = broken
    with caplog.at_level(logging.ERROR):
        relay.run()
    assert '重新启动' in caplog.text and 'test-secret' not in caplog.text


def test_redirect_is_returned_without_following(monkeypatch):
    from wecom_agent.ep import NoRedirect
    def redirect(req, timeout):
        raise urllib.error.HTTPError(req.full_url, 302, 'redirect', {'Content-Type': 'text/plain'}, io.BytesIO(b'redirect'))
    monkeypatch.setattr('wecom_agent.ep.urlopen', redirect)
    result = Relay(ServerFake(), EpConfig(app_key='test-secret')).execute(job())
    assert result['status'] == 302 and result['body'] == 'redirect'
    assert NoRedirect().redirect_request(None, None, 302, '', {}, 'https://other.invalid') is None


def test_failure_reasons(monkeypatch):
    from wecom_agent.server import ServerError, ServerRejected
    relay = Relay(ServerFake(), EpConfig(app_key='test-secret'))
    cases = [(TimeoutError('timed out'), '请求 EP 超时'),
             (urllib.error.URLError(TimeoutError()), '请求 EP 超时'),
             (urllib.error.URLError(ConnectionRefusedError()), '发送电脑连不上 EP'),
             (RuntimeError('test-secret'), '发送电脑请求 EP 失败')]
    for exc, reason in cases:
        monkeypatch.setattr('wecom_agent.ep.urlopen', lambda *a, _e=exc, **k: (_ for _ in ()).throw(_e))
        result = relay.execute(job(path='/api/a'))
        assert result['status'] is None and result['error'] == reason
    # 取附件失败（工作台拒绝或连不上）不去请求 EP
    for exc in (ServerRejected('404 附件不存在'), ServerError('连不上工作台')):
        def boom(*a, _e=exc):
            raise _e
        monkeypatch.setattr(relay.server, 'ep_file', boom)
        monkeypatch.setattr('wecom_agent.ep.urlopen', lambda *a, **k: pytest.fail('不该请求 EP'))
        result = relay.execute(job(files=[{'field': 'file', 'filename': 'a.png', 'content_type': 'image/png', 'index': 0}]))
        assert result['error'] == '发送电脑从工作台取附件失败'
