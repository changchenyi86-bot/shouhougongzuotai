"""待回复收敛：群里攒了好几轮待回复时，AI 把同一件事、客户内部讨论、过时的几轮并到最新一轮。"""

from datetime import datetime, timedelta, timezone

import pytest

from app.ai import converge
from app.ai.converge import Convergence, RoundCheck
from app.config import settings
from tests.test_answered import CUSTOMER, _items, _pending

T0 = datetime(2026, 12, 1, 1, 0, tzinfo=timezone.utc)  # 北京时间 09:00，几轮都在同一天


def _msg(client, n, sender=CUSTOMER, name="张三", group="wrA", minutes=0):
    r = client.post("/api/messages", json={
        "channel": "wecom", "external_id": f"{group}-{n}", "group_id": group, "group_name": "客户A群",
        "is_external_group": True, "sender_id": sender, "sender_name": name, "content": f"第{n}条",
        "sent_at": (T0 + timedelta(minutes=minutes)).isoformat()})
    assert r.status_code == 201, r.text


@pytest.fixture(autouse=True)
def _on(client, monkeypatch, fake_llm):  # 在 client 夹具（默认关掉收敛）之后打开
    monkeypatch.setattr(settings, "ai_converge_enabled", True)
    fake_llm.results[Convergence] = Convergence(rounds=[])  # 默认都留着，用例里按需改


def _sug(client, content, group="wrA"):
    return next(i["suggestion"] for i in _items(client, group) if i["message"]["content"] == content)


def _open(client, group="wrA"):
    return [i["message"]["content"] for i in _items(client, group)
            if i["suggestion"] and i["suggestion"]["status"] in ("ready", "failed", "generating")]


def _verdict(fake, *keeps):
    fake.results[Convergence] = Convergence(rounds=[RoundCheck(round=n, keep=k, reason=f"第{n}轮理由")
                                                   for n, k in enumerate(keeps, 1)])


def test_folds_earlier_rounds_into_latest(client, fake_llm):
    # 客户隔 40 分钟说一轮，我方一直没回：三轮待回复
    _msg(client, 1, minutes=0)
    _msg(client, 2, minutes=40)
    assert _open(client) == ["第1条", "第2条"]  # AI 判两轮都要回
    _verdict(fake_llm, False, True)  # 第 1 轮和最新的是一件事，第 2 轮是另一个问题
    _msg(client, 3, minutes=80)

    schema, prompt = fake_llm.generated[-1]
    assert schema is Convergence and "第 3 轮（最新一轮，保留）" in prompt and "第1条" in prompt
    assert _open(client) == ["第2条", "第3条"]
    first, latest = _sug(client, "第1条"), _sug(client, "第3条")
    assert first["status"] == "merged" and first["merged_into"] == latest["id"] and first["fold_note"] == "第1轮理由"
    assert _pending(client) == 3  # 红数字照算：客户发了 3 条，我方还没回

    # 我方一回话：全部清零
    _msg(client, 4, sender="pingtai-xiaofan", name="平台-小帆", minutes=90)
    assert _pending(client) == 0


def test_folded_round_follows_when_latest_round_grows(client, fake_llm):
    _msg(client, 1, minutes=0)
    _verdict(fake_llm, False)
    _msg(client, 2, minutes=40)
    assert _open(client) == ["第2条"]
    # 客户 5 分钟后接着补一句：和第 2 条是一轮，建议挪到新的这条上，并过来的第 1 轮也跟着指过去
    _msg(client, 3, minutes=45)
    assert _open(client) == ["第3条"]
    assert _sug(client, "第1条")["merged_into"] == _sug(client, "第3条")["id"]
    assert _pending(client) == 3


def test_reopen_folded_round(client, fake_llm):
    # 第一轮是连发的两句
    _msg(client, 1, minutes=0)
    _msg(client, 2, minutes=1)
    _verdict(fake_llm, False)
    _msg(client, 3, minutes=40)
    lead, latest = _sug(client, "第2条"), _sug(client, "第3条")
    assert lead["status"] == "merged" and _sug(client, "第1条")["merged_into"] == latest["id"]
    assert _pending(client) == 3

    r = client.post(f"/api/suggestions/{lead['id']}/reopen")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "ready" and r.json()["fold_note"] is None and r.json()["reopened_by"] == "李四"
    assert _sug(client, "第1条")["merged_into"] == lead["id"]  # 这一轮自己的消息指回来
    assert _open(client) == ["第2条", "第3条"] and _pending(client) == 3

    # 之后再来一轮：点过「要回复」的不再并
    _verdict(fake_llm, False, False)
    _msg(client, 4, minutes=80)
    assert _open(client) == ["第2条", "第4条"]
    assert _sug(client, "第3条")["status"] == "merged" and _sug(client, "第3条")["fold_note"]


def test_handled_rounds_are_left_alone(client, fake_llm):
    _msg(client, 1, minutes=0)
    import uuid

    from app import db
    from app.models import Suggestion

    sid = uuid.UUID(_sug(client, "第1条")["id"])

    with db.SessionLocal() as session:
        session.get(Suggestion, sid).missed = "transfer"  # 转给同事求助了
        session.commit()
    _verdict(fake_llm, False)
    calls = len(fake_llm.generated)
    _msg(client, 2, minutes=40)
    assert _open(client) == ["第1条", "第2条"]
    assert not any(schema is Convergence for schema, _ in fake_llm.generated[calls:])  # 没有能并的，不问 AI


def test_model_error_changes_nothing(client, fake_llm):
    del fake_llm.results[Convergence]  # 模型出错
    _msg(client, 1, minutes=0)
    _msg(client, 2, minutes=40)
    assert _open(client) == ["第1条", "第2条"]


def test_backfill_once(client, fake_llm, monkeypatch):
    monkeypatch.setattr(settings, "ai_converge_enabled", False)  # 上线前攒下的
    _msg(client, 1, minutes=0)
    _msg(client, 2, minutes=40)
    _msg(client, 1, group="wrB")
    monkeypatch.setattr(settings, "ai_converge_enabled", True)
    _verdict(fake_llm, False)
    assert converge.backfill_once() == 1
    assert converge.backfill_once() == 0  # 只跑一次
    assert _open(client) == ["第2条"] and _open(client, "wrB") == ["第1条"]


def test_history_keeps_start_and_recent_when_long(client, fake_llm, monkeypatch):
    monkeypatch.setattr(converge, "HISTORY_LIMIT", 6)
    _msg(client, 1, minutes=0)
    for n in range(2, 12):  # 客户内部聊了很多
        _msg(client, n, sender=f"wmCustomerColleague{n:02d}xxxxxxxxxxxx", name=f"客户{n}", minutes=1 + n)
    _verdict(fake_llm, False)
    _msg(client, 99, minutes=120)
    prompt = fake_llm.generated[-1][1]
    assert "中间的聊天省略" in prompt and "第1条" in prompt and "第99条" in prompt
    assert _open(client) == ["第99条"]


def test_previous_days_fold_as_stale_without_asking(client, fake_llm):
    _msg(client, 1, minutes=-24 * 60)  # 昨天问的，没人回
    calls = len(fake_llm.generated)
    _msg(client, 2, minutes=0)  # 今天客户又说了新的
    assert not any(schema is Convergence for schema, _ in fake_llm.generated[calls:])  # 不用问 AI
    assert _open(client) == ["第2条"]
    assert _sug(client, "第1条")["fold_note"] == converge.STALE_NOTE
    assert _pending(client) == 2

    # 今天再来一轮：只拿今天的两轮问 AI，编号从今天的算起
    _verdict(fake_llm, True)
    _msg(client, 3, minutes=40)
    prompt = fake_llm.generated[-1][1]
    assert "第 2 轮（最新一轮，保留）" in prompt and "第 3 轮" not in prompt
    assert _open(client) == ["第2条", "第3条"]
