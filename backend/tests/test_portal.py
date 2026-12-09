"""旧运维门户转发：按本人换凭证、只转搬进来的几块、凭证缓存与被拒重换、各种对不上的提示。"""

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api import portal
from app.config import settings
from app.main import app


class FakePortal:
    """假的旧系统：认专用密钥换凭证，认凭证返回数据。"""

    def __init__(self):
        self.exchanges: list[str] = []
        self.exchange_hosts: list[str] = []
        self.requests: list[httpx.Request] = []
        self.users = {"lisi@example.com": "approved", "wangwu@example.com": "pending"}
        self.reject_next = False
        self.reject_all = False
        self.seq = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/workbench/exchange":
            self.exchange_hosts.append(request.url.host)
            if request.headers.get("X-Workbench-Key") != "wb-key":
                return httpx.Response(401, json={"data": None, "error": "unauthorized"})
            email = json.loads(request.content)["email"]
            self.exchanges.append(email)
            state = self.users.get(email)
            if state is None:
                return httpx.Response(404, json={"data": None, "error": "user not found"})
            if state != "approved":
                return httpx.Response(403, json={"data": None, "error": "user not approved"})
            self.seq += 1
            return httpx.Response(200, json={"data": {"token": f"tok-{email}-{self.seq}",
                                                      "expires_at": "2099-01-01T00:00:00Z", "user": {"email": email}}})
        self.requests.append(request)
        auth = request.headers.get("Authorization", "")
        if not auth.startswith("Bearer tok-") or self.reject_next or self.reject_all:
            self.reject_next = False
            return httpx.Response(401, json={"data": None, "error": "unauthorized"})
        return httpx.Response(200, json={"data": {"path": request.url.path, "query": request.url.query.decode(),
                                                  "body": request.content.decode(), "auth": auth}},
                              headers={"Set-Cookie": "auth_token=x", "X-Request-Id": "r1"})


@pytest.fixture()
def fake(monkeypatch):
    f = FakePortal()
    monkeypatch.setattr(portal, "_transport", httpx.MockTransport(f.handler))
    monkeypatch.setattr(settings, "portal_base_url", "http://portal.test")
    monkeypatch.setattr(settings, "portal_exchange_key", "wb-key")
    portal.forget()
    yield f
    portal.forget()


def _set_email(client, email):
    sid = client.get("/api/auth/me").json()["id"]
    r = client.patch(f"/api/staff/{sid}", json={"email": email})
    assert r.status_code == 200, r.text


def test_not_configured(client, monkeypatch):
    monkeypatch.setattr(settings, "portal_base_url", "")
    assert client.get("/api/portal/ops/tasks").status_code == 503


def test_login_required(fake):
    assert TestClient(app).get("/api/portal/ops/tasks").status_code == 401


def test_forwards_as_the_person(client, fake):
    _set_email(client, "lisi@example.com")
    r = client.get("/api/portal/ops/tasks?scope=mine&page=1")
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["path"] == "/api/ops/tasks" and data["query"] == "scope=mine&page=1"
    assert data["auth"] == "Bearer tok-lisi@example.com-1"
    assert "set-cookie" not in {k.lower() for k in r.headers}  # 旧系统的登录 Cookie 不带给浏览器
    # 写操作带上请求体
    r = client.put("/api/portal/ops/tasks/3/claim", json={"note": "我来"})
    assert r.status_code == 200 and r.json()["data"]["body"] == '{"note":"我来"}'
    # 凭证按人缓存：两次请求只换了一次
    assert fake.exchanges == ["lisi@example.com"]


def test_only_merged_parts(client, fake):
    _set_email(client, "lisi@example.com")
    for path in ("admin/users", "auth/login", "auth/workbench/exchange", "admin/settings", "tasksx",
                 # 存着服务器账号密码、访问地址的环境接口一律不转
                 "customer-envs/3/ndh", "customer-envs/3/bi", "customer-envs/ndh/files/2/download",
                 "customer-envs/bi/files/2/download", "customer-envs/customers/3/details", "customer-envs", "customers/3",
                 "customers"):
        assert client.get(f"/api/portal/{path}").status_code == 404, path
    # 方法也要对得上：只读的不让改，只能删的不让读
    assert client.post("/api/portal/users", json={}).status_code == 404
    assert client.get("/api/portal/customer-envs/3").status_code == 404
    assert client.put("/api/portal/customer-envs/3", json={}).status_code == 404
    assert client.post("/api/portal/customer-envs/ndh/instances/1/hardware", json={}).status_code == 404
    assert fake.requests == []
    for path in ("auth/me", "customer-envs/customers", "customer-envs/workspace", "customers/tags", "users",
                 "ops/ed-versions", "ops/ed-versions/history", "customer-env-licenses/history", "ops/tasks/3/logs"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    assert client.put("/api/portal/customer-envs/workspace", json={}).status_code == 200
    assert client.delete("/api/portal/customer-envs/3").status_code == 200
    assert client.post("/api/portal/customer-env-licenses/import/manual", json={}).status_code == 200
    assert client.put("/api/portal/customers/project-tags-related/4", json={}).status_code == 200
    assert client.post("/api/portal/issues/search", json={"query": "权限"}).status_code == 200
    assert client.post("/api/portal/issues/search-feedback", json={}).status_code == 200
    # 内部导航：看、收藏、管理员维护；旧系统别的管理接口照样不转
    for path in ("nav-links", "nav-links/favorites", "nav-links/3/preview", "admin/nav-links"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    assert client.put("/api/portal/nav-links/3/favorite").status_code == 200
    assert client.delete("/api/portal/nav-links/3/favorite").status_code == 200
    assert client.post("/api/portal/admin/nav-links", json={}).status_code == 200
    assert client.put("/api/portal/admin/nav-links/3", json={}).status_code == 200
    assert client.post("/api/portal/admin/nav-links/reorder", json={}).status_code == 200
    assert client.post("/api/portal/admin/nav-links/3/preview", content=b"x").status_code == 200
    assert client.get("/api/portal/admin/nav-links/3").status_code == 404
    assert client.get("/api/portal/admin/settings").status_code == 404
    # 值班排班
    for path in ("duty/range-view", "duty/me", "duty/phone", "duty/phone/list", "duty/swap/me", "admin/duty/template", "admin/duty/swap/pending"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    assert client.put("/api/portal/duty/phone/batch", json={}).status_code == 200
    for path in ("duty/leave", "duty/swap", "duty/swap/5/accept", "admin/duty/shift", "admin/duty/auto-schedule", "admin/duty/import"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 200, path
    assert client.delete("/api/portal/admin/duty/shift/5").status_code == 200
    assert client.delete("/api/portal/duty/leave/5").status_code == 200
    assert client.get("/api/portal/duty-calendar").status_code == 404
    assert client.post("/api/portal/duty/swap/5/approve").status_code == 404
    # BI 运维任务：看、新建、编辑、更新进度、核实版本；提交审批、开始、结束、回滚这些流程接口旧页面上没有按钮（回滚是进度里的一个选项），
    # 不转；旧系统没有删除变更的接口；升级统计只有旧的售后总览页在用
    for path in ("ops/changes", "ops/changes/7", "ops/change-schedule"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    assert client.post("/api/portal/ops/changes", json={}).status_code == 200
    assert client.put("/api/portal/ops/changes/7", json={}).status_code == 200
    for path in ("ops/changes/7/progress", "ops/changes/7/version-confirmation"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 200, path
    for path in ("ops/changes/7/submit", "ops/changes/7/rollback", "ops/changes/7/finish"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 404, path
    assert client.delete("/api/portal/ops/changes/7").status_code == 404
    assert client.get("/api/portal/ops/changes/upgrade-stats").status_code == 404
    # ED运维任务：看、新建计划任务、日常填报、编辑、删除、认领、完成、阻塞、解除阻塞、转派；类型、统计、客户备注只读
    for path in ("ops/work-tasks", "ops/work-tasks/9", "ops/work-tasks/9/logs", "ops/work-task-types", "ops/work-task-stats",
                 "ops/ed-versions/environments", "customer-envs/remark"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    for path in ("ops/work-tasks/batch", "ops/work-tasks/report", "ops/work-tasks/9/claim", "ops/work-tasks/9/complete",
                 "ops/work-tasks/9/block", "ops/work-tasks/9/unblock", "ops/work-tasks/9/transfer"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 200, path
    assert client.put("/api/portal/ops/work-tasks/9", json={}).status_code == 200
    assert client.delete("/api/portal/ops/work-tasks/9").status_code == 200
    # 运维团队分析：团队完成、人员工时与容量、个人逾期明细只读；标记需协调、关联改进任务、新建一条改进任务
    for path in ("ops/work-task-stats/analytics", "ops/work-task-stats/effort-trend", "ops/work-task-stats/member-load",
                 "ops/work-task-stats/member-overdue-tasks"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    for path in ("ops/work-tasks/9/coordination", "ops/work-tasks/9/improvement"):
        assert client.put(f"/api/portal/{path}", json={}).status_code == 200, path
    assert client.post("/api/portal/ops/work-tasks", json={}).status_code == 200
    # 任务类型管理：新增、编辑（含停用启用）、删除
    assert client.post("/api/portal/ops/work-task-types", json={}).status_code == 200
    assert client.put("/api/portal/ops/work-task-types/cluster_inspection", json={}).status_code == 200
    assert client.delete("/api/portal/ops/work-task-types/cluster_inspection").status_code == 200
    # 按客户带出运维负责人的接口带环境访问地址；交付明细、开始旧系统页面上没有入口，不转；统计只能看
    for path in ("ops/work-tasks/customer-ops-owners", "ops/work-task-stats/delivery-tasks"):
        assert client.get(f"/api/portal/{path}").status_code == 404, path
    for path in ("ops/work-tasks/9/start", "ops/work-task-types/cluster_inspection", "ops/work-task-stats/analytics"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 404, path
    for path in ("ops/work-tasks/9/coordinate", "ops/work-task-types", "ops/work-task-types/Upgrade", "ops/work-tasks/coordination"):
        assert client.put(f"/api/portal/{path}", json={}).status_code == 404, path
    assert client.delete("/api/portal/ops/work-task-types").status_code == 404
    assert client.put("/api/portal/customer-envs/remark", json={}).status_code == 404
    # 运维治理：列表、详情、可选客户、具体环境、新建、编辑、确认环境建计划、批量安排、关联已完成工单、移除关联、登记结果、
    # 保存效果、关闭；阻塞历史只读。按环境列全部客户、按编号直接挂任务旧页面上没有入口，旧系统也没有删除治理事项的接口，都不转
    for path in ("ops/governance", "ops/governance/4", "ops/governance/customers", "ops/governance/4/environment-options",
                 "ops/work-tasks/block-history"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    for path in ("ops/governance", "ops/governance/4/completed-task-links", "ops/governance/4/assign",
                 "ops/governance/4/confirm-environments", "ops/governance/4/complete"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 200, path
    for path in ("ops/governance/4", "ops/governance/4/results", "ops/governance/4/evaluation"):
        assert client.put(f"/api/portal/{path}", json={}).status_code == 200, path
    assert client.request("DELETE", "/api/portal/ops/governance/4/task-links", json={}).status_code == 200
    assert client.get("/api/portal/ops/governance/environments").status_code == 404
    assert client.get("/api/portal/ops/governance/4/logs").status_code == 404
    for path in ("ops/governance/4/task-links", "ops/governance/customers", "ops/governance/4"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 404, path
    assert client.delete("/api/portal/ops/governance/4").status_code == 404
    assert client.put("/api/portal/ops/governance", json={}).status_code == 404
    # 平台缺陷、公共信息：看、登记、编辑、追加案例、已读、通知运维组、挑关联记录；没有删除，别的路径不转
    for path in ("ops/team-board", "ops/team-board/12", "ops/team-board/sources", "ops/team-board/source"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    for path in ("ops/team-board", "ops/team-board/12/cases", "ops/team-board/12/read", "ops/team-board/12/notify"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 200, path
    assert client.put("/api/portal/ops/team-board/12", json={}).status_code == 200
    assert client.delete("/api/portal/ops/team-board/12").status_code == 404
    assert client.put("/api/portal/ops/team-board", json={}).status_code == 404
    assert client.get("/api/portal/ops/team-board/12/cases").status_code == 404
    assert client.post("/api/portal/ops/team-board/12/archive", json={}).status_code == 404
    # 故障与投诉、跟进与方案：只走 ED 范围的接口；删除、确认响应、验证、转任务旧页面上没有按钮（只在旧系统已停用的复盘页里），
    # 不转；通用的 ops/incidents 也不转
    for path in ("ops/ed-incidents", "ops/ed-incidents/metrics", "ops/ed-incidents/3", "ops/ed-retrospectives", "ops/ed-retrospectives/7", "ops/ed-retrospectives/incident/3"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    for path in ("ops/ed-incidents", "ops/ed-retrospectives/summary", "ops/ed-retrospectives/7/task"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 200, path
    assert client.put("/api/portal/ops/ed-incidents/3", json={}).status_code == 200
    assert client.delete("/api/portal/ops/ed-incidents/3").status_code == 404
    assert client.delete("/api/portal/ops/ed-retrospectives/7").status_code == 404
    for path in ("ops/ed-incidents/3/acknowledge", "ops/ed-retrospectives", "ops/ed-retrospectives/7/verify", "ops/ed-retrospectives/7/governance", "ops/ed-retrospectives/7/to-task"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 404, path
    assert client.put("/api/portal/ops/ed-retrospectives/7", json={}).status_code == 404
    assert client.get("/api/portal/ops/incidents").status_code == 404
    assert client.get("/api/portal/ops/ed-retrospectives/stats").status_code == 404
    # 版本台账：客户环境版本、变更历史、待核实任务、版本目录都能看；登记变更与核实、归档恢复环境、登记和编辑版本；环境和版本不能删
    for path in ("ops/ed-versions", "ops/ed-versions/environments", "ops/ed-versions/history", "ops/ed-versions/pending"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    for path in ("ops/ed-versions", "ops/ed-versions/changes"):
        assert client.post(f"/api/portal/{path}", json={}).status_code == 200, path
    for path in ("ops/ed-versions/5", "ops/ed-versions/environments/301/archive"):
        assert client.put(f"/api/portal/{path}", json={}).status_code == 200, path
    for path in ("ops/ed-versions/5", "ops/ed-versions/environments/301"):
        assert client.delete(f"/api/portal/{path}").status_code == 404, path
    assert client.put("/api/portal/ops/ed-versions/environments/301", json={}).status_code == 404
    assert client.post("/api/portal/ops/ed-versions/history", json={}).status_code == 404
    # 运维目标看板：看板和指标明细只读；指标趋势旧看板没用到，旧系统也没有写看板的接口，不转
    for path in ("ops/ed-dashboard", "ops/ed-dashboard/details"):
        assert client.get(f"/api/portal/{path}").status_code == 200, path
    assert client.post("/api/portal/ops/ed-dashboard", json={}).status_code == 404
    assert client.get("/api/portal/ops/kpi/trend").status_code == 404
    # 检索索引的状态和重建是旧系统管理员的事，不转
    assert client.get("/api/portal/issues/search/status").status_code == 404
    assert client.get("/api/portal/issues/search").status_code == 404


def test_rejected_token_is_renewed_once(client, fake):
    _set_email(client, "lisi@example.com")
    assert client.get("/api/portal/ops/tasks").status_code == 200
    fake.reject_next = True  # 比如在旧系统改了密码，缓存的凭证作废
    r = client.get("/api/portal/ops/tasks")
    assert r.status_code == 200 and r.json()["data"]["auth"].endswith("-2")
    assert fake.exchanges == ["lisi@example.com", "lisi@example.com"]
    # 新换的也被拒：报连接问题，不能回 401（工作台会当成没登录把人踢回登录页）
    fake.reject_all = True
    r = client.get("/api/portal/ops/tasks")
    assert r.status_code == 502 and "凭证" in r.json()["detail"]


def test_people_who_do_not_match(client, fake):
    assert client.get("/api/portal/ops/tasks").status_code == 403  # 工作台账号没有邮箱
    _set_email(client, "nobody@example.com")
    r = client.get("/api/portal/ops/tasks")
    assert r.status_code == 403 and "没有找到你的账号" in r.json()["detail"]
    _set_email(client, "wangwu@example.com")
    r = client.get("/api/portal/ops/tasks")
    assert r.status_code == 403 and "审批" in r.json()["detail"]


def test_wrong_key(client, fake, monkeypatch):
    monkeypatch.setattr(settings, "portal_exchange_key", "other")
    _set_email(client, "lisi@example.com")
    assert client.get("/api/portal/ops/tasks").status_code == 502


def test_exchange_through_separate_service(client, fake, monkeypatch):
    # 旧系统还没合入换凭证接口时，由旁边单独的小服务换；其它请求照旧发给旧系统
    monkeypatch.setattr(settings, "portal_exchange_url", "http://exchange.test/api/auth/workbench/exchange")
    _set_email(client, "lisi@example.com")
    r = client.get("/api/portal/ops/tasks")
    assert r.status_code == 200, r.text
    assert fake.exchange_hosts == ["exchange.test"] and fake.requests[-1].url.host == "portal.test"


def test_exchange_refused_by_source_allowlist(client, fake, monkeypatch):
    # 小服务不认来源地址时回 403 forbidden：是连接配置问题，不能告诉人“账号没审批”
    real = fake.handler
    monkeypatch.setattr(portal, "_transport", httpx.MockTransport(
        lambda req: httpx.Response(403, json={"data": None, "error": "forbidden"})
        if req.url.path == "/api/auth/workbench/exchange" else real(req)))
    _set_email(client, "lisi@example.com")
    r = client.get("/api/portal/ops/tasks")
    assert r.status_code == 502 and "连接配置" in r.json()["detail"]
