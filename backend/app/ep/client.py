"""同步 EP 调用：只记录操作摘要，不记录客户内容或凭据。"""
import base64
import json as json_module
import logging
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select, update

from app import attachments, db
from app.config import settings
from app.models import Attachment, EpJob, SendAgent
from app.ep.codec import encode_request, pack_response, sanitize_response, validate, MAX_RESPONSE

log = logging.getLogger(__name__)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def urlopen(req, timeout, proxy=''):
    handlers = [NoRedirect()]
    if proxy:
        handlers.append(urllib.request.ProxyHandler({'http': proxy, 'https': proxy}))
    return urllib.request.build_opener(*handlers).open(req, timeout=timeout)


class EpError(Exception):
    pass


class EpOff(EpError):
    pass


class EpUnavailable(EpError):
    pass


class EpTimeout(EpError):
    pass


class EpHttpError(EpError):
    def __init__(self, status, body):
        self.status, self.body = status, body[:500]
        super().__init__(f'EP 返回 {status}：{self.body}')


@dataclass
class EpResponse:
    status: int
    content_type: str
    body: bytes
    elapsed_ms: int

    def text(self) -> str:
        return self.body.decode('utf-8', errors='replace')

    def json(self) -> Any:
        return json_module.loads(self.body)


def now():
    return datetime.now(timezone.utc)


def safe(value):
    value = str(value or '')
    return value.replace(settings.ep_app_key, '***') if settings.ep_app_key else value


TIMEOUT_TEXT = '请求 EP 超时'


def failure_reason(exc):
    """把网络异常归成几类中文原因。原始异常文本可能带代理地址里的账号密码，不往外传。"""
    reason = getattr(exc, 'reason', None)
    if isinstance(exc, TimeoutError) or isinstance(reason, TimeoutError):
        return TIMEOUT_TEXT
    if isinstance(exc, urllib.error.URLError):
        return '连不上 EP'
    if isinstance(exc, (ValueError, KeyError, FileNotFoundError)):
        return '附件不存在或请求内容不正确'
    return 'EP 请求失败'


def _response(job):
    body = base64.b64decode(job.response_body or '') if job.response_base64 else (job.response_body or '').encode('utf-8')
    response = EpResponse(job.response_status, job.response_type or '', body, job.elapsed_ms or 0)
    if not 200 <= response.status < 300:
        raise EpHttpError(response.status, safe(response.text()))
    return response


def _direct(job_id, timeout):
    started = time.monotonic()
    with db.SessionLocal() as session:
        job = session.get(EpJob, job_id)
        try:
            files = []
            for f in job.files or []:
                aid = uuid.UUID(str(f['attachment_id']))
                if session.get(Attachment, aid) is None:
                    raise ValueError('附件不存在')
                files.append({**f, 'content': attachments.path_of(aid).read_bytes()})
            path, data, content_type = encode_request(job.method, job.path, job.params, job.json_body, job.form, files)
            headers = {'appkey': settings.ep_app_key}
            if job.email:
                headers['email'] = job.email
            if content_type:
                headers['Content-Type'] = content_type
            req = urllib.request.Request(settings.ep_base_url.rstrip('/') + path, data=data, headers=headers, method=job.method)
            try:
                resp = urlopen(req, timeout=timeout, proxy=settings.ep_proxy)
            except urllib.error.HTTPError as exc:
                resp = exc
            with resp:
                raw = sanitize_response(job.path, resp.read(MAX_RESPONSE + 1))
                job.response_status = resp.status
                job.response_type = (resp.headers.get('Content-Type') or '')[:128]
                job.response_body, job.response_base64, truncated = pack_response(raw, job.response_type)
                job.error = '响应超过 2 MB，已截断' if truncated else None
                job.status = 'done'
        except Exception as exc:  # 网络库异常可能包含凭据，只记分类后的原因
            job.status, job.error = 'failed', failure_reason(exc)
        job.elapsed_ms = int((time.monotonic() - started) * 1000)
        job.finished_at = now()
        session.commit()
        if job.status == 'failed':
            raise (EpTimeout if job.error == TIMEOUT_TEXT else EpUnavailable)(job.error)
        return _response(job)


def request(method, path, *, email=None, params=None, json=None, form=None, files=None, purpose='', timeout=None):
    transport = settings.ep_transport
    started = time.monotonic()
    status = None
    try:
        validate(method, path, json, form, files)
        # 调用方常直接传 Attachment.id（UUID 对象），JSON 列存不了，统一转成字符串
        files = [{**f, 'attachment_id': str(f['attachment_id'])} for f in files] if files else files
        if transport == 'off':
            raise EpOff('EP 对接没开')
        if transport not in ('agent', 'direct'):
            raise EpOff('EP 对接配置不正确')
        if transport == 'direct' and not settings.ep_app_key:
            raise EpUnavailable('EP 直连未配置密钥')
        with db.SessionLocal() as session:
            if transport == 'agent' and not session.scalar(select(SendAgent.agent_id).where(SendAgent.ep_seen_at >= now() - timedelta(seconds=60)).limit(1)):
                raise EpUnavailable('发送电脑不在线，EP 请求没发出去')
            job = EpJob(method=method, path=path, params=params, json_body=json, form=form, files=files,
                        email=email, purpose=purpose[:64], status='running' if transport == 'direct' else 'queued',
                        agent_id='direct' if transport == 'direct' else None,
                        claimed_at=now() if transport == 'direct' else None)
            session.add(job)
            session.commit()
            job_id = job.id
        if transport == 'direct':
            result = _direct(job_id, timeout if timeout is not None else settings.ep_timeout_seconds)
            status = result.status
            return result
        deadline = time.monotonic() + settings.ep_claim_seconds
        result_deadline = None
        while True:
            with db.SessionLocal() as session:
                job = session.get(EpJob, job_id)
                if job is None:
                    raise EpUnavailable('EP 请求记录不存在')
                if job.status == 'done':
                    status = job.response_status
                    return _response(job)
                if job.status == 'failed':
                    reason = safe(job.error) or 'EP 请求失败'
                    raise (EpTimeout if reason == TIMEOUT_TEXT else EpUnavailable)(reason)
                if job.status == 'running' and result_deadline is None:
                    # 从领取时刻开始计算，避免轮询延迟放大等待时间。
                    claimed = job.claimed_at.replace(tzinfo=timezone.utc) if job.claimed_at.tzinfo is None else job.claimed_at
                    elapsed = max(0, (now() - claimed).total_seconds())
                    result_deadline = time.monotonic() + max(0, (timeout if timeout is not None else settings.ep_timeout_seconds) + 10 - elapsed)
                if job.status == 'queued' and time.monotonic() >= deadline:
                    changed = session.execute(update(EpJob).where(EpJob.id == job_id, EpJob.status == 'queued').values(status='failed', error='没有发送电脑来领', finished_at=now())).rowcount
                    session.commit()
                    if changed:
                        raise EpUnavailable('没有发送电脑来领')
                if result_deadline is not None and time.monotonic() >= result_deadline:
                    changed = session.execute(update(EpJob).where(EpJob.id == job_id, EpJob.status == 'running').values(status='failed', error='等待发送电脑结果超时', finished_at=now())).rowcount
                    session.commit()
                    if changed:
                        raise EpTimeout('等待发送电脑结果超时')
            time.sleep(0.2)
    except EpHttpError as exc:
        status = exc.status
        raise
    finally:
        log.info('EP 用途=%s 方法=%s 路径=%s 状态码=%s 耗时=%dms 方式=%s', safe(purpose), safe(method), safe(path), status, int((time.monotonic() - started) * 1000), transport)
