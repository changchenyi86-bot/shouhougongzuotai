import asyncio
import base64
import time
import uuid
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app import attachments, auth, send_queue
from app.config import settings
from app.db import get_session
from app.ep import client, queue
from app.ep.codec import MAX_RESPONSE, pack_response, sanitize_response
from app.models import Attachment, EpJob, SendAgent, Staff
from app.api.sending import agent_router

router = APIRouter(prefix='/api/ep')


class Claim(BaseModel):
    agent_id: str = Field(min_length=1, max_length=64)
    wait: float = Field(default=0, ge=0, le=25)


class Result(BaseModel):
    agent_id: str = Field(min_length=1, max_length=64)
    status: int | None = Field(default=None, ge=100, le=599)
    content_type: str | None = Field(default=None, max_length=128)
    body: str | None = None
    body_base64: bool = False
    error: str | None = None
    elapsed_ms: int | None = Field(default=None, ge=0)


def authorized(session, job_id, agent_id):
    job = session.get(EpJob, job_id)
    if not job:
        raise HTTPException(404, '任务不存在')
    if job.agent_id != agent_id or job.status != 'running':
        raise HTTPException(403, '无权操作这条任务')
    return job


@agent_router.post('/ep/claim')
async def claim(body: Claim, request: Request, session: Session = Depends(get_session)):
    await run_in_threadpool(queue.seen, session, body.agent_id)
    deadline = time.monotonic() + body.wait

    def has_queued() -> bool:
        found = session.scalar(select(EpJob.id).where(EpJob.status == 'queued').limit(1)) is not None
        session.rollback()  # 等待期间不占着数据库事务
        return found

    while True:
        job = await run_in_threadpool(queue.claim, session, body.agent_id)
        if job:
            return {'job': {'id': str(job.id), 'method': job.method, 'path': job.path, 'params': job.params,
                            'json': job.json_body, 'form': job.form,
                            'files': [{k: f.get(k) for k in ('field', 'filename', 'content_type')} | {'index': i}
                                      for i, f in enumerate(job.files or [])], 'email': job.email}}
        # 没任务时只用一条只读查询看有没有新排进来的，不反复写库（发送程序一次最多等 20 秒）
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                return {'job': None}
            await asyncio.sleep(min(left, 0.2))
            if await request.is_disconnected():
                return {'job': None}
            if await run_in_threadpool(has_queued):
                break


@agent_router.get('/ep/jobs/{job_id}/files/{index}')
def file(job_id: uuid.UUID, index: int, agent_id: str = Query(..., min_length=1, max_length=64), session: Session = Depends(get_session)):
    job = authorized(session, job_id, agent_id)
    if index < 0 or index >= len(job.files or []):
        raise HTTPException(404, '附件不存在')
    try:
        aid = uuid.UUID(str(job.files[index]['attachment_id']))
        if not session.get(Attachment, aid):
            raise ValueError()
        data = attachments.path_of(aid).read_bytes()
    except (ValueError, KeyError, OSError):
        raise HTTPException(404, '附件不存在') from None
    return Response(content=data, media_type='application/octet-stream')


@agent_router.post('/ep/jobs/{job_id}/result')
def result(job_id: uuid.UUID, body: Result, session: Session = Depends(get_session)):
    job = authorized(session, job_id, body.agent_id)
    try:
        raw = base64.b64decode(body.body or '', validate=True) if body.body_base64 else (body.body or '').encode('utf-8')
    except ValueError:
        raise HTTPException(422, '响应内容编码不正确') from None
    raw = sanitize_response(job.path, raw)
    # 发送程序已经做过编码，仍在服务端重新限制大小，防止旧程序或异常输入写入过大数据。
    if body.body_base64:
        truncated = len(raw) > MAX_RESPONSE
        stored = base64.b64encode(raw[:MAX_RESPONSE]).decode('ascii')
        encoded = True
    else:
        stored, encoded, truncated = pack_response(raw, 'text/plain')
    error = client.safe(body.error)[:2000] if body.error else None
    if truncated:
        error = ((error + '；') if error else '') + '响应超过 2 MB，已截断'
    values = dict(status='done' if body.status is not None else 'failed', response_status=body.status,
                  response_type=body.content_type, response_body=stored, response_base64=encoded,
                  error=error if body.status is not None else (error or '发送电脑请求失败'),
                  elapsed_ms=body.elapsed_ms, finished_at=client.now())
    changed = session.execute(update(EpJob).where(EpJob.id == job_id, EpJob.agent_id == body.agent_id,
                                                   EpJob.status == 'running').values(**values)).rowcount
    session.commit()
    if not changed:
        raise HTTPException(409, '任务状态已改变')
    return {'ok': True}


@router.get('/status')
def status(_: Staff = Depends(auth.current_staff), session: Session = Depends(get_session)):
    # 只列来领过 EP 任务的发送程序：没开转发的那几台不算转发通道
    agents = session.scalars(select(SendAgent).where(SendAgent.ep_seen_at.is_not(None)).order_by(SendAgent.agent_id)).all()
    relays = [{'agent_id': a.agent_id, 'label': send_queue.label(a),
               'online': bool(a.ep_seen_at and auth._aware(a.ep_seen_at) >= client.now() - timedelta(seconds=60)),
               'ep_seen_at': a.ep_seen_at, 'version': a.version} for a in agents]
    ok = session.scalar(select(EpJob).where(EpJob.status == 'done', EpJob.response_status >= 200, EpJob.response_status < 300).order_by(EpJob.finished_at.desc()).limit(1))
    error = session.scalar(select(EpJob).where((EpJob.status == 'failed') | ((EpJob.status == 'done') & ((EpJob.response_status < 200) | (EpJob.response_status >= 300))) | (EpJob.error.is_not(None))).order_by(EpJob.finished_at.desc()).limit(1))
    return {'transport': settings.ep_transport, 'ready': any(r['online'] for r in relays) if settings.ep_transport == 'agent' else bool(settings.ep_app_key) if settings.ep_transport == 'direct' else False,
            'relays': relays, 'last_ok_at': ok.finished_at if ok else None,
            'last_error': {'at': error.finished_at, 'purpose': client.safe(error.purpose), 'error': client.safe(error.error or f'EP 返回 {error.response_status}')} if error else None}


@router.post('/ping')
def ping(staff: Staff = Depends(auth.require_admin)):
    if not settings.ep_ping_path:
        raise HTTPException(422, '还没设置测试用的接口')
    try:
        response = client.request('GET', settings.ep_ping_path, email=staff.email, purpose='管理员测试连接')
        return {'ok': True, 'status': response.status, 'elapsed_ms': response.elapsed_ms, 'via': settings.ep_transport, 'preview': client.safe(response.text()[:300])}
    except (client.EpError, ValueError) as exc:  # ValueError：配置的测试路径不合规
        return {'ok': False, 'status': getattr(exc, 'status', None), 'elapsed_ms': None, 'via': settings.ep_transport, 'preview': '', 'error': client.safe(exc)}
