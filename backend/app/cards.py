"""审核通过的工作台知识转成售后数字人的 BI 纠错卡。

字段和售后数字人卡库一致（见数字人自建实例的卡片说明）。卡片编号以 bi-verified-wb- 开头，和技术支持在
运营看板里审核的卡区分开。有数和通用的知识写成 BI 卡；知数、数据中台暂不支持，只在工作台里用。
写入卡库由后台每天定时完成（app/cards_sync.py）：取这里的卡片，和数字人正在用的卡库合并后存成新版本。
"""

from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import sensitive
from app.models import CandidateStatus, KnowledgeCandidate

CARD_PREFIX = "bi-verified-wb-"
BEIJING = timezone(timedelta(hours=8))


def card_id_for(cand: KnowledgeCandidate) -> str | None:
    """有数、通用的知识写成 BI 纠错卡；知数、数据中台的卡库暂不支持，只在工作台里用。"""
    if cand.branch in ("知数", "数据中台"):
        return None
    return CARD_PREFIX + cand.id.hex[:12]


def _date(dt: datetime | None) -> datetime:
    dt = dt or datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(BEIJING)


def to_card(cand: KnowledgeCandidate) -> dict | None:
    if not cand.card_id or cand.status not in (CandidateStatus.APPROVED, CandidateStatus.RETIRED):
        return None
    reviewed = _date(cand.reviewed_at)
    phrasings = [cand.customer_question.strip()] if cand.customer_question.strip() not in ("", cand.question.strip()) else []
    if phrasings and sensitive.hits(phrasings[0]):  # 客户原话里有手机号、IP 等的不放进卡里
        phrasings = []
    where = f"客户群「{cand.group_name}」" if cand.group_name else "客户群"
    if cand.auto_state == "auto":
        note = f"{where}里 {cand.author or '技术支持'} 的回复整理，检查无问题、客户没再追问，工作台自动收录"
    else:
        note = f"{where}里 {cand.author or '技术支持'} 的回复整理，{cand.reviewer} 在工作台审核通过"
    card = {
        "card_id": cand.card_id,
        "product": "bi",
        "module": cand.module or "",
        "kind": cand.kind,
        "title": cand.title or cand.question[:80],
        "question": cand.question,
        "phrasings": phrasings,
        "answer": cand.answer,
        "internal_note": "",
        "not_applicable": "",
        "must_not": [],
        "sources": [{
            "type": "workbench",
            "ref": f"售后工作台候选知识 {cand.id}",
            "title": cand.title or cand.question[:80],
            "note": note,
        }],
        "deprecate_docs": [],
        "versions": "",
        "visibility": "public",
        "gaps": [],
        "status": "confirmed" if cand.status == CandidateStatus.APPROVED else "retired",
        "confidence": "medium",
        "author": cand.author or "",
        "reviewer": cand.reviewer or "",
        "created": f"{reviewed:%Y-%m-%d}",
        "review_by": f"{reviewed + timedelta(days=180):%Y-%m-%d}",
    }
    # Imported cards carry source restrictions and references for manual review.
    if cand.suggestion_id is None and isinstance(cand.legacy_card, dict):
        for key in ('internal_note', 'not_applicable', 'must_not', 'sources', 'versions', 'visibility', 'gaps', 'phrasings'):
            if key in cand.legacy_card:
                card[key] = cand.legacy_card[key]
    return card


def in_library(cand: KnowledgeCandidate) -> bool:
    """要放进卡库的：审核通过的，以及写入过、后来停用的（以停用状态保留，数字人不再用它）。"""
    if not cand.card_id:
        return False
    return cand.status == CandidateStatus.APPROVED or (
        cand.status == CandidateStatus.RETIRED and cand.synced_status is not None)


def needs_sync(cand: KnowledgeCandidate) -> bool:
    """卡库里的版本和工作台不一致：通过了还没写入，或写入后又停用。"""
    return in_library(cand) and cand.synced_status != to_card(cand)["status"]


def library(session: Session) -> tuple[list[dict], int]:
    """要放进卡库的全部工作台卡片（按审核时间排），和其中还没写入或有变化的张数。"""
    rows = session.scalars(
        select(KnowledgeCandidate).where(KnowledgeCandidate.status.in_([CandidateStatus.APPROVED, CandidateStatus.RETIRED]),
                                         KnowledgeCandidate.card_id.is_not(None))
        .order_by(KnowledgeCandidate.reviewed_at)
    ).all()
    keep = [c for c in rows if in_library(c)]
    return [to_card(c) for c in keep], sum(needs_sync(c) for c in keep)


def mark_synced(session: Session, version: str, card_ids: list[str]) -> None:
    """卡片写进卡库后记下版本，之后不再重复写。"""
    now = datetime.now(timezone.utc)
    for cand in session.scalars(select(KnowledgeCandidate).where(KnowledgeCandidate.card_id.in_(card_ids))):
        card = to_card(cand)
        if card is None:
            continue
        cand.synced_version, cand.synced_status, cand.synced_at = version, card["status"], now
    session.commit()
