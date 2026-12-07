"""只给 demo 本机 docker 内网用的只读接口：每天 9 点的群推送读智能客服的同步状态和快照。

不挂在 /api 下：网页容器（nginx）只把 /api/ 和 /popo/ 转给后端，外网请求到不了这里；后端端口也只绑在本机。
再保险一道：带转发头（经过代理转来）的请求一律当作不存在。返回内容和管理员接口完全相同。
"""
from fastapi import APIRouter, Depends, HTTPException, Request

from app.api import ops

_PROXY_HEADERS = ('x-forwarded-for', 'forwarded', 'x-real-ip')


def _direct_only(request: Request) -> None:
    if any(name in request.headers for name in _PROXY_HEADERS):
        raise HTTPException(404, 'Not Found')


router = APIRouter(prefix='/internal/ops/support', dependencies=[Depends(_direct_only)], include_in_schema=False)


@router.get('/sync')
def sync_status():
    return ops.sync_status()


@router.get('/snapshot')
def snapshot(request: Request):
    return ops.snapshot(request)
