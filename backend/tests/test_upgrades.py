"""升级申请的权限、旧系统交接和通知都用本地替身测试。"""
import json
from datetime import datetime, timezone
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import auth, db, popo, routing
from app.api import portal, upgrades
from app.main import app
from app.models import Channel, CustomerGroupLink, CustomerProfile, Message, MessageType, Role, Staff, Team, UpgradeRequest


@pytest.fixture
def people(client, monkeypatch):
    monkeypatch.setattr(routing, "ensure_access", lambda *args: None)
    monkeypatch.setattr(popo, "ready", lambda: True)
    sent = []
    monkeypatch.setattr(popo, "send", lambda **kwargs: sent.append(kwargs))
    with db.SessionLocal() as session:
        bi = session.scalar(select(Team).where(Team.name == "BI 组"))
        ed = session.scalar(select(Team).where(Team.name == "中台组"))
        ops = Team(name="BI 运维组", ops_for_team_id=bi.id)
        session.add(ops)
        session.flush()
        users = []
        for name, team in (("支持", bi), ("运维负责人", ops), ("运维组长", ops), ("中台", ed), ("另一支持", bi)):
            member = Staff(name=name, username=name, password_hash=auth.hash_password("password123"),
                           email=name + "@example.com", team_id=team.id, role=Role.SUPPORT)
            session.add(member)
            users.append(member)
        session.flush()
        ops.lead_id = users[2].id
        session.add_all([CustomerGroupLink(channel=Channel.WECOM, group_id="group", customer="客户甲", source="manual"),
                         CustomerProfile(name="客户甲", environments=[{"product": "有数BI", "ops_support": ["运维负责人"],
                                                                         "instances": [{"env": "生产", "version": "LTS_9.24"}, {"env": "POC", "version": "9.1"}]}])])
        session.commit()
        ids = {u.name: u.id for u in users}
    clients = {}
    for name in ids:
        c = TestClient(app)
        assert c.post("/api/auth/login", json={"username": name, "password": "password123"}).status_code == 200
        clients[name] = c
    clients["管理员"] = client
    return clients, ids, sent


@pytest.fixture
def form():
    return {"channel": "wecom", "group_id": "group", "group_name": "客户群", "customer_name": "客户甲",
            "customer_id": 5, "environment": "生产环境", "current_version": "6.0", "target_version": "6.15",
            "detail": "升级修复问题", "customer_quote": "客户要求升级", "expected_time_note": "周六晚上",
            "risk_level": "low", "script_upgrade": "否", "impact_scope": "业务系统",
            "execute_steps": "升级", "rollback_condition": "失败", "rollback_plan": "恢复备份", "verify_method": "检查报表"}


@pytest.fixture
def old(monkeypatch):
    calls = []
    records = {}
    behavior = {"create_error": None, "reject_applicant": False}
    def forward(method, path, query, body, content_type, email):
        payload = json.loads(body) if body else None
        calls.append((method, path, payload, email))
        if path == "ops/changes" and behavior["reject_applicant"] and email.startswith("支持@"):
            raise upgrades.HTTPException(403, "旧系统账号未审批")
        if path == "ops/changes" and behavior["create_error"]:
            return httpx.Response(400, json={"error": behavior["create_error"]})
        if path == "ops/changes":
            records[1] = {**payload, "id": 1, "change_id": "CHG-001", "revision": 4, "status": "draft"}
            return httpx.Response(200, json={"data": records[1], "error": ""})
        if path.endswith("/submit"):
            records[1]["status"] = "scheduled"
            return httpx.Response(200, json={"data": "ok", "error": ""})
        if path.endswith("/progress"):
            records[1].update(progress=payload["progress"], revision=records[1]["revision"] + 1, status="completed")
            return httpx.Response(200, json={"data": "ok", "error": ""})
        return httpx.Response(200, json={"data": records[1], "error": ""})
    monkeypatch.setattr(portal, "_forward", forward)
    return calls, records, behavior


PLAN = {"plan_start_time": "2026-12-13T21:00:00+08:00", "plan_end_time": "2026-12-13T23:00:00+08:00",
        "executors": ["运维负责人"], "time_note": "提前备份"}


def create(client, form):
    result = client.post("/api/upgrades", json=form)
    assert result.status_code == 200, result.text
    return result.json()


def test_access_and_validation(people, form):
    clients, _, _ = people
    assert clients["中台"].get("/api/upgrades/access").json()["allowed"] is False
    assert clients["中台"].get("/api/upgrades").status_code == 403
    assert clients["中台"].post("/api/upgrades/prefill", json={"channel": "wecom", "group_id": "group"}).status_code == 403
    for name in ("管理员", "支持", "运维负责人"):
        assert clients[name].get("/api/upgrades/access").json()["allowed"] is True
    assert clients["管理员"].get("/api/upgrades/access").json()["can_approve"] is False
    for changes in ({"target_version": ""}, {"environment": "开发环境"}, {"risk_level": "high", "risk_control": ""}):
        assert clients["支持"].post("/api/upgrades", json=form | changes).status_code == 422


def test_approver_selection(people, form):
    clients, ids, _ = people
    assert create(clients["支持"], form)["approver_id"] == str(ids["运维负责人"])
    with db.SessionLocal() as session:
        profile = session.get(CustomerProfile, "客户甲")
        profile.environments = [{"product": "有数BI", "ops_support": "中台"}]
        session.commit()
    assert create(clients["支持"], form)["approver_id"] == str(ids["运维组长"])
    with db.SessionLocal() as session:
        ops = session.scalar(select(Team).where(Team.name == "BI 运维组"))
        ops.lead_id = None
        session.commit()
    assert create(clients["支持"], form)["approver_id"] is None


def test_permissions_reject_and_resubmit(people, form):
    clients, _, _ = people
    row = create(clients["支持"], form)
    path = "/api/upgrades/" + row["id"]
    assert clients["支持"].post(path + "/approve", json=PLAN).status_code == 403
    assert clients["管理员"].post(path + "/reject", json={"reason": "补充"}).status_code == 403
    assert clients["另一支持"].put(path, json=form).status_code == 403
    assert clients["另一支持"].post(path + "/withdraw").status_code == 403
    assert clients["运维组长"].post(path + "/reject", json={"reason": "补充"}).json()["status"] == "rejected"
    res = clients["支持"].put(path, json=form | {"detail": "已补充"})
    assert res.json()["status"] == "pending" and res.json()["reject_reason"] is None
    assert "resubmitted" in [e["kind"] for e in res.json()["events"]]


def test_approve_body_and_submit(people, form, old):
    clients, _, _ = people
    calls, _, _ = old
    row = create(clients["支持"], form)
    res = clients["运维组长"].post(f"/api/upgrades/{row['id']}/approve", json=PLAN)
    assert res.status_code == 200, res.text
    assert res.json()["stage"] == "已排期" and res.json()["status"] == "approved"
    method, path, body, email = calls[0]
    assert (method, path, email) == ("POST", "ops/changes", "支持@example.com")
    assert body["executors"] == PLAN["executors"] and body["plan_start_time"].endswith("+08:00")
    assert body["time_note"] == "周六晚上；提前备份" and body["impact_dimensions"] == ["业务系统"]
    assert body["issue"] == f"客户原话：客户要求升级\n来自工作台升级申请 {row['number']}（客户群）"
    assert body["background"] == f"申请人 支持，审批人 运维组长，工作台升级申请 {row['number']}"
    assert calls[1][1] == "ops/changes/1/submit" and calls[1][3] == email


def test_approve_errors_and_fallback(people, form, old):
    clients, _, _ = people
    calls, _, behavior = old
    row = create(clients["支持"], form)
    path = f"/api/upgrades/{row['id']}"
    behavior["create_error"] = "version upgrade requires current and target version"
    res = clients["运维负责人"].post(path + "/approve", json=PLAN)
    assert res.status_code == 502 and behavior["create_error"] in res.text
    pending = clients["支持"].get(path).json()
    assert pending["status"] == "pending" and pending["change_id"] is None
    behavior.update(create_error=None, reject_applicant=True)
    res = clients["运维负责人"].post(path + "/approve", json=PLAN)
    assert res.status_code == 200, res.text
    assert calls[-2][3] == "运维负责人@example.com" and calls[-1][3] == "运维负责人@example.com"
    assert any("改用审批人" in event["text"] for event in res.json()["events"])


def test_sync_and_verify(people, form, old):
    clients, _, sent = people
    calls, records, _ = old
    row = create(clients["支持"], form)
    path = f"/api/upgrades/{row['id']}"
    assert clients["运维负责人"].post(path + "/approve", json=PLAN).status_code == 200
    assert clients["支持"].post(path + "/verify", json={}).status_code == 409
    sent.clear()
    for progress in ("执行中", "待验证"):
        records[1]["progress"] = progress
        records[1]["revision"] += 1
        res = clients["支持"].post(path + "/refresh")
        assert res.json()["stage"] == progress
    assert [x["title"] for x in sent] == ["升级进度：执行中", "升级进度：待验证"]
    rev = records[1]["revision"]
    res = clients["支持"].post(path + "/verify", json={"note": "客户已验证"})
    assert res.status_code == 200, res.text
    assert res.json()["stage"] == "已完成"
    progress_call = next(x for x in calls if x[1].endswith("/progress"))
    assert progress_call[2] == {"revision": rev, "progress": "已完成", "note": "客户已验证"}
    before = len(calls)
    clients["支持"].post(path + "/refresh")
    upgrades.sweep()
    assert len(calls) == before


def test_notifications_failure_and_prefill(people, form, old, monkeypatch):
    clients, _, _ = people
    monkeypatch.setattr(popo, "send", lambda **kwargs: (_ for _ in ()).throw(RuntimeError("发送失败")))
    row = create(clients["支持"], form)
    res = clients["运维负责人"].post(f"/api/upgrades/{row['id']}/approve", json=PLAN)
    assert res.status_code == 200 and any(e["kind"] == "notify_failed" for e in res.json()["events"])
    with db.SessionLocal() as session:
        customer = Message(channel=Channel.WECOM, external_id=str(uuid4()), group_id="group", sender_id="wm" + "a" * 24,
                           sender_name="客户", content="升到 6.15", sent_at=datetime.now(timezone.utc))
        support = Message(channel=Channel.WECOM, external_id=str(uuid4()), group_id="group", sender_id="employee",
                          sender_name="同事", content="内部回复", sent_at=datetime.now(timezone.utc), msg_type=MessageType.TEXT)
        session.add_all([customer, support]); session.commit()
        ids = [str(customer.id), str(support.id)]
    monkeypatch.setattr(upgrades, "get_provider", lambda: (_ for _ in ()).throw(RuntimeError("没配置")))
    res = clients["支持"].post("/api/upgrades/prefill", json={"channel": "wecom", "group_id": "group", "message_ids": ids})
    assert res.status_code == 200 and res.json()["ai_error"]
    assert "升到 6.15" in res.json()["quote"] and "内部回复" not in res.json()["quote"]
    assert res.json()["profile_versions"] == [{"environment": "生产环境", "version": "LTS_9.24"}]


def test_sync_through_completion_and_changed_plan(people, form, old):
    clients, _, sent = people
    calls, records, _ = old
    row = create(clients["支持"], form)
    path = f"/api/upgrades/{row['id']}"
    assert clients["运维负责人"].post(path + "/approve", json=PLAN).status_code == 200
    sent.clear()
    for progress in ("执行中", "待验证", "已完成"):
        records[1]["progress"] = progress
        result = clients["支持"].post(path + "/refresh")
        assert result.json()["stage"] == progress
    assert [n["title"] for n in sent] == ["升级进度：执行中", "升级进度：待验证", "升级进度：已完成"]
    count = len(calls)
    upgrades.sweep()
    assert len(calls) == count


def test_submit_failure_and_sync_error_dedup(people, form, old, monkeypatch):
    clients, _, _ = people
    original = portal._forward
    def failing(method, path, query, body, content_type, email):
        if path.endswith("/submit"):
            return httpx.Response(400, json={"error": "排期失败"})
        if method == "GET":
            return httpx.Response(400, json={"error": "读取失败"})
        return original(method, path, query, body, content_type, email)
    monkeypatch.setattr(portal, "_forward", failing)
    row = create(clients["支持"], form)
    path = f"/api/upgrades/{row['id']}"
    res = clients["运维负责人"].post(path + "/approve", json=PLAN)
    assert res.status_code == 200 and res.json()["status"] == "approved"
    assert any(e["kind"] == "submit_failed" for e in res.json()["events"])
    clients["支持"].post(path + "/refresh")
    res = clients["支持"].post(path + "/refresh").json()
    assert res["sync_error"] == "读取失败"
    assert sum(e["kind"] == "sync_failed" for e in res["events"]) == 1


def test_ops_can_approve_own_and_admin_cannot(people, form, old):
    clients, ids, _ = people
    row = create(clients["运维负责人"], form)
    assert clients["运维负责人"].post(f"/api/upgrades/{row['id']}/approve", json=PLAN).status_code == 200
    with db.SessionLocal() as session:
        admin = session.scalar(select(Staff).where(Staff.username == "lisi"))
        ops = session.get(Staff, ids["运维负责人"])
        admin.team_id = ops.team_id
        session.commit()
    assert clients["管理员"].get("/api/upgrades/access").json()["can_approve"] is False


def test_group_access_is_enforced(client, monkeypatch, form):
    with db.SessionLocal() as session:
        bi = session.scalar(select(Team).where(Team.name == "BI 组"))
        user = Staff(name="无群权限", username="nogroup", password_hash=auth.hash_password("password123"), team_id=bi.id)
        session.add(user)
        session.commit()
    c = TestClient(app)
    assert c.post("/api/auth/login", json={"username": "nogroup", "password": "password123"}).status_code == 200
    assert c.post("/api/upgrades", json=form).status_code == 403
    assert c.post("/api/upgrades/prefill", json={"channel": "wecom", "group_id": "group"}).status_code == 403
    assert c.get("/api/upgrades", params={"channel": "wecom", "group_id": "group", "scope": "all"}).status_code == 403
