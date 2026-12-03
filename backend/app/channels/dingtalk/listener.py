import json
import logging
import os
import subprocess
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from app.channels.dingtalk.dws import client, DwsError
from app.config import settings

log = logging.getLogger(__name__)
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='dingtalk-event')
_thread = None
_process = None
_stop = threading.Event()
_state = {'logged_in': False, 'connected': False, 'account_name': None, 'corp_name': None,
          'detail': None, 'last_event_at': None, 'since': None, 'poll_ok': False, 'expired': False}
_diagnostics = deque(maxlen=20)
_last_auth_check = None
_events_ok = True  # dws 不认 --events 的取值时置 False，退回默认只收消息


def listen_args():
    """1.0.70 的 +listen-im 不认 --flatten（带了进程一启动就退出，12-02 实测）；all-group 模式下 --events 也不能带 recall。"""
    args = ['event', '+listen-im', '--kind', 'all-group', '-f', 'ndjson']
    if settings.dingtalk_listen_events and _events_ok:
        args += ['--events', settings.dingtalk_listen_events]
    return args


BUS_FILES = ('bus.lock', 'bus.meta')


def _is_dws(pid):
    """这个进程号现在是不是一个活着的 dws 进程（僵尸进程的 cmdline 是空的，也算不是）。"""
    try:
        with open(f'/proc/{pid}/cmdline', 'rb') as f:
            argv = f.read().split(b'\0')
    except OSError:
        return False
    name = os.path.basename(settings.dingtalk_dws_bin).encode()
    return bool(argv and argv[0]) and os.path.basename(argv[0]) == name


def _bus_pids(folder):
    pids = set()
    try:
        with open(os.path.join(folder, 'bus.lock'), encoding='utf-8') as f:
            text = f.read(64).strip()
        if text.isdigit():
            pids.add(int(text))
    except OSError:
        pass
    try:
        with open(os.path.join(folder, 'bus.meta'), encoding='utf-8') as f:
            pid = json.load(f).get('bus_pid')
        if isinstance(pid, int):
            pids.add(pid)
    except (OSError, ValueError, AttributeError):
        pass
    return pids


def clear_stale_bus():
    """删掉旧容器留下的 bus 登记（bus.lock / bus.meta）。

    dws 收事件靠一个后台 bus 进程，登记在 登录目录/.dws/events/…/bus.lock（只写进程号）和 bus.meta。
    登录目录在持久卷里，后端容器重建后登记还在，dws 只看这个进程号还在不在：新容器里同一个号恰好被别的进程占着，
    它就去连旧容器早已没有的套接字，监听一直起不来（12-03 重建后连失败 4 次，退出码 5）。
    所以每次起监听前核对：登记的进程号不是一个活着的 dws，就把两个登记文件删掉，让 dws 重新起 bus。
    """
    root = os.path.join(settings.dingtalk_home, '.dws', 'events')
    if not os.path.isdir('/proc') or not os.path.isdir(root):
        return []
    removed = []
    for folder, _dirs, files in os.walk(root):
        if not any(name in files for name in BUS_FILES):
            continue
        if any(_is_dws(pid) for pid in _bus_pids(folder)):
            continue
        for name in BUS_FILES:
            try:
                os.remove(os.path.join(folder, name))
            except FileNotFoundError:
                pass
            except OSError as exc:
                log.warning('删不掉钉钉旧 bus 登记 %s：%s', name, exc)
        removed.append(folder)
    if removed:
        log.warning('钉钉事件 bus 登记的进程已不在（多半是后端容器重建过），已清掉 %d 处旧登记', len(removed))
    return removed


def status():
    mode = 'listen' if settings.dingtalk_listen else 'poll'
    return {**_state, 'enabled': settings.dingtalk_enabled, 'mode': mode,
            'ready': bool(settings.dingtalk_enabled and _state['logged_in'] and
                          (_state['connected'] if settings.dingtalk_listen else _state['poll_ok']))}


def set_account(info):
    _state.update(logged_in=bool(info.get('logged_in')), account_name=info.get('user_name'),
                  corp_name=info.get('corp_name'), detail=None, poll_ok=False, expired=False)


def auth_expired():
    _state.update(logged_in=False, connected=False, poll_ok=False, expired=True,
                  detail='钉钉账号登录已失效，请在团队设置 · 钉钉群里重新登录')
    _stop.set()
    if _process and _process.poll() is None:
        _process.terminate()


def logged_out():
    """再查一次 dws 登录状态。明确没登录才算失效；超时、认不出字段这类查不出结果的，按没失效处理、照常重连。"""
    try:
        return client.auth_status()['logged_in'] is False
    except DwsError as exc:
        return exc.auth


def check_auth(exc):
    """命令报错后判断是否登录失效：退出码明确是登录问题，或疑似时复查确实没登录，才停止收消息。返回是否已停。"""
    if exc.auth or (exc.suspect and logged_out()):
        auth_expired()
        return True
    return False


def _confirm_from_log():
    # 日志带登录类字样不一定是失效（比如刷新令牌），复查一次；一分钟内只查一次，免得日志刷屏时反复调 dws
    global _last_auth_check
    now = time.monotonic()
    if _last_auth_check is not None and now - _last_auth_check < 60:
        return
    _last_auth_check = now
    if logged_out():
        auth_expired()


def _process_event(obj):
    from app import db
    from app.channels.dingtalk.sync import receive
    try:
        with db.SessionLocal() as session:
            receive(session, obj, 'event')
    except Exception:
        log.exception('处理钉钉事件失败 message_id=%s', obj.get('message_id'))


def _stderr(proc):
    for line in proc.stderr:
        line = line.strip()
        if '[event] ready' in line:
            _state.update(connected=True, detail=None)
        else:
            # JSON 和可能含凭据的行不留原文，普通进程诊断保留供排错。
            if line.startswith(('{', '[')) and not line.startswith('[event]'):
                _diagnostics.append('钉钉事件进程结构化诊断（已隐藏）')
            elif any(word in line.lower() for word in ('token', 'secret', 'password', 'authorization', 'content', '正文')):
                _diagnostics.append('钉钉事件进程敏感诊断（已隐藏）')
            else:
                _diagnostics.append(line[:500])
            if any(x in line.lower() for x in ('auth', 'login', 'token', '登录', '认证')):
                _confirm_from_log()


def _exited(code, got_event):
    """事件进程退出：退出码和最后几行报错写进日志；一直没连上就把原因显示在状态里。"""
    global _events_ok
    if _stop.is_set():
        return
    tail = list(_diagnostics)[-3:]
    log.warning('钉钉事件进程退出 code=%s 最近输出：%s', code, ' | '.join(tail) or '无')
    if _state['connected'] or got_event:
        return
    text = ' '.join(tail)
    # 退出码 3 是参数校验不过（比如「--kind all-group 不支持 event recall」）：一次都没连上过就去掉 --events 再试
    if code == 3 and _events_ok and '--events' in listen_args():
        _events_ok = False
        log.warning('dws 不认 --events %s，改用默认（只收消息，撤回靠定时补拉发现）', settings.dingtalk_listen_events)
    if tail:
        _state['detail'] = f'实时收消息没连上：{tail[-1][:200]}'


def _run():
    global _process
    delays = (5, 15, 60)
    attempts = 0
    while not _stop.is_set() and _state['logged_in']:
        got_event = False
        try:
            _diagnostics.clear()
            clear_stale_bus()
            _process = subprocess.Popen(client.command(listen_args()),
                                        env=client.env(), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
            reader = threading.Thread(target=_stderr, args=(_process,), daemon=True)
            reader.start()
            for line in _process.stdout:
                if _stop.is_set():
                    break
                try:
                    obj = json.loads(line)
                    if isinstance(obj, dict):
                        got_event = True
                        _state['last_event_at'] = datetime.now(timezone.utc)
                        _executor.submit(_process_event, obj)
                except ValueError:
                    log.warning('无法解析钉钉事件行')
            code = _process.wait()
            reader.join(timeout=2)
            _exited(code, got_event)
        except OSError as exc:
            _state['detail'] = f'钉钉事件进程启动失败：{exc}'
            log.warning('钉钉事件进程启动失败：%s', exc)
        finally:
            # 这一轮连上过（报了就绪或收到过事件）就从头退避，免得重启过几次后每次断开都要等 5 分钟
            if _state['connected'] or got_event:
                attempts = 0
            _state['connected'] = False
            _process = None
        if not _stop.is_set():
            delay = delays[attempts] if attempts < len(delays) else 300
            attempts += 1
            _stop.wait(delay)


def start():
    global _thread
    if not settings.dingtalk_enabled:
        return
    if not _state['logged_in']:
        try:
            info = client.identity()
            set_account(info)
            if info.get("logged_in"):
                from app.channels.dingtalk import save_self
                save_self(info)
                _grant_once()
        except DwsError as exc:
            if exc.auth:
                auth_expired()
            else:
                _state['detail'] = str(exc)
            return
    if not settings.dingtalk_listen or not _state['logged_in'] or (_thread and _thread.is_alive()):
        return
    _stop.clear()
    _state.update(since=datetime.now(timezone.utc), connected=False)
    _thread = threading.Thread(target=_run, daemon=True, name='dingtalk-listener')
    _thread.start()


_granted = False


def _grant_once():
    """客户建的外部群要跨组织授权才拉得到消息；登录时没授权成功的（12-01 版没加 --yes），启动后补一次。"""
    global _granted
    if _granted:
        return
    _granted = True
    threading.Thread(target=client.grant_cross_org, daemon=True, name='dingtalk-cross-org').start()


def stop():
    _stop.set()
    proc = _process
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            log.warning('钉钉事件进程未在 10 秒内退出')
    if _thread and _thread is not threading.current_thread():
        _thread.join(timeout=10)
    _state['connected'] = False
