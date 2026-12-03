"""引用回复：工作台选一条群消息引用，各渠道能做真引用就做，做不到在回复开头写明引用的话。"""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app import db, quotes, send_queue
from app.config import settings
from app.models import Channel, Message, MessageType, SendTask

TOKEN = "test-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
GROUP = {
    "channel": "wecom", "group_id": "wrABC", "group_name": "某客户-有数项目群", "is_external_group": True,
    "sender_id": "wmAbCdEfGhIjKlMnOpQrStUvWxYz012345", "sender_name": "张三",
}


@pytest.fixture()
def sending(client, monkeypatch):
    monkeypatch.setattr(settings, "send_agent_token", TOKEN)
    monkeypatch.setattr(settings, "send_min_interval_seconds", 0)
    return client


def _msg(client, n=1, content="报表导出一直转圈怎么办？", **kw):
    r = client.post("/api/messages", json={**GROUP, "external_id": f"m{n}", "content": content,
                                           "sent_at": datetime.now(timezone.utc).isoformat(), **kw})
    assert r.status_code == 201
    return r.json()["id"]


def _online(client, agent="pc1"):
    assert client.post("/api/agent/heartbeat", headers=AUTH, json={"agent_id": agent, "wecom_ready": True}).status_code == 200


def _send(client, quote, content="您好，请清理缓存后重试", **kw):
    return client.post("/api/conversations/send", json={"channel": "wecom", "group_id": "wrABC", "content": content,
                                                         "quote_message_id": quote, **kw})


def _claim(client, features, agent="pc1"):
    r = client.post("/api/agent/claim", headers=AUTH, json={"agent_id": agent, "features": features})
    assert r.status_code == 200
    return r.json()["task"]


def test_summary_and_prefix():
    long = Message(sender_name="张三", msg_type=MessageType.TEXT, content="第一行\n  第二行" + "很长" * 30)
    assert quotes.summary(long).startswith("第一行 第二行很长") and quotes.summary(long).endswith("…")
    assert len(quotes.summary(long)) == quotes.SUMMARY_CHARS + 1
    assert quotes.summary(Message(msg_type=MessageType.IMAGE, content="[图片]")) == "[图片]"
    assert quotes.summary(Message(msg_type=MessageType.FILE, content="[文件] 报表.xlsx")) == "[文件] 报表.xlsx"
    short = Message(sender_name=None, msg_type=MessageType.TEXT, content="好的")
    assert quotes.with_prefix(short, "收到") == "「群成员：好的」\n- - - - - - - - - - - - - - -\n收到"


def test_wecom_native_quote(sending):
    _online(sending)
    mid = _msg(sending)
    r = _send(sending, mid)
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["quote"] == {"message_id": mid, "sender_name": "张三", "summary": "报表导出一直转圈怎么办？", "msg_type": "text"}
    assert out["quote_mode"] is None  # 还没发出

    task = _claim(sending, ["mentions", "recall", "quote"])
    assert task["content"] == "您好，请清理缓存后重试"  # 新版发送程序自己在企业微信里点「引用」
    q = task["quote"]
    assert q["sender_name"] == "张三" and q["content"] == "报表导出一直转圈怎么办？" and q["msg_type"] == "text"
    assert q["prefix"].startswith("「张三：报表导出") and q["from_self"] is False

    r = sending.post(f"/api/agent/tasks/{task['id']}/result", headers=AUTH,
                     json={"agent_id": "pc1", "ok": True, "quote_mode": "native"})
    assert r.status_code == 200
    with db.SessionLocal() as s:
        t = s.get(SendTask, uuid.UUID(task["id"]))
        assert t.quote_mode == "native" and str(t.quote_message_id) == mid and t.warning is None


def test_wecom_agent_falls_back_to_text(sending):
    _online(sending)
    mid = _msg(sending)
    task = _claim(sending, ["mentions", "recall", "quote"]) if _send(sending, mid).status_code == 201 else None
    r = sending.post(f"/api/agent/tasks/{task['id']}/result", headers=AUTH,
                     json={"agent_id": "pc1", "ok": True, "quote_mode": "text", "warning": "群里没找到原消息，改成在开头写明引用的话"})
    assert r.status_code == 200
    with db.SessionLocal() as s:
        t = s.get(SendTask, uuid.UUID(task["id"]))
        assert t.quote_mode == "text" and "没找到原消息" in t.warning
        assert send_queue.sent_text(s, t).startswith("「张三：报表导出一直转圈怎么办？」\n")


def test_old_agent_gets_prefixed_text(sending):
    _online(sending)
    mid = _msg(sending)
    assert _send(sending, mid).status_code == 201
    task = _claim(sending, ["mentions", "recall"])
    assert task["quote"] is None
    assert task["content"] == "「张三：报表导出一直转圈怎么办？」\n- - - - - - - - - - - - - - -\n您好，请清理缓存后重试"
    sending.post(f"/api/agent/tasks/{task['id']}/result", headers=AUTH, json={"agent_id": "pc1", "ok": True})
    with db.SessionLocal() as s:
        t = s.get(SendTask, uuid.UUID(task["id"]))
        assert t.quote_mode == "text" and "旧版本" in t.warning


def test_quote_checks(sending):
    _online(sending)
    mid = _msg(sending)
    other = sending.post("/api/messages", json={**GROUP, "group_id": "wrOTHER", "group_name": "另一个群", "external_id": "x1", "content": "别的群",
                                                 "sent_at": datetime.now(timezone.utc).isoformat()}).json()["id"]
    r = _send(sending, other)
    assert r.status_code == 422 and "不在这个群" in r.json()["detail"]
    r = _send(sending, str(uuid.uuid4()))
    assert r.status_code == 422
    r = _send(sending, mid, content="  ")
    assert r.status_code == 422
    with db.SessionLocal() as s:
        s.get(Message, uuid.UUID(mid)).recalled_at = datetime.now(timezone.utc)
        s.commit()
    r = _send(sending, mid)
    assert r.status_code == 422 and "撤回" in r.json()["detail"]
    assert _send(sending, None).status_code == 201  # 不引用照常发


def test_resend_keeps_quote(sending):
    _online(sending)
    mid = _msg(sending)
    tid = _send(sending, mid).json()["id"]
    task = _claim(sending, ["mentions", "recall", "quote"])
    sending.post(f"/api/agent/tasks/{task['id']}/result", headers=AUTH, json={"agent_id": "pc1", "ok": False, "error": "x"})
    r = sending.post(f"/api/send-tasks/{tid}/resend")
    assert r.status_code == 200, r.text
    assert r.json()["quote"]["message_id"] == mid


def _archive(session, sender, content, at, n):
    session.add(Message(channel=Channel.WECOM, external_id=f"arch{n}", group_id="wrABC", group_name="某客户-有数项目群",
                        sender_id=sender, sender_name="客服", msg_type=MessageType.TEXT, content=content, sent_at=at))
    session.commit()


@pytest.mark.parametrize("mode,archived", [
    ("text", "「张三：报表导出一直转圈怎么办？」\n- - - - - - - - - - - - - - -\n您好，请清理缓存后重试"),
    ("native", "您好，请清理缓存后重试"),
    ("native", "「张三：报表导出一直转圈怎么办？」\n------\n您好，请清理缓存后重试"),
])
def test_landed_with_quote(sending, mode, archived):
    _online(sending)
    mid = _msg(sending)
    _send(sending, mid)
    task = _claim(sending, ["mentions", "recall", "quote"])
    sending.post(f"/api/agent/tasks/{task['id']}/result", headers=AUTH, json={"agent_id": "pc1", "ok": True, "quote_mode": mode})
    with db.SessionLocal() as s:
        t = s.get(SendTask, uuid.UUID(task["id"]))
        _archive(s, "yiyongjie", archived, datetime.now(timezone.utc) + timedelta(seconds=1), 1)
        found = send_queue.landed(s, [t])[t.id]
        assert found.complete and found.messages[0].content == archived


@pytest.mark.parametrize("content,expected", [
    ("「张三：报表打不开」\n- - - - - - - - - - - - - - -\n清一下缓存", ("张三", "报表打不开", "清一下缓存")),
    ("回复: 报表打不开\n- - - - - - - - - - - - - - - - - -\n清一下缓存", (None, "报表打不开", "清一下缓存")),
    ('这是一条引用/回复消息：\n"李四：\n报表打不开"\n------\n清一下缓存', ("李四", "报表打不开", "清一下缓存")),
    # 引用套引用：按最后一条分隔线拆，被引用的那条只取它自己的回复
    ("「张三：「李四：原话」\n- - - - - - - - - - - - - - -\n中间的回复」\n- - - - - - - - - - - - - - -\n最后的回复",
     ("张三", "中间的回复", "最后的回复")),
    ("第一段\n------\n第二段", None),  # 普通消息里的分隔线
    ("「张三：报表打不开」\n- - - - - - - - - - - - - - -\n", None),  # 没有回复
    ("普通的一句话", None),
])
def test_split_quote(content, expected):
    assert quotes.split_quote(content) == expected


def test_agent_gets_own_reply_of_quoted_quote(sending):
    # 引用的那条自己就是引用回复：群里气泡上只显示回复部分，发送电脑按回复部分去找
    _online(sending)
    mid = _msg(sending, content="「李四：报表打不开」\n- - - - - - - - - - - - - - -\n是哪个报表？")
    assert _send(sending, mid).json()["quote"]["summary"] == "是哪个报表？"
    task = _claim(sending, ["mentions", "recall", "quote"])
    assert task["quote"]["content"] == "是哪个报表？" and task["quote"]["prefix"].startswith("「张三：是哪个报表？」")
