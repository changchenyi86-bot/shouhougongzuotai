"""独立 EP 转发循环，不操作企业微信窗口。"""
import logging
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import unquote

from wecom_agent.ep_codec import encode_request, pack_response, MAX_RESPONSE
from wecom_agent.server import ServerError, ServerRejected

log = logging.getLogger('wecom_agent')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def urlopen(req, timeout):
    return urllib.request.build_opener(NoRedirect()).open(req, timeout=timeout)


class Relay:
    def __init__(self, server, cfg, stop=None):
        self.server, self.cfg = server, cfg
        self.stop = stop or threading.Event()
        self.pending = None

    def execute(self, job):
        started = time.monotonic()
        result = {'status': None, 'content_type': '', 'body': '', 'body_base64': False, 'error': None, 'elapsed_ms': 0}
        method, path = job.get('method', ''), job.get('path', '')
        try:
            prefixes = [p.strip() for p in self.cfg.path_prefixes.split(',') if p.strip()]
            if not isinstance(path, str) or not any(unquote(path).startswith(p) for p in prefixes):
                raise ValueError('本机拒绝')
            # 校验先于下载，避免不允许的请求访问工作台附件。
            encode_request(method, path, job.get('params'), job.get('json'), job.get('form'))
            files = [{**f, 'content': self.server.ep_file(job['id'], f['index'])} for f in job.get('files') or []]
            url, data, content_type = encode_request(method, path, job.get('params'), job.get('json'), job.get('form'), files)
            headers = {'appkey': self.cfg.app_key}
            if job.get('email'):
                headers['email'] = job['email']
            if content_type:
                headers['Content-Type'] = content_type
            req = urllib.request.Request(self.cfg.base_url.rstrip('/') + url, data=data, headers=headers, method=method)
            try:
                resp = urlopen(req, timeout=self.cfg.timeout_seconds)
            except urllib.error.HTTPError as exc:
                resp = exc
            with resp:
                raw = resp.read(MAX_RESPONSE + 1)
                result['status'] = resp.status
                result['content_type'] = (resp.headers.get('Content-Type') or '')[:128]
                result['body'], result['body_base64'], truncated = pack_response(raw, result['content_type'])
                if truncated:
                    result['error'] = '响应超过 2 MB，已截断'
        except ValueError:
            result['error'] = '本机拒绝'
        except (ServerError, ServerRejected):
            result['error'] = '发送电脑从工作台取附件失败'
        except Exception as exc:
            # 原始异常可能包含 URL、请求头和凭据，不能写日志或交回，只交回分类后的原因。
            reason = getattr(exc, 'reason', None)
            if isinstance(exc, TimeoutError) or isinstance(reason, TimeoutError):
                result['error'] = '请求 EP 超时'
            elif isinstance(exc, urllib.error.URLError):
                result['error'] = '发送电脑连不上 EP'
            else:
                result['error'] = '发送电脑请求 EP 失败'
        result['elapsed_ms'] = int((time.monotonic() - started) * 1000)
        def safe(value):
            return str(value).replace(self.cfg.app_key, '***') if self.cfg.app_key else str(value)
        log.info('EP 方法=%s 路径=%s 状态码=%s 耗时=%dms', safe(method), safe(path), result['status'], result['elapsed_ms'])
        return result

    def step(self):
        if self.pending:
            job_id, result = self.pending
            try:
                self.server.ep_result(job_id, result)
            except ServerError:
                return 10
            except ServerRejected:
                log.warning('EP 结果被工作台拒收')
            self.pending = None
        try:
            started = time.monotonic()
            job = self.server.ep_claim(20)
        except (ServerError, ServerRejected):
            log.warning('领取 EP 任务失败，稍后重试')
            return 10
        if job:
            self.pending = (job['id'], self.execute(job))
            return 0
        return 3 if time.monotonic() - started < 10 else 0

    def run(self):
        while not self.stop.is_set():
            try:
                delay = self.step()
            except Exception:
                # 不记录 traceback：第三方异常可能含 appkey。继续运行相当于重启工作循环。
                log.error('EP 转发线程出错，正在重新启动')
                delay = 10
            if delay:
                self.stop.wait(delay)


def start(server, cfg):
    if cfg.enabled and cfg.app_key:
        relay = Relay(server, cfg)
        thread = threading.Thread(target=relay.run, name='ep-relay', daemon=True)
        thread.start()
        return relay
    return None
