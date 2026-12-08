"""给群推送用的内部只读接口：免登录、只认直连，内容和管理员接口一致。"""
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.ops_support import refresh


def _prepare(tmp_path, monkeypatch):
    directory = tmp_path / 'ops'
    monkeypatch.setattr(settings, 'ops_data_dir', str(directory))
    monkeypatch.setattr(refresh, 'LOCAL', directory)
    monkeypatch.setattr(settings, 'ops_support_db_config_file', '/fixture/config')
    directory.mkdir(mode=0o700)
    snapshot = {'metadata': {'answersPath': '/data/answer-versions/' + 'a' * 20 + '/{date}.json', 'syncedAt': 'saved'},
                'entries': [{'id': 'real-1'}]}
    refresh.atomic_json(directory / 'real-snapshot.json', snapshot)
    refresh.atomic_json(directory / 'scheduler.json', {'lastCheckedAt': 'checked', 'nextRun': 'next'})
    return directory, snapshot


def test_internal_feed_needs_no_login_and_matches_admin_api(client, tmp_path, monkeypatch):
    directory, snapshot = _prepare(tmp_path, monkeypatch)
    anon = TestClient(app)
    # 管理员接口未登录仍是 401，内部接口免登录
    assert anon.get('/api/ops/support/sync').status_code == 401
    feed = anon.get('/internal/ops/support/sync')
    assert feed.status_code == 200 and feed.json() == client.get('/api/ops/support/sync').json()
    assert feed.json()['lastCheckAt'] == 'checked'
    shot = anon.get('/internal/ops/support/snapshot')
    assert shot.status_code == 200 and shot.content == (directory / 'real-snapshot.json').read_bytes()
    assert shot.json() == snapshot


def test_internal_feed_refuses_proxied_requests(tmp_path, monkeypatch):
    _prepare(tmp_path, monkeypatch)
    anon = TestClient(app)
    for header in ({'X-Forwarded-For': '1.2.3.4'}, {'Forwarded': 'for=1.2.3.4'}, {'X-Real-IP': '1.2.3.4'}):
        for path in ('/internal/ops/support/sync', '/internal/ops/support/snapshot'):
            assert anon.get(path, headers=header).status_code == 404


def test_internal_feed_unconfigured_and_missing_snapshot(tmp_path, monkeypatch):
    directory, _ = _prepare(tmp_path, monkeypatch)
    anon = TestClient(app)
    (directory / 'real-snapshot.json').unlink()
    assert anon.get('/internal/ops/support/snapshot').status_code == 503
    monkeypatch.setattr(settings, 'ops_support_db_config_file', '')
    assert anon.get('/internal/ops/support/sync').json()['available'] is False
    assert anon.get('/internal/ops/support/snapshot').status_code == 503


def test_gc_debug_is_internal_only(client):
    import gc
    from app import gc_watch
    anon = TestClient(app)
    r = anon.get('/internal/debug/gc')
    assert r.status_code == 200
    body = r.json()
    assert tuple(body['thresholds']) == gc_watch.THRESHOLDS == gc.get_threshold()  # 启动时已调高门槛
    assert body['frozen'] > 0 and body['oldest'] >= 0 and len(body['stats']) == 3
    assert all(isinstance(name, str) and n > 0 for name, n in body['top_types'])
    assert anon.get('/internal/debug/gc', headers={'X-Forwarded-For': '1.2.3.4'}).status_code == 404
