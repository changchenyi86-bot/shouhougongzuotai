"""撤回已发出的消息：工作台点撤回 → 发出它的那台发送程序领撤回任务 → 在企业微信里右键撤回 → 回报结果。"""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app import db, send_queue
from app.config import settings
from app.models import (CandidateStatus, KnowledgeCandidate, Message, QaEntry, Role, SendTask, Staff,
                        Suggestion)

TOKEN = "test-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
FEATURES = ["mentions", "recall"]
GROUP = {
    "channel": "wecom",
    "group_id": "wrABC",
    "group_name": "某客户-有数项目群",
    "is_external_group": True,
    "sender_id": "wmAbCdEfGhIjKlMnOpQrStUvWxYz012345",
    "sender_name": "张三",
    "content": "报表导出一直转圈怎么办？",
}


@pytest.fixture()
def sending(client, monkeypatch):
    monkeypatch.setattr(settings, "send_agent_token", TOKEN)
    monkeypatch.setattr(settings, "send_min_interval_seconds", 0)
    return client


def _msg(client, n=1, **kw):
    r = client.post("/api/messages", json={**GROUP, "external_id": f"m{n}",
                                           "sent_at": datetime.now(timezone.utc).isoformat(), **kw})
    assert r.status_code == 201
    items = client.get("/api/inbox", params={"view": "all"}).json()
    return next(i["suggestion"]["id"] for i in items if i["message"]["id"] == r.json()["id"])


def _online(client, agent="pc1", features=FEATURES):
    assert client.post("/api/agent/heartbeat", headers=AUTH, json={"agent_id": agent, "wecom_ready": True}).status_code == 200
    # 发送程序会做什么是领任务时报上来的
    return _claim(client, agent, features)


def _claim(client, agent="pc1", features=FEATURES):
    r = client.post("/api/agent/claim", headers=AUTH, json={"agent_id": agent, "features": features})
    assert r.status_code == 200
    return r.json()


def _sent_reply(client, content="您好，请清理缓存后重试", n=1, **msg):
    """客户问了一句，同事用自动发送回复，发送程序发出了。返回 (建议 id, 发送任务 id)。"""
    sid = _msg(client, n, **msg)
    r = client.post(f"/api/suggestions/{sid}/adopt", json={"send": True, "content": content})
    assert r.status_code == 200, r.text
    task = _claim(client)["task"]
    assert client.post(f"/api/agent/tasks/{task['id']}/result", headers=AUTH,
                       json={"agent_id": "pc1", "ok": True}).json()["status"] == "sent"
    return sid, task["id"]


def _outbox(client, group_id="wrABC"):
    return client.get("/api/conversation", params={"channel": "wecom", "group_id": group_id}).json()["outbox"]


def _sug(client, sid):
    return next(i["suggestion"] for i in client.get("/api/inbox", params={"view": "all"}).json()
                if i["suggestion"] and i["suggestion"]["id"] == sid)


def _recall_result(client, task_id, ok, error=None, recalled=(), agent="pc1"):
    return client.post(f"/api/agent/tasks/{task_id}/recall-result", headers=AUTH,
                       json={"agent_id": agent, "ok": ok, "error": error, "recalled": list(recalled)})


def _shift(task_id, **deltas):
    """把任务上的时间往前挪（模拟过了一会儿）。"""
    with db.SessionLocal() as s:
        task = s.get(SendTask, uuid.UUID(task_id))
        for field, delta in deltas.items():
            setattr(task, field, getattr(task, field) - delta)
        s.commit()


def test_recall_flow_reopens_reply(sending):
    _online(sending)
    sid, tid = _sent_reply(sending)
    out = _outbox(sending)[0]
    assert out["status"] == "sent" and out["recall_status"] is None
    # 外部群：2 分钟内能撤回（按钮比企业微信的时限早几秒关掉）
    until = datetime.fromisoformat(out["recall_until"])
    left = (until - datetime.now(timezone.utc).replace(tzinfo=until.tzinfo)).total_seconds()
    assert 100 < left <= 120

    r = sending.post(f"/api/send-tasks/{tid}/recall")
    assert r.status_code == 200 and r.json()["recall_status"] == "queued" and r.json()["recall_by"] == "李四"
    assert sending.post(f"/api/send-tasks/{tid}/recall").status_code == 409  # 正在撤回，不重复排

    got = _claim(sending)
    assert got["task"] is None and got["recall"]["id"] == tid
    assert got["recall"]["content"] == "您好，请清理缓存后重试" and got["recall"]["group_name"] == "某客户-有数项目群"
    assert got["recall"]["deadline"] and got["recall"]["sent_at"]
    assert _outbox(sending)[0]["recall_status"] == "recalling"
    assert _sug(sending, sid)["status"] == "edited"  # 还没撤回成功，先不动

    r = _recall_result(sending, tid, True, recalled=["文字"])
    assert r.status_code == 200 and r.json()["status"] == "recalled"
    assert _recall_result(sending, tid, True, recalled=["文字"]).status_code == 200  # 重复回报幂等
    out = _outbox(sending)[0]
    assert out["recall_status"] == "recalled" and out["recall_error"] is None
    # 回复撤回了：客户消息回到待回复，不算采纳
    sug = _sug(sending, sid)
    assert sug["status"] == "ready" and sug["send_status"] is None and sug["handled_by"] is None
    assert sug["adoption"] is None
    assert sending.post(f"/api/send-tasks/{tid}/recall").json()["detail"] == "已经撤回了"
    # 可以改了再回复
    r = sending.post(f"/api/suggestions/{sid}/adopt", json={"send": True, "content": "改好的回复"})
    assert r.status_code == 200 and r.json()["suggestion"]["send_status"] == "queued"


def test_recall_rejections(sending):
    _online(sending)
    sid = _msg(sending)
    queued = sending.post(f"/api/suggestions/{sid}/adopt", json={"send": True}).json()
    tid = sending.get("/api/conversation", params={"channel": "wecom", "group_id": "wrABC"}).json()["outbox"][0]["id"]
    r = sending.post(f"/api/send-tasks/{tid}/recall")
    assert r.status_code == 409 and "取消发送" in r.json()["detail"] and queued
    task = _claim(sending)["task"]
    r = sending.post(f"/api/send-tasks/{task['id']}/recall")
    assert r.status_code == 409 and "正在发送" in r.json()["detail"]
    sending.post(f"/api/agent/tasks/{tid}/result", headers=AUTH, json={"agent_id": "pc1", "ok": True})

    # 超过企业微信的时限（按钮比时限早几秒关）
    _shift(tid, claimed_at=timedelta(seconds=115), finished_at=timedelta(seconds=115))
    assert _outbox(sending)[0]["recall_until"] < datetime.now(timezone.utc).isoformat()
    r = sending.post(f"/api/send-tasks/{tid}/recall")
    assert r.status_code == 409 and "已超过" in r.json()["detail"]


def test_old_agent_or_offline_cannot_recall(sending):
    _online(sending, features=["mentions"])  # 旧版发送程序：不会撤回
    _, tid = _sent_reply(sending)
    # _sent_reply 里领任务时报了会撤回；改回旧版
    _claim(sending, features=["mentions"])
    r = sending.post(f"/api/send-tasks/{tid}/recall")
    assert r.status_code == 409 and "旧版本" in r.json()["detail"]
    _claim(sending)
    with db.SessionLocal() as s:
        from app.models import SendAgent

        s.get(SendAgent, "pc1").last_seen -= timedelta(minutes=5)
        s.commit()
    r = sending.post(f"/api/send-tasks/{tid}/recall")
    assert r.status_code == 409 and "不在线" in r.json()["detail"]


def test_internal_group_has_24_hours(sending):
    _online(sending)
    _, tid = _sent_reply(sending, is_external_group=False)
    _shift(tid, claimed_at=timedelta(hours=3), finished_at=timedelta(hours=3))
    assert sending.post(f"/api/send-tasks/{tid}/recall").status_code == 200


def test_recall_goes_only_to_the_agent_that_sent_it_and_jumps_the_queue(sending, monkeypatch):
    _online(sending)
    _online(sending, agent="pc2")
    _, tid = _sent_reply(sending)
    assert sending.post(f"/api/send-tasks/{tid}/recall").status_code == 200
    # 别的号撤不了这个号发的消息
    assert _claim(sending, agent="pc2")["recall"] is None
    # 排着别的发送任务、发送间隔还没到，也先撤回
    monkeypatch.setattr(settings, "send_min_interval_seconds", 60)
    sid2 = _msg(sending, 2, content="还有个问题")
    assert sending.post(f"/api/suggestions/{sid2}/adopt", json={"send": True}).status_code == 200
    got = _claim(sending)
    assert got["recall"]["id"] == tid and got["task"] is None
    assert _claim(sending)["recall"] is None  # 已经领走


def test_recall_expires_when_not_claimed_or_not_reported(sending):
    _online(sending)
    _, tid = _sent_reply(sending)
    assert sending.post(f"/api/send-tasks/{tid}/recall").status_code == 200
    _shift(tid, recall_requested_at=timedelta(seconds=61))
    out = _outbox(sending)[0]
    assert out["recall_status"] == "failed" and "一直没来领" in out["recall_error"]
    # 还在时限内，可以再试一次
    assert sending.post(f"/api/send-tasks/{tid}/recall").status_code == 200
    assert _claim(sending)["recall"]["id"] == tid
    _shift(tid, recall_claimed_at=timedelta(seconds=121))
    out = _outbox(sending)[0]
    assert out["recall_status"] == "failed" and "没有回报" in out["recall_error"]
    # 迟到的真实结果仍然接受
    assert _recall_result(sending, tid, True, recalled=["文字"]).json()["status"] == "recalled"


def test_partial_and_failed_results(sending):
    _online(sending)
    sid, tid = _sent_reply(sending)
    sending.post(f"/api/send-tasks/{tid}/recall")
    _claim(sending)
    r = _recall_result(sending, tid, False, "图片「a.png」没找到，请到企业微信里手动撤回", recalled=[])
    assert r.json()["status"] == "failed"
    assert _sug(sending, sid)["status"] == "edited"  # 没撤回，回复还算发出了
    out = _outbox(sending)[0]
    assert out["recall_status"] == "failed" and "没找到" in out["recall_error"]

    sending.post(f"/api/send-tasks/{tid}/recall")
    _claim(sending)
    r = _recall_result(sending, tid, False, "文字撤回了；图片「a.png」没找到", recalled=["文字"])
    assert r.json()["status"] == "partial"
    assert _sug(sending, sid)["status"] == "ready"  # 回复的文字撤回了


def test_recall_removes_reply_knowledge(sending):
    _online(sending)
    sid, tid = _sent_reply(sending)
    with db.SessionLocal() as s:
        sug = s.get(Suggestion, uuid.UUID(sid))
        # 发出后 AI 已经判断过要不要沉淀（测试里同步执行）；没有就补一条
        if s.scalar(select(KnowledgeCandidate).where(KnowledgeCandidate.suggestion_id == sug.id)) is None:
            s.add(KnowledgeCandidate(suggestion_id=sug.id, status=CandidateStatus.PROPOSED, title="清缓存",
                                     question="导出转圈", answer="清理缓存"))
        if s.scalar(select(QaEntry).where(QaEntry.suggestion_id == sug.id)) is None:
            s.add(QaEntry(source="reply", suggestion_id=sug.id, question="导出转圈", answer="清理缓存",
                          embedding=[0.0] * 1024, model="m"))
        s.commit()
    sending.post(f"/api/send-tasks/{tid}/recall")
    _claim(sending)
    _recall_result(sending, tid, True, recalled=["文字"])
    with db.SessionLocal() as s:
        assert s.scalar(select(KnowledgeCandidate).where(KnowledgeCandidate.suggestion_id == uuid.UUID(sid))) is None
        assert s.scalar(select(QaEntry).where(QaEntry.suggestion_id == uuid.UUID(sid))) is None


def test_only_sender_or_admin_can_recall():
    task = SendTask(created_by="王五")
    assert send_queue.can_recall(Staff(name="王五", role=Role.SUPPORT), task)
    assert send_queue.can_recall(Staff(name="李四", role=Role.ADMIN), task)
    assert not send_queue.can_recall(Staff(name="赵六", role=Role.SUPPORT), task)
    assert not send_queue.can_recall(Staff(name="赵六", role=Role.SUPPORT), SendTask(created_by=None))


def test_archive_recall_record_marks_message(sending):
    from app.channels.wecom.archive import mark_recalled

    _msg(sending)
    with db.SessionLocal() as s:
        assert mark_recalled(s, {"action": "send", "revoke": {"pre_msgid": "m1"}}) is None
        msg = mark_recalled(s, {"action": "recall", "msgtime": 1764496800000, "revoke": {"pre_msgid": "m1"}})
        assert msg is not None and msg.recalled_at is not None
        s.commit()
        assert mark_recalled(s, {"action": "recall", "revoke": {"pre_msgid": "不存在"}}) is None
    items = sending.get("/api/conversation", params={"channel": "wecom", "group_id": "wrABC"}).json()["items"]
    assert items[0]["message"]["recalled_at"]
    with db.SessionLocal() as s:
        assert s.scalar(select(Message.recalled_at).where(Message.external_id == "m1")) is not None
