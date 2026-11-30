"""Coordinate manual and periodic refreshes without blocking the event loop."""
import asyncio
import datetime as dt
import json
import logging
import os
from pathlib import Path
import subprocess
import sys
import threading

from app.config import settings
from app.ops_support import refresh

log = logging.getLogger(__name__)

BACKEND = Path(__file__).resolve().parents[2]
_gate = threading.Lock()
_children = set()
_tasks = set()
_allowed = {'state', 'reason', 'message', 'syncedAt', 'totalQuestions', 'answerCount', 'checkedAt', 'busy'}


def directory():
    path = Path(settings.ops_data_dir)
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.chmod(0o700)
    return path


def busy():
    return _gate.locked()


def _start(automatic):
    env = os.environ.copy()
    env.update(OPS_DATA_DIR=settings.ops_data_dir,
               OPS_SUPPORT_DB_CONFIG_FILE=settings.ops_support_db_config_file)
    command = [sys.executable, '-m', 'app.ops_support.refresh']
    if automatic:
        command.append('--if-source-updated')
    process = subprocess.Popen(command, cwd=BACKEND, env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    _children.add(process)
    return process


def _wait(process, timeout=960):
    try:
        stdout, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.communicate()
        return {'state': 'failed', 'exitCode': None,
                'message': '自动检查超时，已保留上次完整数据，将在下轮重试。'}
    try:
        result = json.loads(stdout)
        if not isinstance(result, dict) or result.get('state') not in ('succeeded', 'skipped', 'running', 'failed'):
            raise ValueError()
    except (ValueError, TypeError):
        return {'state': 'failed', 'exitCode': process.returncode,
                'message': '自动检查未返回有效状态，已保留上次完整数据，将在下轮重试。'}
    result = {key: value for key, value in result.items() if key in _allowed}
    result['exitCode'] = process.returncode
    if process.returncode:
        result['state'] = 'failed'
    return result


async def _finish(process):
    try:
        return await asyncio.to_thread(_wait, process)
    except asyncio.CancelledError:
        if process.poll() is None:
            process.kill()
        await asyncio.to_thread(process.wait)
        raise
    except Exception:
        return {'state': 'failed', 'exitCode': None, 'message': '自动检查暂时无法启动，将在下轮重试。'}
    finally:
        _children.discard(process)
        _gate.release()


def launch(automatic=False):
    """Reserve the in-process gate before launching, including the spawn window."""
    if not _gate.acquire(blocking=False):
        return None
    process = None
    try:
        process = _start(automatic)
        task = asyncio.create_task(_finish(process))
        _tasks.add(task)
        def cleanup(completed):
            _tasks.discard(completed)
            # A task cancelled before its coroutine starts cannot run its finally block.
            if process in _children:
                if process.poll() is None:
                    process.kill()
                process.wait()
                _children.discard(process)
                _gate.release()
        task.add_done_callback(cleanup)
        return task
    except BaseException:
        if process is not None:
            if process.poll() is None:
                process.kill()
            process.wait()
            _children.discard(process)
        _gate.release()
        raise


async def check_once():
    path = directory() / 'scheduler.json'
    seconds = max(settings.ops_support_check_seconds, 60)
    started = dt.datetime.now(refresh.TZ)
    timestamp = started.isoformat(timespec='seconds')
    state = {'mode': 'interval', 'timezone': 'Asia/Shanghai', 'intervalSeconds': seconds,
             'heartbeatAt': timestamp, 'lastCheckedAt': timestamp, 'nextRun': timestamp,
             'result': {'state': 'running'}}
    try:
        refresh.atomic_json(path, state)
        task = launch(True)
        result = await task if task else {'state': 'running', 'busy': True, 'message': '已有更新正在执行。'}
    except asyncio.CancelledError:
        raise
    except Exception:
        result = {'state': 'failed', 'exitCode': None, 'message': '自动检查暂时无法启动，将在下轮重试。'}
    # 同旧调度器每轮打印一行结果；只记状态和固定提示，不含连接信息
    (log.warning if result.get('state') == 'failed' else log.info)(
        '运营看板自动检查：%s %s', result.get('state'), result.get('message') or result.get('reason') or '')
    finished = dt.datetime.now(refresh.TZ)
    state.update(heartbeatAt=finished.isoformat(timespec='seconds'),
                 lastFinishedAt=finished.isoformat(timespec='seconds'),
                 nextRun=(finished + dt.timedelta(seconds=seconds)).isoformat(timespec='seconds'), result=result)
    refresh.atomic_json(path, state)
    return state


async def run_interval_loop():
    while True:
        try:
            await check_once()
        except asyncio.CancelledError:
            raise
        except Exception:
            # The state directory itself may be unavailable; keep the loop alive.
            log.warning('自动检查状态记录失败，将在下轮重试。')
        await asyncio.sleep(max(settings.ops_support_check_seconds, 60))


async def shutdown():
    for task in tuple(_tasks):
        task.cancel()
    if _tasks:
        await asyncio.gather(*tuple(_tasks), return_exceptions=True)
