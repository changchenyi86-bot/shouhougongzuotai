"""Administrator-only smart support operations data."""
import asyncio
import datetime as dt
import json
import re
import threading
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response

from app.auth import require_ops_viewer
from app.config import settings
from app.ops_support import assignments, refresh, scheduler

router = APIRouter(prefix='/api/ops', dependencies=[Depends(require_ops_viewer)])
_ALLOWED = {'available', 'busy', 'state', 'message', 'syncedAt', 'startedAt', 'finishedAt',
            'schedule', 'timezone', 'totalQuestions', 'answerCount', 'lastCheckedAt', 'autoCheckState'}
_PATTERN = re.compile(r'/data/(?:answers|answer-versions/[0-9a-f]{20})/\{date\}\.json')
# 快照约 8 MB；状态轮询和按天取回答只要 metadata，文件没变就不重复解析
_meta_lock = threading.Lock()
_meta_cache: dict = {}


def _configured():
    if not settings.ops_support_db_config_file:
        raise HTTPException(503, '看板数据连接还没配置')


def _snapshot_path() -> Path:
    return Path(settings.ops_data_dir) / 'real-snapshot.json'


def _metadata():
    """当前快照的 metadata；没有快照返回 None。"""
    path = _snapshot_path()
    try:
        stat = path.stat()
    except OSError:
        return None
    key = (str(path), stat.st_ino, stat.st_mtime_ns, stat.st_size)
    with _meta_lock:
        if _meta_cache.get('key') == key:
            return _meta_cache['value']
    try:
        value = json.loads(path.read_bytes()).get('metadata', {})
    except (OSError, ValueError, AttributeError):
        return None
    with _meta_lock:
        _meta_cache.update(key=key, value=value)
    return value


def _schedule() -> str:
    seconds = max(settings.ops_support_check_seconds, 60)
    every = f'{seconds // 60} 分钟' if seconds % 60 == 0 else f'{seconds} 秒'
    return f'每 {every}检查 · 随数据源自动更新'


@router.get('/support/snapshot')
def snapshot(request: Request):
    _configured()
    path = _snapshot_path()
    try:
        stat = path.stat()
    except OSError:
        raise HTTPException(503, '看板数据还在首次准备中') from None
    # 快照文件 5MB 多，以前每次切到运营看板都整个重传一遍（要 1–3 秒）。带上版本号：文件没变时浏览器用自己存的那份，
    # 后台只回 304，不再读文件、压缩、传输
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    # 公司网关（help-analysis 域名）会把 ETag 去掉（12-08 实测，附件的也没了），浏览器拿不到版本号就不会问 304。
    # 另放一份在 X-Snapshot-Version 里，网页自己记住，下次带 ?version= 来问：没变回 204，不传正文
    headers = {'ETag': etag, 'X-Snapshot-Version': etag, 'Cache-Control': 'private, no-cache'}
    # nginx 压缩时会把版本号改成弱版本号 W/"…"，比较时去掉
    if etag in [t.strip().removeprefix('W/') for t in request.headers.get('if-none-match', '').split(',')]:
        return Response(status_code=304, headers=headers)
    if request.query_params.get('version') == etag:
        return Response(status_code=204, headers=headers)
    try:
        content = path.read_bytes()
    except OSError:
        raise HTTPException(503, '看板数据还在首次准备中') from None
    # 原样返回已核验的快照文件，结构与旧看板 real-snapshot.json 完全相同
    return Response(content, media_type='application/json', headers=headers)


@router.get('/support/answers/{date}')
def answers(date: str):
    try:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date) or dt.date.fromisoformat(date).isoformat() != date:
            raise ValueError()
    except ValueError:
        raise HTTPException(400, '日期格式不正确。') from None
    _configured()
    metadata = _metadata()
    if metadata is None:
        raise HTTPException(503, '看板数据还在首次准备中')
    pattern = metadata.get('answersPath', '')
    if not isinstance(pattern, str) or not _PATTERN.fullmatch(pattern):
        raise HTTPException(404, '回答文件不存在。')
    root = Path(settings.ops_data_dir).resolve()
    path = (root / pattern.replace('{date}', date).removeprefix('/data/')).resolve()
    if root not in path.parents:
        raise HTTPException(404, '回答文件不存在。')
    try:
        content = path.read_bytes()
    except OSError:
        raise HTTPException(404, '回答文件不存在。') from None
    return Response(content, media_type='application/json')


def _sync_status():
    configured = bool(settings.ops_support_db_config_file)
    if not configured:
        # 功能关闭时不碰数据目录
        return {'available': False, 'busy': scheduler.busy(), 'schedule': '', 'timezone': 'Asia/Shanghai',
                'configured': False, 'lastSuccessAt': None, 'lastCheckAt': None, 'nextCheckAt': None}
    state = refresh.status()
    state = {key: value for key, value in state.items() if key in _ALLOWED}
    state['busy'] = bool(state.get('busy') or scheduler.busy())
    state['schedule'] = _schedule()
    try:
        schedule = refresh.read_json(Path(settings.ops_data_dir) / 'scheduler.json', {})
    except (OSError, ValueError):
        schedule = {}
    metadata = _metadata() or {}
    return {**state, 'configured': True, 'lastSuccessAt': metadata.get('syncedAt'),
            'lastCheckAt': schedule.get('lastCheckedAt'), 'nextCheckAt': schedule.get('nextRun')}


@router.get('/support/sync')
def sync_status():
    return _sync_status()


@router.post('/support/sync', status_code=202)
async def sync():
    _configured()
    try:
        state = await asyncio.to_thread(_sync_status)
        if state['busy']:
            return state
        if not state['available']:
            raise HTTPException(503, '数据连接尚未配置。')
        started = state.get('startedAt')
        if started and (dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(started)).total_seconds() < 60:
            raise HTTPException(429, '刚刚已执行更新，请稍后重试。')
        # 进程内闸门在事件循环里一次拿到，并发的两次点击只会拉起一个刷新
        if scheduler.launch() is None:
            return {**(await asyncio.to_thread(_sync_status)), 'busy': True}
        return {'busy': True, 'state': 'running', 'message': '正在启动数据更新…'}
    except (OSError, ValueError, TypeError):
        raise HTTPException(503, '更新服务暂时不可用，请稍后重试。') from None


@router.get('/support/assignments')
def support_assignments():
    try:
        return assignments.fetch(settings.ops_task_db_config_file)
    except assignments.AssignmentError as error:
        raise HTTPException(503, str(error)) from None
