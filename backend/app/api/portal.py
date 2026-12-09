"""旧运维门户（售后发布中心、客户环境等）在工作台里的入口：工作台重做界面，数据和规则仍由旧系统后台处理。

工作台后台拿专用密钥和当前登录人的邮箱，到旧系统换一张一小时有效的凭证，再以这个人的身份转发请求：
旧系统里的权限、操作人、操作记录都和本人直接登录旧系统一样。凭证按人缓存，快到期或被旧系统拒绝时重换。

只转发已经搬进工作台的那几块（ALLOWED，按方法和完整路径逐条列出）；旧系统自己的登录、账号审批、系统设置不转，
环境里存着服务器账号密码、访问地址的那些接口（NDH、BI 配置、附件、环境明细）也不转。
旧系统后台还留着一些旧页面上从来没有按钮的接口（变更的提交审批、开始、结束、回滚、取消、验证，故障的确认响应和删除，
跟进的验证、转任务、删除，任务的开始，交付明细，指标趋势等）：工作台照旧页面搬，这些同样不转。
"""
import re
import threading
import time
from datetime import datetime

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool

from app.auth import current_staff
from app.config import settings
from app.models import Staff

router = APIRouter(prefix="/api/portal")

# 搬进工作台的部分：售后任务、客户资料（客户、环境、License、版本、项目）、EP 历史工单检索、内部导航、值班排班、BI 运维任务、ED运维任务（含平台缺陷、公共信息、故障与投诉、运维治理、运维团队分析、版本台账、任务类型管理）、运维目标看板、选人用的人员列表
_R, _W = {"GET"}, {"GET", "POST", "PUT", "DELETE"}
ALLOWED: list[tuple[set[str], re.Pattern]] = [(m, re.compile(p)) for m, p in [
    (_R, r"auth/me"),
    (_R, r"users"),
    (_W, r"ops/tasks(/.+)?"),
    # 版本台账（ED版本管理）：客户环境版本、变更历史、待核实的升级任务、版本目录；登记版本变更与核实、归档和恢复环境、登记和编辑版本。
    # 环境只带客户、环境名称、负责人和版本，不含访问地址和账号
    (_R, r"ops/ed-versions(/history|/environments|/pending)?"),
    ({"POST"}, r"ops/ed-versions(/changes)?"),
    ({"PUT"}, r"ops/ed-versions/(\d+|environments/\d+/archive)"),
    (_R, r"customer-envs/(customers|remark-history)"),
    ({"GET", "PUT"}, r"customer-envs/workspace"),
    ({"DELETE"}, r"customer-envs/\d+"),
    (_R, r"customer-env-licenses(/history|/\d+|/\d+/versions)?"),
    ({"POST"}, r"customer-env-licenses/(parse|import/manual)"),
    (_W, r"customers/(tags|project-tags-related)(/\d+)?"),
    (_R, r"customers/maintenance-dynamics/codes"),
    ({"POST"}, r"issues/search(-feedback)?"),  # 工单页的「EP 历史」：检索和结果反馈
    # 内部导航：大家看和收藏；旧系统管理员增删改、排序、传页面截图
    (_R, r"nav-links(/favorites|/\d+/preview)?"),
    ({"PUT", "DELETE"}, r"nav-links/\d+/favorite"),
    ({"GET", "POST"}, r"admin/nav-links"),
    ({"PUT", "DELETE"}, r"admin/nav-links/\d+"),
    ({"POST"}, r"admin/nav-links/reorder"),
    ({"POST", "DELETE"}, r"admin/nav-links/\d+/preview"),
    # 值班排班：大家看值班表、登记自己的请假、换班；排班管理员排班、导入、自动排班、定电话值班
    (_R, r"duty/(range-view|me|phone|phone/list|swap/me)"),
    ({"PUT"}, r"duty/phone(/batch)?"),
    ({"POST"}, r"duty/(leave|swap)"),
    ({"DELETE"}, r"duty/leave/\d+"),
    ({"POST"}, r"duty/swap/\d+/(accept|reject|cancel)"),
    (_R, r"admin/duty/(template|swap/pending)"),
    ({"POST"}, r"admin/duty/(shift|leave|import|auto-schedule)"),
    ({"DELETE"}, r"admin/duty/(shift|leave)/\d+"),
    # BI 运维任务（旧系统叫 BI 变更管理）：任务记录的查看、新建、编辑、更新进度、核实环境版本，排期与版本看板
    (_R, r"ops/changes(/\d+)?"),
    ({"POST"}, r"ops/changes"),
    ({"PUT"}, r"ops/changes/\d+"),
    ({"POST"}, r"ops/changes/\d+/(progress|version-confirmation)"),
    (_R, r"ops/change-schedule"),
    # ED运维任务（含我的待办）：列表、详情、操作记录、新建计划任务、日常填报、编辑、删除、认领、完成、阻塞、解除阻塞、转派；
    # 统计只读，客户备注只读提醒；任务类型管理（看全部类型、新增、编辑、停用启用、删除，旧系统只让任务管理员改）。
    # 按客户带出运维负责人的接口带环境访问地址，不转（负责人由工作台从客户资料算）
    (_R, r"ops/work-tasks(/\d+(/logs)?)?"),
    ({"POST"}, r"ops/work-tasks/(batch|report)"),
    ({"PUT", "DELETE"}, r"ops/work-tasks/\d+"),
    ({"POST"}, r"ops/work-tasks/\d+/(claim|complete|block|unblock|transfer)"),
    (_R, r"ops/work-task-(types|stats)"),
    ({"POST"}, r"ops/work-task-types"),
    ({"PUT", "DELETE"}, r"ops/work-task-types/[a-z][a-z0-9_]{1,63}"),
    (_R, r"customer-envs/remark"),
    # 运维团队分析：团队完成、人员工时与容量、个人逾期明细只读；标记需协调、关联改进任务（可顺带新建一条改进任务）
    (_R, r"ops/work-task-stats/(analytics|effort-trend|member-load|member-overdue-tasks)"),
    ({"PUT"}, r"ops/work-tasks/\d+/(coordination|improvement)"),
    ({"POST"}, r"ops/work-tasks"),
    # 运维治理：治理事项的列表、详情、新建、编辑，可选客户、按客户确认具体环境并建计划任务、批量安排、关联已完成工单、
    # 移除关联、直接登记结果、保存效果、关闭治理；阻塞历史只读。环境只带名称、负责人、版本，不含访问地址和账号
    (_R, r"ops/governance(/\d+|/customers|/\d+/environment-options)?"),
    ({"POST"}, r"ops/governance"),
    ({"PUT"}, r"ops/governance/\d+(/results|/evaluation)?"),
    ({"POST"}, r"ops/governance/\d+/(completed-task-links|assign|confirm-environments|complete)"),
    ({"DELETE"}, r"ops/governance/\d+/task-links"),
    (_R, r"ops/work-tasks/block-history"),
    # 平台缺陷、公共信息（旧系统的团队看板）：看、登记、编辑、追加客户案例、已读回执、通知运维组（旧系统站内提醒），挑关联记录
    (_R, r"ops/team-board(/\d+|/sources|/source)?"),
    ({"POST"}, r"ops/team-board"),
    ({"PUT"}, r"ops/team-board/\d+"),
    ({"POST"}, r"ops/team-board/\d+/(cases|read|notify)"),
    # 故障与投诉（ED 范围的接口，旧系统服务端固定只看 ED）：故障、投诉的列表、统计、详情、登记、编辑；
    # 跟进与方案：列表、详情、按故障取总结、保存总结（可顺带建跟进任务）、关联已有任务。没有删除、确认响应、验证、转任务
    (_R, r"ops/ed-incidents(/metrics|/\d+)?"),
    ({"POST"}, r"ops/ed-incidents"),
    ({"PUT"}, r"ops/ed-incidents/\d+"),
    (_R, r"ops/ed-retrospectives(/\d+|/incident/\d+)?"),
    ({"POST"}, r"ops/ed-retrospectives/(summary|\d+/task)"),
    # 运维目标看板：指标、待跟进清单、趋势和指标明细只读。明细只有事项名、客户、环境类型、负责人、状态和时间，不含授权编号
    (_R, r"ops/ed-dashboard(/details)?"),
]]
REFRESH_BEFORE = 300  # 凭证还剩 5 分钟就换新的
_HOP = {"content-length", "transfer-encoding", "connection", "set-cookie", "content-encoding", "keep-alive"}

_transport: httpx.BaseTransport | None = None  # 测试时换成假的旧系统
_client: httpx.Client | None = None
_lock = threading.Lock()
_tokens: dict[str, tuple[str, float]] = {}  # 邮箱 -> (凭证, 到期时间戳)


def _http() -> httpx.Client:
    global _client
    if _client is None or _transport is not None:
        _client = httpx.Client(base_url=settings.portal_base_url.rstrip("/"), timeout=settings.portal_timeout_seconds,
                               verify=settings.portal_verify_tls, transport=_transport, trust_env=False)
    return _client


def _allowed(method: str, path: str) -> bool:
    return any(method in methods and pattern.fullmatch(path) for methods, pattern in ALLOWED)


def _email(staff: Staff) -> str:
    email = (staff.email or (staff.sso_account.email if staff.sso_account else None) or "").strip()
    if not email:
        raise HTTPException(403, "你的工作台账号没有登记邮箱，对不上旧系统的账号，请管理员在团队设置里补上")
    return email


def _exchange(email: str) -> str:
    try:
        r = _http().post(settings.portal_exchange_url or "/api/auth/workbench/exchange", json={"email": email},
                         headers={"X-Workbench-Key": settings.portal_exchange_key})
    except httpx.HTTPError:
        raise HTTPException(502, "旧系统没有响应，请稍后再试")
    if r.status_code == 404 and "user not found" in r.text:
        raise HTTPException(403, f"旧系统里没有找到你的账号（{email}），请先在旧系统登录一次或联系管理员开通")
    if r.status_code == 403 and "not approved" in r.text:
        raise HTTPException(403, "你在旧系统的账号还没审批通过，请联系旧系统管理员")
    if r.status_code != 200:
        raise HTTPException(502, "工作台和旧系统的连接配置不对，请联系管理员")
    data = r.json().get("data") or {}
    token, exp = data.get("token") or "", data.get("expires_at") or ""
    try:
        expires = datetime.fromisoformat(exp.replace("Z", "+00:00")).timestamp()
    except ValueError:
        expires = time.time() + 1800
    with _lock:
        _tokens[email] = (token, expires)
    return token


def _token(email: str, fresh: bool = False) -> str:
    with _lock:
        cached = _tokens.get(email)
    if not fresh and cached and cached[1] - time.time() > REFRESH_BEFORE:
        return cached[0]
    return _exchange(email)


def forget(email: str | None = None) -> None:
    """清掉缓存的凭证（测试、改配置时用）。"""
    with _lock:
        if email is None:
            _tokens.clear()
        else:
            _tokens.pop(email, None)


def _forward(method: str, path: str, query: str, body: bytes, content_type: str | None, email: str) -> httpx.Response:
    url = f"/api/{path}" + (f"?{query}" if query else "")
    for fresh in (False, True):
        headers = {"Authorization": f"Bearer {_token(email, fresh)}", "Accept": "application/json"}
        if content_type:
            headers["Content-Type"] = content_type
        try:
            r = _http().request(method, url, content=body or None, headers=headers)
        except httpx.HTTPError:
            raise HTTPException(502, "旧系统没有响应，请稍后再试")
        # 凭证被旧系统拒了（改过密码、被禁用、密钥换了）：换一张再试一次
        if r.status_code != 401:
            return r
    # 新换的也被拒：不能原样回 401，否则工作台页面会以为是工作台没登录、把人退回登录页
    raise HTTPException(502, "旧系统不认工作台换来的凭证，请联系管理员检查两边的连接配置")


@router.api_route("/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def portal(path: str, request: Request, staff: Staff = Depends(current_staff)):
    if not settings.portal_base_url or not settings.portal_exchange_key:
        raise HTTPException(503, "工作台还没接上旧系统")
    if not _allowed(request.method, path):
        raise HTTPException(404, "Not Found")
    email = _email(staff)
    body = await request.body()
    r = await run_in_threadpool(_forward, request.method, path, request.url.query, body,
                                request.headers.get("content-type"), email)
    headers = {k: v for k, v in r.headers.items() if k.lower() not in _HOP}
    return Response(content=r.content, status_code=r.status_code, headers=headers)
