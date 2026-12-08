"""Administrator-only repurchase and maintenance endpoints."""
import asyncio
import json
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request

from app.auth import require_ops_viewer
from app.config import settings
from app.ops_repurchase import churn, customer, potential, progress

router = APIRouter(prefix='/api/ops', dependencies=[Depends(require_ops_viewer)])
MAX_BODY = 4096  # 同旧服务 MAX_CONTENT_LENGTH


def configured():
    if not settings.ops_repurchase_db_config_file:
        raise HTTPException(503, '复购数据未配置。')
    return settings.ops_repurchase_db_config_file


def snapshot():
    try:
        return json.loads((Path(settings.ops_data_dir) / 'repurchase' / 'repurchase-snapshot.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        raise HTTPException(503, '客户清单不可用，请稍后重试。') from None


def call(fn, *args):
    try:
        return fn(*args)
    except (customer.CustomerEditConflict, progress.ProgressConflict, potential.PotentialConflict, churn.ChurnConflict) as error:
        raise HTTPException(409, str(error)) from None
    except (customer.CustomerEditError, progress.ProgressError, potential.PotentialError, churn.ChurnError) as error:
        # 同旧服务：这些错误（含字段校验）一律 503，文案原样
        raise HTTPException(503, str(error)) from None


async def body(request):
    """同旧 request.get_json(silent=True)：解析不了就是 None，交给各模块按原逻辑校验。"""
    raw = await request.body()
    if len(raw) > MAX_BODY:
        raise HTTPException(413, '请求内容过长。')
    try:
        return json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        return None


@router.get('/repurchase')
def get_repurchase():
    path = configured()
    if not (Path(settings.ops_data_dir) / 'repurchase' / 'repurchase-snapshot.json').is_file():
        raise HTTPException(404, '暂无客户数据，请先更新。')
    return call(customer.overlay, snapshot(), path)


@router.get('/repurchase/status')
def status():
    configured()
    return {'canRefresh': False, 'canMark': True, 'canProgress': True, 'canEditCustomer': True, 'databaseSync': True}


@router.get('/repurchase/customer')
def get_customer(request: Request):
    path = configured()
    return call(customer.read, snapshot(), path, request.query_params.get('customer'))


@router.post('/repurchase/customer')
async def post_customer(request: Request):
    path = configured()
    value = await body(request)
    return await asyncio.to_thread(lambda: call(customer.update, snapshot(), path, value))


@router.get('/repurchase/progress')
def get_progress():
    path = configured()
    return call(progress.read, snapshot(), path)


@router.post('/repurchase/progress')
async def post_progress(request: Request):
    path = configured()
    value = await body(request)
    return await asyncio.to_thread(lambda: call(progress.update, snapshot(), path, value))


@router.get('/repurchase/potential')
def get_potential():
    path = configured()
    return call(potential.read, snapshot(), path)


@router.post('/repurchase/potential')
async def post_potential(request: Request):
    path = configured()
    value = await body(request)
    if not isinstance(value, dict) or set(value) != {'customer', 'team', 'potential', 'expected'}:
        raise HTTPException(400, '标记请求格式有误。')
    return await asyncio.to_thread(lambda: call(potential.update, snapshot(), path, value['customer'], value['team'], value['potential'], value['expected']))


@router.get('/maintenance-churn')
def get_churn():
    return call(churn.read, configured())


@router.post('/maintenance-churn')
async def post_churn(request: Request):
    path = configured()
    value = await body(request)
    return await asyncio.to_thread(call, churn.update, path, value)
