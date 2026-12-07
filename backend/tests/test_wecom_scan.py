"""发送电脑上的企业微信要扫码：发送程序传画面、管理员在工作台看二维码、点「刷新二维码」等，泡泡马上提醒。"""

import base64
import io
from datetime import datetime, timedelta, timezone

import pytest

from app import db, monitor, popo, wecom_scan
from app.config import settings
from app.models import SendAgent

TOKEN = "test-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
AGENT = "客服电脑2"
ME = "yiyongjie@corp.netease.com"


def png(width=60, height=40) -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture()
def scan(client, monkeypatch):
    monkeypatch.setattr(settings, "send_agent_token", TOKEN)
    wecom_scan.reset()
    yield client
    wecom_scan.reset()


def online(client, ready=True, features=("mentions", "recall", "quote", "single_chat", "scan")):
    r = client.post("/api/agent/heartbeat", headers=AUTH, json={"agent_id": AGENT, "wecom_ready": ready,
                                                                "detail": None if ready else "企业微信要扫码登录",
                                                                "version": "0.9.0"})
    assert r.status_code == 200
    client.post("/api/agent/claim", headers=AUTH, json={"agent_id": AGENT, "features": list(features)})
    with db.SessionLocal() as session:
        row = session.get(SendAgent, AGENT)
        row.account_name = "平台-小数"
        session.commit()
    return r.json()


def upload(client, kind="login", seq=1, image=None, **kw):
    data = image if image is not None else png()
    body = {"agent_id": AGENT, "kind": kind, "note": "企业微信要扫码登录", "seq": seq,
            "image": base64.b64encode(data).decode() if data else None, "width": 60, "height": 40,
            "qr": [10, 5, 40, 35], **kw}
    return client.post("/api/agent/scan", headers=AUTH, json=body)


def agent_row(client):
    return next(a for a in client.get("/api/send/agents").json() if a["agent_id"] == AGENT)


def test_upload_show_and_clear(scan):
    online(scan, ready=False)
    assert agent_row(scan)["scan"] is None and agent_row(scan)["can_scan"]
    assert upload(scan).status_code == 200
    row = agent_row(scan)
    assert row["scan"]["kind"] == "login" and row["scan"]["seq"] == 1 and row["scan"]["has_image"]
    assert row["scan"]["qr"] == [10, 5, 40, 35]
    assert row["scan"]["expires_at"] is None
    upload(scan, kind="verify", expires_in=280)
    left = (datetime.fromisoformat(agent_row(scan)["scan"]["expires_at"]) - datetime.now(timezone.utc)).total_seconds()
    assert 270 < left <= 280
    upload(scan)
    # 顶部状态也带上（谁都能看到要扫码，画面只有管理员能看）
    status = scan.get("/api/send/status").json()
    assert status["agents"][0]["scan"]["kind"] == "login"
    r = scan.get(f"/api/send/agents/{AGENT}/scan/image")
    assert r.status_code == 200 and r.content == png() and r.headers["content-type"] == "image/png"
    assert "no-store" in r.headers["cache-control"]
    since = row["scan"]["since"]
    # 换了画面（二维码刷新了）：编号变，开始时间不变
    assert upload(scan, seq=2).status_code == 200
    assert agent_row(scan)["scan"]["seq"] == 2 and agent_row(scan)["scan"]["since"] == since
    # 扫完登录上了：马上清掉
    assert scan.post("/api/agent/scan", headers=AUTH, json={"agent_id": AGENT, "kind": "none"}).status_code == 200
    assert agent_row(scan)["scan"] is None
    assert scan.get(f"/api/send/agents/{AGENT}/scan/image").status_code == 404


def test_upload_rejects_bad_image_and_needs_token(scan):
    online(scan, ready=False)
    assert upload(scan, image=b"GIF89a....").status_code == 422
    bad = {"agent_id": AGENT, "kind": "login", "image": "@@@not-base64@@@", "seq": 1}
    assert scan.post("/api/agent/scan", headers=AUTH, json=bad).status_code == 422
    assert scan.post("/api/agent/scan", json={"agent_id": AGENT, "kind": "none"}).status_code == 401
    # 企业微信没运行：没有画面也行
    assert upload(scan, kind="not_running", image=b"").status_code == 200
    assert agent_row(scan)["scan"]["kind"] == "not_running" and not agent_row(scan)["scan"]["has_image"]


def test_stale_scan_is_dropped(scan, monkeypatch):
    online(scan, ready=False)
    upload(scan)
    import time as time_mod

    later = time_mod.monotonic() + wecom_scan.STALE_SECONDS + 1
    monkeypatch.setattr(wecom_scan.time, "monotonic", lambda: later)
    assert agent_row(scan)["scan"] is None
    assert scan.get(f"/api/send/agents/{AGENT}/scan/image").status_code == 404


def test_offline_agent_hides_scan(scan):
    online(scan, ready=False)
    upload(scan)
    with db.SessionLocal() as session:
        session.get(SendAgent, AGENT).last_seen = datetime.now(timezone.utc) - timedelta(minutes=10)
        session.commit()
    assert agent_row(scan)["scan"] is None
    assert scan.get(f"/api/send/agents/{AGENT}/scan/image").status_code == 404


def test_commands_go_out_with_heartbeat(scan):
    online(scan, ready=False)
    upload(scan, seq=7)
    assert scan.post(f"/api/send/agents/{AGENT}/scan/refresh").json() == {"queued": True}
    scan.post(f"/api/send/agents/{AGENT}/scan/refresh")  # 连点两次只刷一次
    assert scan.post(f"/api/send/agents/{AGENT}/scan/click", json={"seq": 7, "x": 30, "y": 20}).status_code == 200
    # 点旧画面、点到画面外面：不排
    assert scan.post(f"/api/send/agents/{AGENT}/scan/click", json={"seq": 6, "x": 30, "y": 20}).status_code == 409
    assert scan.post(f"/api/send/agents/{AGENT}/scan/click", json={"seq": 7, "x": 60, "y": 20}).status_code == 422
    assert scan.post(f"/api/send/agents/{AGENT}/scan/open").status_code == 200
    commands = online(scan, ready=False)["commands"]
    assert [c["type"] for c in commands] == ["refresh", "click", "open"]
    click = commands[1]
    assert (click["seq"], click["x"], click["y"]) == (7, 30, 20) and click["by"] == "李四"
    assert online(scan, ready=False)["commands"] == []  # 领走就没了


def test_commands_need_new_online_agent(scan):
    online(scan, ready=False, features=("mentions", "recall"))  # 旧版发送程序不会照做
    r = scan.post(f"/api/send/agents/{AGENT}/scan/refresh")
    assert r.status_code == 409 and "版本太旧" in r.json()["detail"]
    assert scan.post("/api/send/agents/没有这台/scan/refresh").status_code == 404


def test_scan_image_and_commands_are_admin_only(scan):
    online(scan, ready=False)
    upload(scan)
    teams = {t["name"]: t["id"] for t in scan.get("/api/teams").json()}
    r = scan.post("/api/staff", json={"name": "王五", "username": "wangwu", "password": "secret-123",
                                      "role": "support", "team_id": next(iter(teams.values()))})
    assert r.status_code in (200, 201), r.text
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as other:
        assert other.post("/api/auth/login", json={"username": "wangwu", "password": "secret-123"}).status_code == 200
        assert other.get(f"/api/send/agents/{AGENT}/scan/image").status_code == 403
        assert other.post(f"/api/send/agents/{AGENT}/scan/refresh").status_code == 403
        assert other.post(f"/api/send/agents/{AGENT}/scan/click", json={"seq": 1, "x": 1, "y": 1}).status_code == 403
        assert other.post(f"/api/send/agents/{AGENT}/scan/open").status_code == 403
        # 要扫码这件事同事也看得到（顶部状态），画面看不到
        assert other.get("/api/send/status").json()["agents"][0]["scan"]["kind"] == "login"


class Clock:
    def __init__(self):
        self.base = datetime.now(timezone.utc)
        self.offset = timedelta()

    def __call__(self):
        return self.base + self.offset

    def skip(self, **kw):
        self.offset += timedelta(**kw)


def test_needs_scan_alerts_right_away_with_link_to_qr(scan, monkeypatch):
    clock = Clock()
    monkeypatch.setattr(monitor, "now", clock)
    sent = []
    monkeypatch.setattr(popo, "ready", lambda: True)
    monkeypatch.setattr(popo, "send", lambda receiver, **kw: sent.append({"to": receiver, **kw}) or "m")
    monkeypatch.setattr(settings, "monitor_receivers", ME)
    monkeypatch.setattr(settings, "sso_redirect_uri", "https://help-analysis.163yun.com/api/auth/sso/callback")
    monkeypatch.setattr(monitor, "_beats", {})
    online(scan, ready=False)
    upload(scan)
    notices = monitor.run_once()  # 不等 5 分钟
    assert [n.kind for n in notices] == ["problem"]
    card = sent[0]
    assert card["to"] == ME and "平台-小数" in card["title"]
    assert "要扫码登录" in card["body"] and "平台-小数" in card["body"]
    assert card["url"] == "https://help-analysis.163yun.com/#team/scan/%E5%AE%A2%E6%9C%8D%E7%94%B5%E8%84%912"
    assert card["link_text"] == "打开工作台扫码"
    assert "base64" not in str(card) and "iVBOR" not in str(card)  # 二维码图本身不进泡泡
    # 卡片底部不写「持续 5 分钟以上才报」（12-07 用户看了以为要等 5 分钟）
    assert "马上报" in card["footer"] and "持续" not in card["footer"]
    # 扫完：恢复通知照常，按钮回到告警页
    scan.post("/api/agent/scan", headers=AUTH, json={"agent_id": AGENT, "kind": "none"})
    online(scan, ready=True)
    clock.skip(minutes=1)
    assert [n.kind for n in monitor.run_once()] == ["recovery"]
    assert sent[-1]["url"].endswith("#team/alerts")


def test_not_running_waits_like_other_problems(scan, monkeypatch):
    """企业微信没运行（发送程序会自动重新打开）：照「没就绪」的规矩，持续几分钟才报。"""
    clock = Clock()
    monkeypatch.setattr(monitor, "now", clock)
    sent = []
    monkeypatch.setattr(popo, "ready", lambda: True)
    monkeypatch.setattr(popo, "send", lambda receiver, **kw: sent.append(kw) or "m")
    monkeypatch.setattr(settings, "monitor_receivers", ME)
    monkeypatch.setattr(monitor, "_beats", {})
    online(scan, ready=False)
    upload(scan, kind="not_running", image=b"")
    assert monitor.run_once() == [] and sent == []


def staff(client, name, username, email=None, role="support"):
    teams = {t["name"]: t["id"] for t in client.get("/api/teams").json()}
    body = {"name": name, "username": username, "password": "secret-123", "role": role,
            "team_id": next(iter(teams.values()))}
    if email:
        body["email"] = email
    r = client.post("/api/staff", json=body)
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def test_named_by_account_and_holder_can_scan(scan):
    """12-07 用户要求：发送电脑用登录的企业微信号的名字；号的手机持有人也能看这台的二维码、扫码。"""
    online(scan, ready=False)
    upload(scan)
    row = agent_row(scan)
    assert row["label"] == "平台-小数" and row["holder_id"] is None
    wang = staff(scan, "王五", "wangwu", "wangwu@corp.netease.com")
    zhao = staff(scan, "赵六", "zhaoliu")
    r = scan.patch(f"/api/send/agents/{AGENT}", json={"holder_id": wang})
    assert r.status_code == 200 and r.json()["holder_id"] == wang and r.json()["holder_name"] == "王五"
    assert scan.patch(f"/api/send/agents/{AGENT}", json={"holder_id": "00000000-0000-0000-0000-000000000000"}).status_code == 422
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as holder, TestClient(app) as other:
        assert holder.post("/api/auth/login", json={"username": "wangwu", "password": "secret-123"}).status_code == 200
        assert other.post("/api/auth/login", json={"username": "zhaoliu", "password": "secret-123"}).status_code == 200
        assert holder.get(f"/api/send/agents/{AGENT}/scan/image").status_code == 200
        assert holder.post(f"/api/send/agents/{AGENT}/scan/refresh").status_code == 200
        assert holder.post(f"/api/send/agents/{AGENT}/scan/open").status_code == 200
        assert other.get(f"/api/send/agents/{AGENT}/scan/image").status_code == 403
        assert other.post(f"/api/send/agents/{AGENT}/scan/refresh").status_code == 403
        assert holder.patch(f"/api/send/agents/{AGENT}", json={"holder_id": zhao}).status_code == 403  # 只有管理员能改持有人
    # 清掉持有人
    assert scan.patch(f"/api/send/agents/{AGENT}", json={"holder_id": None}).json()["holder_id"] is None


def test_scan_alert_also_goes_to_holder(scan, monkeypatch):
    clock = Clock()
    monkeypatch.setattr(monitor, "now", clock)
    sent = []
    monkeypatch.setattr(popo, "ready", lambda: True)
    monkeypatch.setattr(popo, "send", lambda receiver, **kw: sent.append({"to": receiver, **kw}) or "m")
    monkeypatch.setattr(settings, "monitor_receivers", ME)
    monkeypatch.setattr(settings, "sso_redirect_uri", "https://help-analysis.163yun.com/api/auth/sso/callback")
    monkeypatch.setattr(monitor, "_beats", {})
    online(scan, ready=False)
    wang = staff(scan, "王五", "wangwu", "wangwu@corp.netease.com")
    scan.patch(f"/api/send/agents/{AGENT}", json={"holder_id": wang})
    upload(scan, kind="verify")
    assert [n.kind for n in monitor.run_once()] == ["problem"]
    assert [c["to"] for c in sent] == [ME, "wangwu@corp.netease.com"]  # 我收全部，持有人收他这台的
    mine = sent[1]
    assert "平台-小数" in mine["title"] and "扫码验证" in mine["body"] and mine["link_text"] == "打开工作台扫码"
    assert mine["url"].endswith("#team/scan/%E5%AE%A2%E6%9C%8D%E7%94%B5%E8%84%912")
    # 扫完：两边都说恢复了
    scan.post("/api/agent/scan", headers=AUTH, json={"agent_id": AGENT, "kind": "none"})
    online(scan, ready=True)
    clock.skip(minutes=1)
    assert [n.kind for n in monitor.run_once()] == ["recovery"]
    assert [c["to"] for c in sent[2:]] == [ME, "wangwu@corp.netease.com"] and "已恢复" in sent[3]["title"]
    # 离线这类不是扫码的问题，不发给持有人
    sent.clear()
    with db.SessionLocal() as session:
        session.get(SendAgent, AGENT).last_seen = datetime.now(timezone.utc) - timedelta(minutes=30)
        session.commit()
    clock.skip(minutes=30)
    monitor.run_once()
    assert sent and all(c["to"] == ME for c in sent)


def test_holder_who_is_already_a_receiver_gets_one_card(scan, monkeypatch):
    clock = Clock()
    monkeypatch.setattr(monitor, "now", clock)
    sent = []
    monkeypatch.setattr(popo, "ready", lambda: True)
    monkeypatch.setattr(popo, "send", lambda receiver, **kw: sent.append({"to": receiver, **kw}) or "m")
    monkeypatch.setattr(settings, "monitor_receivers", ME)
    monkeypatch.setattr(monitor, "_beats", {})
    online(scan, ready=False)
    me = staff(scan, "易永洁", "yiyongjie", ME)
    scan.patch(f"/api/send/agents/{AGENT}", json={"holder_id": me})
    upload(scan, kind="verify")
    monitor.run_once()
    assert [c["to"] for c in sent] == [ME]
