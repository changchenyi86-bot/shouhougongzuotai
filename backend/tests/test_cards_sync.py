"""每天把审核通过的知识写进售后数字人卡库：合并、只写有变化的、每天到点跑一次、出错不动卡库、监控告警。"""

import json
from datetime import datetime, timedelta, timezone

import pytest

from app import cards_sync, db, monitor
from app.cards_sync import BEIJING, SyncError
from app.config import settings
from app.models import CandidateStatus, KnowledgeCandidate, SyncCursor

OTHER = {"card_id": "bi-verified-0001", "product": "bi", "module": "报表", "kind": "fact", "title": "运营看板审核的卡",
         "question": "q", "phrasings": [], "answer": "a", "internal_note": "", "not_applicable": "", "must_not": [],
         "sources": [], "deprecate_docs": [], "versions": "", "visibility": "public", "gaps": [], "status": "confirmed",
         "confidence": "high", "author": "张三", "reviewer": "李四", "created": "2026-11-01", "review_by": "2027-05-01"}


@pytest.fixture()
def library(client, tmp_path, monkeypatch):
    """数字人的卡库目录：一版 v0.2.1，里面有一张运营看板审核的卡和一张已经不存在的旧工作台卡。"""
    stale = dict(OTHER, card_id="bi-verified-wb-000000000000", title="旧的工作台卡")
    (tmp_path / "bi-case-cards-v0.2.1.json").write_text(json.dumps([OTHER, stale], ensure_ascii=False), encoding="utf-8")
    (tmp_path / "README.md").write_text("不是卡库", encoding="utf-8")
    monkeypatch.setattr(settings, "cards_sync_dir", str(tmp_path))
    monkeypatch.setattr(cards_sync, "check_loaded", lambda card, wait=15: "数字人已经读到新卡库")
    return tmp_path


def approve(question="怎么导出", branch="有数", hours_ago=2):
    with db.SessionLocal() as session:
        cand = KnowledgeCandidate(question=question, answer="点右上角导出", status=CandidateStatus.APPROVED,
                                  reviewer="王五", author="李四", branch=branch, kind="how_to",
                                  customer_question=question, group_name="测试群",
                                  reviewed_at=datetime.now(timezone.utc) - timedelta(hours=hours_ago))
        session.add(cand)
        session.flush()
        cand.card_id = None if branch in ("知数", "数据中台") else "bi-verified-wb-" + cand.id.hex[:12]
        session.commit()
        return cand.id


def files(folder):
    return sorted(p.name for p in folder.iterdir())


def read(folder, name):
    return json.loads((folder / name).read_text(encoding="utf-8"))


def test_sync_merges_and_only_writes_changes(library):
    cid = approve()
    approve("知数的问题", branch="知数")  # 知数不写进 BI 卡库
    when = datetime(2026, 12, 4, 10, 30, tzinfo=timezone.utc)
    with db.SessionLocal() as session:
        preview = cards_sync.sync_once(session, dry_run=True, now=when)
    assert preview.status == "preview" and len(preview.added) == 1 and files(library) == ["README.md", "bi-case-cards-v0.2.1.json"]

    with db.SessionLocal() as session:
        result = cards_sync.sync_once(session, now=when)
    assert result.status == "synced" and result.file == "bi-case-cards-v0.2.1.wb20261204183000.json"
    assert result.removed == ["bi-verified-wb-000000000000"] and result.check == "数字人已经读到新卡库"
    merged = read(library, result.file)
    assert [c["card_id"] for c in merged] == ["bi-verified-0001", "bi-verified-wb-" + cid.hex[:12]]  # 别人的卡原样保留
    assert merged[1]["status"] == "confirmed" and merged[1]["reviewer"] == "王五"
    assert oct((library / result.file).stat().st_mode & 0o777) == "0o644"
    assert not [n for n in files(library) if n.startswith(".")]  # 临时文件改名掉了
    with db.SessionLocal() as session:
        cand = session.get(KnowledgeCandidate, cid)
        assert cand.synced_status == "confirmed" and cand.synced_version == "v0.2.1.wb20261204183000"
        # 没有新变化不再写一版
        assert cards_sync.sync_once(session).status == "nothing"
        # 停用后同步成停用，数字人不再用它；文件名接着排在后面
        cand.status = CandidateStatus.RETIRED
        session.commit()
        again = cards_sync.sync_once(session, now=when + timedelta(days=1))
    assert again.file == "bi-case-cards-v0.2.1.wb20261205183000.json" and again.changed == ["bi-verified-wb-" + cid.hex[:12]]
    assert read(library, again.file)[1]["status"] == "retired"


def test_bad_library_writes_nothing(library):
    cid = approve()
    (library / "bi-case-cards-v0.2.2.json").write_text("{坏了", encoding="utf-8")
    with db.SessionLocal() as session, pytest.raises(SyncError, match="读不了"):
        cards_sync.sync_once(session)
    (library / "bi-case-cards-v0.2.2.json").write_text(json.dumps([dict(OTHER, kind="别的")]), encoding="utf-8")
    with db.SessionLocal() as session, pytest.raises(SyncError, match="校验不通过"):
        cards_sync.sync_once(session)
    assert files(library) == ["README.md", "bi-case-cards-v0.2.1.json", "bi-case-cards-v0.2.2.json"]
    with db.SessionLocal() as session:
        assert session.get(KnowledgeCandidate, cid).synced_status is None  # 没写成就不记已同步


def test_missing_folder(client, tmp_path, monkeypatch):
    approve()
    monkeypatch.setattr(settings, "cards_sync_dir", str(tmp_path / "没挂上"))
    with db.SessionLocal() as session, pytest.raises(SyncError, match="没挂进后端容器"):
        cards_sync.sync_once(session)
    monkeypatch.setattr(settings, "cards_sync_dir", "")
    with db.SessionLocal() as session, pytest.raises(SyncError, match="没配置 CARDS_SYNC_DIR"):
        cards_sync.sync_once(session)


def test_runs_once_a_day_after_due_time(library, monkeypatch):
    monkeypatch.setattr(settings, "cards_sync_time", "18:30")
    approve()
    day = datetime(2026, 12, 4, tzinfo=BEIJING)
    assert cards_sync.run_if_due(day.replace(hour=18, minute=29)) is None  # 不到点
    assert cards_sync.run_if_due(day.replace(hour=18, minute=30)).status == "synced"
    approve("又通过一条")
    assert cards_sync.run_if_due(day.replace(hour=21)) is None  # 今天同步过了，等明天
    with db.SessionLocal() as session:
        assert session.get(SyncCursor, cards_sync.CURSOR).value == "2026-12-04"
    assert cards_sync.run_if_due(day.replace(hour=18, minute=31) + timedelta(days=1)).status == "synced"
    # 后台在到点后才起来（或今天前几次出错了）：当天接着补跑
    approve("第三条")
    assert cards_sync.run_if_due(day.replace(hour=23, minute=50) + timedelta(days=2)).status == "synced"


def test_failed_run_retries_and_does_not_count_as_done(client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "cards_sync_dir", str(tmp_path / "没挂上"))
    approve()
    day = datetime(2026, 12, 4, 19, tzinfo=BEIJING)
    with pytest.raises(SyncError):
        cards_sync.run_if_due(day)
    with db.SessionLocal() as session:
        assert session.get(SyncCursor, cards_sync.CURSOR) is None


def test_bad_due_time_falls_back(monkeypatch):
    monkeypatch.setattr(settings, "cards_sync_time", "六点半")
    assert cards_sync.due_time() == (18, 30)
    monkeypatch.setattr(settings, "cards_sync_time", "7:05")
    assert cards_sync.due_time() == (7, 5)


def test_monitor_reports_repeated_failures(client, tmp_path, monkeypatch):
    monkeypatch.setattr(monitor, "_beats", {})
    monkeypatch.setattr(settings, "cards_sync_dir", str(tmp_path))
    monkeypatch.setattr(settings, "cards_sync_token", "")
    with db.SessionLocal() as session:
        assert monitor._cards_sync_item(session).state == "ok"
        monitor.note_error("cards_sync", SyncError("卡库目录 /data/case-cards 不在"))
        assert monitor._cards_sync_item(session).state == "ok"  # 出错一次先重试
        monitor.note_error("cards_sync", SyncError("卡库目录 /data/case-cards 不在"))
        item = monitor._cards_sync_item(session)
        assert item.state == "bad" and "连着 2 次出错" in item.detail and "不在" in item.detail
        monitor.note_ok("cards_sync")
        assert monitor._cards_sync_item(session).state == "ok"
    monkeypatch.setattr(settings, "cards_sync_dir", "")
    with db.SessionLocal() as session:
        assert monitor._cards_sync_item(session).state == "off"
