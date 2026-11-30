"""Forward unsigned POPO callbacks to the local relay, which verifies signatures."""
import asyncio
import urllib.error
import urllib.request

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from app.config import settings

router = APIRouter()


def forward(target, method, data, content_type):
    headers = {'Content-Type': content_type} if data is not None else {}
    outgoing = urllib.request.Request(target, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(outgoing, timeout=1.2) as reply:
            return Response(reply.read(65536), status_code=reply.status,
                            headers={'Content-Type': reply.headers.get('Content-Type', 'text/plain')})
    except urllib.error.HTTPError as error:
        return Response(error.read(4096), status_code=error.code,
                        headers={'Content-Type': error.headers.get('Content-Type', 'text/plain')})
    except Exception:
        return Response('relay unavailable', status_code=502, media_type='text/plain')


@router.api_route('/popo/autoloop-callback', methods=['GET', 'POST'])
async def callback(request: Request):
    relay = settings.ops_popo_relay_url.rstrip('/')
    if not relay.startswith('http://'):
        raise HTTPException(404, '未找到。')
    target = relay + '/popo/autoloop-callback'
    query = request.scope['query_string']
    if query:
        target += '?' + query.decode('latin-1')
    data = await request.body() if request.method == 'POST' else None
    if data is not None and len(data) > 4096:  # 同旧服务 MAX_CONTENT_LENGTH；这个入口免登录
        raise HTTPException(413, '请求内容过长。')
    return await asyncio.to_thread(forward, target, request.method, data,
                                   request.headers.get('content-type', 'application/json'))
