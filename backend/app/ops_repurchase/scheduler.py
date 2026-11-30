"""Run the legacy database refresh without blocking the event loop."""
import asyncio
import datetime as dt
import fcntl
import logging
import os
from pathlib import Path

from app.config import settings
from app.ops_repurchase import refresh

log = logging.getLogger(__name__)


def directory():
    root = Path(settings.ops_data_dir) / 'repurchase'
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    root.chmod(0o700)
    return root


def check_once():
    interval = max(settings.ops_repurchase_refresh_seconds, 60)
    root = directory()
    lock_path = root / 'repurchase-db-refresh.lock'
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(fd, 'a') as lock:
        os.fchmod(lock.fileno(), 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            value = refresh.refresh(settings.ops_repurchase_db_config_file, root / 'repurchase-snapshot.json',
                                    settings.ops_repurchase_scope_file or None)
            state = {'state': 'succeeded', 'syncedAt': value['syncedAt'], 'customers': len(value['customers']),
                     'intervalSeconds': interval}
        except Exception:
            state = {'state': 'failed', 'checkedAt': dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds'),
                     'intervalSeconds': interval, 'message': '读取失败，保留上次成功数据。'}
        refresh.atomic_json(root / 'repurchase-db-refresh.json', state)
        (log.warning if state['state'] == 'failed' else log.info)('复购同步：%s %s', state['state'], state.get('message', ''))
        return state


async def run_interval_loop():
    while True:
        try:
            task = asyncio.create_task(asyncio.to_thread(check_once))
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                try:
                    await task
                except Exception:
                    pass
                raise
        except asyncio.CancelledError:
            raise
        except Exception:
            log.warning('复购同步：failed 状态记录失败，将在下轮重试。')
        await asyncio.sleep(max(settings.ops_repurchase_refresh_seconds, 60))
