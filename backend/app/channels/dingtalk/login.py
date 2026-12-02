import re
import subprocess
import threading
from collections import deque
from datetime import datetime, timezone
from app import db
from app.channels.dingtalk import listener
from app.channels.dingtalk.dws import client

_lock = threading.Lock()
_state = {'state': None, 'url': None, 'code': None, 'started_at': None, 'error': None}
_proc = None
_generation = 0


def status():
    with _lock:
        return dict(_state)


def _read(stream, lines):
    for line in stream:
        lines.append(line.strip())
        url = re.search(r'https://[^\s<>"\']+', line)
        code = re.search(r'(?:code|码)[^A-Z0-9]{0,20}([A-Z0-9][A-Z0-9-]{5,11})\b', line, re.I)
        with _lock:
            if url and not _state['url']:
                _state['url'] = url.group().rstrip('.,，。')
            if code and not _state['code']:
                _state['code'] = code.group(1)


def _run(generation):
    global _proc
    lines = deque(maxlen=3)
    proc = None
    try:
        proc = subprocess.Popen(client.command(['auth', 'login', '--device']), env=client.env(),
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
        _proc = proc
        readers = [threading.Thread(target=_read, args=(stream, lines), daemon=True) for stream in (proc.stdout, proc.stderr)]
        for thread in readers:
            thread.start()
        try:
            result = proc.wait(timeout=600)
        except subprocess.TimeoutExpired:
            proc.terminate()
            proc.wait(timeout=10)
            with _lock:
                if generation == _generation:
                    _state.update(state='expired', error='登录已超时')
            return
        for thread in readers:
            thread.join(timeout=2)
        if generation != _generation:
            return
        if result:
            with _lock:
                _state.update(state='failed', error='\n'.join(lines) or '钉钉登录失败')
            return
        info = client.auth_status()
        if not info['logged_in']:
            raise ValueError('钉钉账号尚未登录')
        from app.channels.dingtalk import save_self
        save_self(info)
        listener.stop()
        listener.set_account(info)
        client.grant_cross_org()
        listener.start()
        with _lock:
            _state.update(state='done', error=None)
        from app.channels.dingtalk.sync import reconcile
        threading.Thread(target=reconcile, daemon=True, name='dingtalk-login-sync').start()
    except Exception as exc:
        with _lock:
            if generation == _generation:
                _state.update(state='failed', error=str(exc))
    finally:
        if _proc is proc:
            _proc = None


def start_login():
    global _generation
    with _lock:
        if _state['state'] == 'waiting':
            return dict(_state)
        _generation += 1
        _state.update(state='waiting', url=None, code=None, started_at=datetime.now(timezone.utc), error=None)
        result = dict(_state)
        threading.Thread(target=_run, args=(_generation,), daemon=True, name='dingtalk-login').start()
        return result


def logout():
    global _generation
    _generation += 1
    listener.stop()
    if _proc and _proc.poll() is None:
        _proc.terminate()
    client.run(['auth', 'logout'], json_out=False)
    listener._state.update(logged_in=False, account_name=None, corp_name=None, poll_ok=False, detail=None)
    from app.channels.dingtalk import clear_self
    with db.SessionLocal() as session:
        clear_self(session)
        session.commit()
    with _lock:
        _state.update(state=None, url=None, code=None, started_at=None, error=None)
