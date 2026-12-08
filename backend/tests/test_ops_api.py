import asyncio
import datetime as dt
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import types

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.ops_support import assignments, refresh, scheduler, source


@pytest.fixture
def ops_dir(tmp_path, monkeypatch):
    directory = tmp_path / 'ops'
    monkeypatch.setattr(settings, 'ops_data_dir', str(directory))
    monkeypatch.setattr(refresh, 'LOCAL', directory)
    return directory


def test_admin_auth_all_endpoints(client, ops_dir):
    routes = [('get', '/api/ops/support/snapshot'), ('get', '/api/ops/support/answers/2026-11-30'),
              ('get', '/api/ops/support/sync'), ('post', '/api/ops/support/sync'),
              ('get', '/api/ops/support/assignments')]
    anon = TestClient(app)
    assert client.post('/api/staff', json={'name':'测试支持', 'username':'supportuser',
                         'password':'password123', 'role':'support'}).status_code == 201
    tech = TestClient(app)
    assert tech.post('/api/auth/login', json={'username':'supportuser','password':'password123'}).status_code == 200
    for method, url in routes:
        assert getattr(anon, method)(url).status_code == 401
        assert getattr(tech, method)(url).status_code == 403


def test_unconfigured_and_first_snapshot(client, ops_dir, monkeypatch):
    monkeypatch.setattr(settings, 'ops_support_db_config_file', '')
    monkeypatch.setattr(settings, 'ops_task_db_config_file', '')
    assert client.get('/api/ops/support/snapshot').json() == {'detail': '看板数据连接还没配置'}
    assert client.post('/api/ops/support/sync').status_code == 503
    assert client.get('/api/ops/support/assignments').status_code == 503
    status = client.get('/api/ops/support/sync').json()
    assert status['configured'] is False and status['lastSuccessAt'] is None
    assert not ops_dir.exists()  # 功能关闭时不创建数据目录
    monkeypatch.setattr(settings, 'ops_support_db_config_file', '/fixture/missing')
    assert client.get('/api/ops/support/snapshot').json() == {'detail': '看板数据还在首次准备中'}


def test_snapshot_answers_and_status(client, ops_dir, monkeypatch):
    monkeypatch.setattr(settings, 'ops_support_db_config_file', '/fixture/config')
    ops_dir.mkdir(mode=0o700)
    version = 'a' * 20
    snapshot = {'metadata': {'answersPath': f'/data/answer-versions/{version}/{{date}}.json', 'syncedAt':'saved'}, 'entries': []}
    refresh.atomic_json(ops_dir / 'real-snapshot.json', snapshot)
    refresh.atomic_json(ops_dir / 'answer-versions' / version / '2026-11-30.json', {'real-1': {'text':'答'}})
    refresh.atomic_json(ops_dir / 'scheduler.json', {'lastCheckedAt':'checked', 'nextRun':'next'})
    response = client.get('/api/ops/support/snapshot')
    assert response.json() == snapshot and response.content == (ops_dir / 'real-snapshot.json').read_bytes()
    # 文件没变：浏览器带上次的版本号来问，只回 304，不再整个重传
    etag = response.headers['etag']
    again = client.get('/api/ops/support/snapshot', headers={'If-None-Match': etag})
    assert again.status_code == 304 and again.content == b''
    assert client.get('/api/ops/support/snapshot', headers={'If-None-Match': 'W/' + etag}).status_code == 304  # 经 nginx 压缩
    # 公司网关去掉 ETag：网页从 X-Snapshot-Version 记版本号，带 ?version= 来问，没变回 204、不传正文
    assert response.headers['x-snapshot-version'] == etag
    same = client.get('/api/ops/support/snapshot', params={'version': etag})
    assert same.status_code == 204 and same.content == b'' and same.headers['x-snapshot-version'] == etag
    assert client.get('/api/ops/support/snapshot', params={'version': '"old"'}).json() == snapshot
    assert client.get('/api/ops/support/answers/2026-11-30').json() == {'real-1': {'text':'答'}}
    assert client.get('/api/ops/support/answers/2026-02-30').status_code == 400
    assert client.get('/api/ops/support/answers/20261130').status_code == 400
    assert client.get('/api/ops/support/answers/2026-11-29').status_code == 404
    status = client.get('/api/ops/support/sync').json()
    assert (status['lastSuccessAt'], status['lastCheckAt'], status['nextCheckAt']) == ('saved','checked','next')
    assert 'automaticOnly' not in status
    assert status['schedule'] == '每 10 分钟检查 · 随数据源自动更新'  # 同旧看板默认 600 秒的说法
    snapshot['metadata']['answersPath'] = '/data/../../{date}.json'
    refresh.atomic_json(ops_dir / 'real-snapshot.json', snapshot)
    assert client.get('/api/ops/support/answers/2026-11-30').status_code == 404
    changed = client.get('/api/ops/support/snapshot', headers={'If-None-Match': etag})  # 文件更新了：给新的
    assert changed.status_code == 200 and changed.json() == snapshot and changed.headers['etag'] != etag
    assert client.get('/api/ops/support/snapshot', params={'version': etag}).status_code == 200


def test_manual_busy_and_rate_limit(client, ops_dir, monkeypatch, tmp_path):
    cfg = tmp_path / 'config'; cfg.write_text('{}'); cfg.chmod(0o600)
    monkeypatch.setattr(settings, 'ops_support_db_config_file', str(cfg))
    monkeypatch.setattr(scheduler, 'busy', lambda: True)
    assert client.post('/api/ops/support/sync').status_code == 202
    assert client.post('/api/ops/support/sync').json()['busy'] is True
    monkeypatch.setattr(scheduler, 'busy', lambda: False)
    refresh.atomic_json(ops_dir / 'status.json', {'state':'failed', 'startedAt':dt.datetime.now(dt.timezone.utc).isoformat()})
    r = client.post('/api/ops/support/sync')
    assert r.status_code == 429 and r.json() == {'detail':'刚刚已执行更新，请稍后重试。'}
    refresh.atomic_json(ops_dir / 'status.json', {'state':'running', 'startedAt':'2020-01-01T00:00:00+08:00'})
    assert client.get('/api/ops/support/sync').json()['message'] == '上次更新意外中断，已保留上次完整数据。'


def test_subprocess_real_module_and_scheduler(ops_dir, monkeypatch, tmp_path):
    cfg = tmp_path / 'config.json'; cfg.write_text('{}'); cfg.chmod(0o600)
    monkeypatch.setattr(settings, 'ops_support_db_config_file', str(cfg))
    async def run():
        result = await scheduler.check_once()
        assert result['result']['state'] == 'failed'
        assert result['intervalSeconds'] >= 60 and result['lastFinishedAt']
        assert json.loads((ops_dir / 'auto-check.json').read_text())['state'] == 'failed'
        assert (ops_dir.stat().st_mode & 0o777) == 0o700
    asyncio.run(run())


def test_real_child_timeout_and_output_filter():
    p = subprocess.Popen([sys.executable, '-c', 'import time;time.sleep(10)'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    result = scheduler._wait(p, timeout=0.05)
    assert result['state'] == 'failed' and '超时' in result['message'] and p.poll() is not None
    p = subprocess.Popen([sys.executable, '-c', 'print(\'{"state":"succeeded","secret":"do-not-save"}\')'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    result = scheduler._wait(p)
    assert result['state'] == 'succeeded' and 'secret' not in result


def test_cancellation_kills_child_and_releases_gate(ops_dir, monkeypatch):
    monkeypatch.setattr(scheduler, '_start', lambda auto: subprocess.Popen([sys.executable, '-c', 'import time;time.sleep(10)'], stdout=subprocess.PIPE, stderr=subprocess.PIPE))
    async def run():
        task = scheduler.launch(True)
        assert task and scheduler.busy() and scheduler.launch() is None
        await asyncio.sleep(0.05)
        await scheduler.shutdown()
        assert task.cancelled() and not scheduler.busy()
    asyncio.run(run())


def test_assignments_split_multi_product_tasks():
    """12-08 华信咨询：任务表一条任务写「有数BI,指标平台」，原来按整串精确匹配，这条任务整个漏掉。"""
    rows = [{'customer_name': '华信咨询', 'assignee': '宋奔', 'product_type': '有数BI,指标平台'},
            {'customer_name': '甲', 'assignee': '王', 'product_type': '有数BI、数开平台'},
            {'customer_name': '乙', 'assignee': '李', 'product_type': '其他产品'}]
    got, invalid = assignments.normalize(rows)
    assert got == [{'team': 'bi', 'owner': '宋奔', 'customer': '华信咨询'}, {'team': 'bi', 'owner': '王', 'customer': '甲'},
                   {'team': 'platform', 'owner': '王', 'customer': '甲'}]
    assert invalid == 1
    assert assignments.products(' 有数BI ，指标平台/NDH ') == ['有数BI', '指标平台', 'NDH']


def test_fake_mysql_transaction_and_assignments(tmp_path, monkeypatch):
    class Cursor:
        def __init__(self): self.sql = []; self.count = 0
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def execute(self, sql, params=None): self.sql.append((sql, params))
        def fetchone(self):
            sql = self.sql[-1][0]
            if 'transaction_read_only' in sql: return {'read_only':1}
            if 'information_schema' in sql: return {'ENGINE':'InnoDB'}
            if 'COUNT(DISTINCT' in sql: return {'questions':1,'raw_rows':1,'latest_sync':'2026-01-01 00:00:00','missing_nodes':0,'missing_names':0,'invalid_answers':0}
            return {'raw_rows':1,'latest_sync':'2026-01-01 00:00:00'}
        def fetchall(self):
            sql = self.sql[-1][0]
            if 'GROUP BY' in sql: return [{'助手ID':1770,'if_user':1,'问答节点数':1}]
            if 'sync_at' in sql: return [dict(assistant_id=1770, create_time='2026-01-01 12:00:00',dialog_node_id=1,dialog_id=1,user_id=1,simple_name='测试',if_user=1,user_question='问题',if_feedback=-1,feedback_info=None,sync_at='2026-01-01 13:00:00')]
            if 'FROM ops_tasks' in sql: return [{'customer_name':'甲','assignee':'王','product_type':'有数BI'}]
            return []
    class Connection:
        def __init__(self): self.cur = Cursor(); self.rolled = self.closed = False
        def cursor(self): return self.cur
        def rollback(self): self.rolled = True
        def close(self): self.closed = True
    connections=[]
    def connect(**kwargs):
        c=Connection(); connections.append((c, kwargs)); return c
    monkeypatch.setitem(sys.modules, 'pymysql', types.SimpleNamespace(connect=connect, cursors=types.SimpleNamespace(DictCursor=object), MySQLError=Exception))
    cfg=tmp_path/'db.json'
    cfg.write_text(json.dumps({'type':'mysql','readOnly':True,'database':'ops_portal_prod','host':'fixture','username':'fixture','password':'fixture'})); cfg.chmod(0o600)
    config={'mysqlConnectionFile':str(cfg)}
    assert source.watermark(config, '2026-01-02')['sourceRawRows'] == 1
    raw, answers, aggregate, metadata = source.fetch(config, '2026-01-02')
    assert len(raw)==1 and not answers and aggregate[0]['问答节点数']==1 and metadata['sourceReadOnly']
    assert assignments.fetch(str(cfg))['assignments'][0]['customer']=='甲'
    assert all(c.rolled and c.closed for c, _ in connections)
    assert all('READ ONLY' in ' '.join(sql for sql, _ in c.cur.sql) for c, _ in connections)
    cfg.chmod(0o644)
    with pytest.raises(assignments.AssignmentError): assignments.fetch(str(cfg))


def test_immediate_shutdown_kills_not_yet_started_child(ops_dir, monkeypatch):
    processes = []
    def spawn(_):
        process = subprocess.Popen([sys.executable, '-c', 'import time;time.sleep(10)'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        processes.append(process)
        scheduler._children.add(process)
        return process
    monkeypatch.setattr(scheduler, '_start', spawn)
    async def run():
        task = scheduler.launch()
        await scheduler.shutdown()
        assert task.cancelled() and processes[0].poll() is not None and not scheduler.busy()
    asyncio.run(run())


def test_manual_start_subprocess_and_in_process_busy(client, ops_dir, monkeypatch, tmp_path):
    cfg = tmp_path / 'db.json'; cfg.write_text('{}'); cfg.chmod(0o600)
    monkeypatch.setattr(settings, 'ops_support_db_config_file', str(cfg))
    def spawn(_):
        p = subprocess.Popen([sys.executable, '-c', 'import time;time.sleep(0.3);print(\'{"state":"succeeded"}\')'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        scheduler._children.add(p)
        return p
    monkeypatch.setattr(scheduler, '_start', spawn)
    first = client.post('/api/ops/support/sync')
    assert first.status_code == 202 and first.json() == {'busy': True, 'state': 'running', 'message': '正在启动数据更新…'}
    second = client.post('/api/ops/support/sync')
    assert second.status_code == 202 and second.json()['busy'] is True



def test_file_lock_coordinates_between_processes(ops_dir):
    ops_dir.mkdir(mode=0o700)
    child = subprocess.Popen([sys.executable, '-c',
        "import fcntl,sys,time; f=open(sys.argv[1],'a'); fcntl.flock(f,fcntl.LOCK_EX); print('locked',flush=True); time.sleep(10)",
        str(ops_dir/'refresh.lock')], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        assert child.stdout.readline().strip() == 'locked'
        assert refresh.status()['busy'] is True
        with (ops_dir/'refresh.lock').open('a') as lock:
            assert refresh.acquire_refresh_lock(lock) is False
    finally:
        child.kill()
        child.wait()
    assert refresh.status()['busy'] is False
