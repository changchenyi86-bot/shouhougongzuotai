"""客户撤回的消息不再生成 AI 建议（12-03 用户：省点 token）。"""
from datetime import datetime, timezone

from sqlalchemy import select

from app import db
from app.ai import worker
from app.channels.wecom.archive import mark_recalled
from app.models import Message, Suggestion, SuggestionStatus as S
from tests.test_round_context import collect, post, snapshot


def recall(n):
    """会话存档里来了一条撤回记录：客户撤回了第 n 条。"""
    with db.SessionLocal() as session:
        msg = mark_recalled(session, {"action": "recall", "revoke": {"pre_msgid": str(n)},
                                      "msgtime": int(datetime.now(timezone.utc).timestamp() * 1000)})
        session.commit()
        return msg


def drain(pending):
    """把排着的生成任务都跑完（跑的过程中又排进来的也跑）。"""
    while pending:
        _, fn, args = pending.pop(0)
        fn(*args)


def assert_recalled(mid, written=False):
    """标成了「客户撤回、无需回复」。written：撤回前建议已经写好了（留着，改回待回复还能用）。"""
    sug = snapshot(mid)
    assert sug.status == S.DISMISSED and sug.auto_dismissed and sug.reason == worker.RECALLED_REASON
    assert (sug.content is not None) == written and sug.handled_by is None


def test_recalled_while_waiting_is_not_generated(client, fake_llm, monkeypatch):
    pending = collect(monkeypatch)
    mid = post(client, 1, "报表导出一直转圈？")
    recall(1)
    drain(pending)
    assert fake_llm.calls == []  # 一次都没生成
    assert_recalled(mid)


def test_recall_record_first_then_run(client, fake_llm, monkeypatch):
    # 撤回记录到了、但状态还没改（比如别的地方直接标了撤回时间）：生成前再看一眼
    pending = collect(monkeypatch)
    mid = post(client, 1, "报表导出一直转圈？")
    with db.SessionLocal() as session:
        session.get(Message, mid).recalled_at = datetime.now(timezone.utc)
        session.commit()
    drain(pending)
    assert fake_llm.calls == []
    assert_recalled(mid)


def test_recalled_during_generation_result_is_dropped(client, fake_llm, monkeypatch):
    pending = collect(monkeypatch)
    mid = post(client, 1, "报表导出一直转圈？")
    draft = fake_llm.draft

    def slow_draft(*args, **kwargs):
        recall(1)  # 模型还在写，客户撤回了
        return draft(*args, **kwargs)

    monkeypatch.setattr(fake_llm, "draft", slow_draft)
    drain(pending)
    assert len(fake_llm.calls) == 1
    assert_recalled(mid)  # 写出来的建议作废


def test_last_of_round_recalled_earlier_ones_still_answered(client, fake_llm, monkeypatch):
    pending = collect(monkeypatch)
    first = post(client, 1, "报表导出一直转圈？")
    last = post(client, 2, "发错了", 1)
    recall(2)
    drain(pending)
    assert len(fake_llm.calls) == 1
    assert "发错了" not in fake_llm.calls[0][1].split("<current_round>")[-1]
    assert snapshot(first).status == S.READY and snapshot(first).covers == [str(first)]
    assert_recalled(last)


def test_first_of_round_recalled_left_out(client, fake_llm, monkeypatch):
    pending = collect(monkeypatch)
    first = post(client, 1, "发错群了")
    last = post(client, 2, "报表导出一直转圈？", 1)
    recall(1)
    drain(pending)
    assert len(fake_llm.calls) == 1
    assert snapshot(last).status == S.READY and snapshot(last).covers == [str(last)]
    assert_recalled(first)


def test_ready_suggestion_dismissed_only_when_whole_round_recalled(client, fake_llm, monkeypatch):
    pending = collect(monkeypatch)
    first = post(client, 1, "报表导出一直转圈？")
    last = post(client, 2, "清理缓存也不行", 1)
    drain(pending)
    assert snapshot(last).status == S.READY and snapshot(first).status == S.MERGED
    recall(2)  # 后一句撤回了，前一句还在：建议照常留着，不为撤回再生成一次
    assert snapshot(last).status == S.READY and len(fake_llm.calls) == 1
    recall(1)  # 这一轮都撤回了：不留在待回复里
    assert_recalled(last, written=True)
    assert snapshot(first).status == S.MERGED and len(fake_llm.calls) == 1


def test_single_ready_suggestion_recalled(client, fake_llm):
    mid = post(client, 1, "报表导出一直转圈？")
    assert snapshot(mid).status == S.READY
    recall(1)
    assert_recalled(mid, written=True)
    sug = snapshot(mid)
    # 技术支持觉得还是要回：照常改回待回复
    r = client.post(f"/api/suggestions/{sug.id}/reopen")
    assert r.status_code == 200 and r.json()["status"] == "ready"


def test_handled_or_staff_messages_untouched(client, fake_llm):
    mid = post(client, 1, "报表导出一直转圈？")
    sug = snapshot(mid)
    assert client.post(f"/api/suggestions/{sug.id}/adopt", json={}).status_code == 200
    recall(1)
    assert snapshot(mid).status == S.ADOPTED  # 已经回复过的不动
    staff = post(client, 2, "我看一下", 1, sender="lisi")
    assert recall(2) is not None and snapshot(staff) is None
    with db.SessionLocal() as session:
        assert len(session.scalars(select(Suggestion)).all()) == 1


def test_not_counted_as_ai_judgement(client, fake_llm):
    post(client, 1, "报表导出一直转圈？")
    recall(1)
    week = client.get("/api/stats/adoption", params={"weeks": 1}).json()["weeks"][0]
    assert "AI" not in {p["operator"] for p in week["people"]}  # 客户自己撤回的，不算 AI 判的无需回复
