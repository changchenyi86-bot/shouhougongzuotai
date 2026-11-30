"""相似历史问答：工作台自己的向量检索（bge-m3 等 embedding，存 pgvector）。

两类问答：
- knowledge：审核通过的工作台知识（候选知识审核通过后），技术支持确认过，可信度和纠错卡相当
- reply：技术支持以前实际发出的回复，未经审核，只供模型参考思路和口径

生成回复建议时按客户消息查这两类，各取最相似的几条交给模型。没配置 embedding 时不查。
"""

import logging
import math
import uuid

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.ai import embedding
from app.ai.embedding import EmbeddingError
from app.ai.knowledge import BRANCHES, KnowledgeItem, search_query
from app.config import settings
from app.models import CandidateStatus, KnowledgeCandidate, Message, QaEntry, Suggestion, SuggestionStatus

log = logging.getLogger(__name__)

REPLIED = (SuggestionStatus.ADOPTED, SuggestionStatus.EDITED)


def _embed(texts: list[str]) -> list[list[float]] | None:
    client = embedding.get_client()
    return client.embed(texts) if client else None


def _upsert(session: Session, entry: QaEntry | None, **values) -> QaEntry:
    if entry is None:
        entry = QaEntry(**values)
        session.add(entry)
    else:
        for k, v in values.items():
            setattr(entry, k, v)
    return entry


def index_reply(session: Session, sug: Suggestion) -> bool:
    """把一条已发出的回复存成相似问答（寒暄、确认类的客户消息不存）。失败抛 EmbeddingError。"""
    message = session.get(Message, sug.message_id)
    answer = (sug.final_content or "").strip()
    question = (sug.question or message.content) if message is not None else ""
    if message is None or sug.status not in REPLIED or not answer or search_query(question) is None:
        return False
    vectors = _embed([question])
    if vectors is None:
        return False
    entry = session.scalar(select(QaEntry).where(QaEntry.suggestion_id == sug.id))
    _upsert(session, entry, source="reply", suggestion_id=sug.id, message_id=message.id,
            question=question[:2000], answer=answer[:4000], branch=branch_of(sug.products),
            group_name=message.group_name, author=sug.handled_by, embedding=vectors[0],
            model=settings.embedding_model)
    return True


def index_knowledge(session: Session, cand: KnowledgeCandidate) -> bool:
    """审核通过的工作台知识存成相似问答；停用后删掉。失败抛 EmbeddingError。"""
    entry = session.scalar(select(QaEntry).where(QaEntry.candidate_id == cand.id))
    if cand.status != CandidateStatus.APPROVED:
        if entry is not None:
            session.delete(entry)
        return False
    vectors = _embed([cand.question])
    if vectors is None:
        return False
    _upsert(session, entry, source="knowledge", candidate_id=cand.id, question=cand.question,
            answer=cand.answer, branch=cand.branch, group_name=None, author=cand.author,
            embedding=vectors[0], model=settings.embedding_model)
    return True


def branch_of(codes: list[str] | None) -> str | None:
    """建议查的产品只有一个时，存成那个产品的分支（有数 / 知数 / 数据中台）；几个都查或不确定时不标。"""
    codes = sorted(set(codes or []))
    return BRANCHES.get(codes[0]) if len(codes) == 1 else None


def allowed_branches(codes: list[str] | None) -> set[str] | None:
    """这一轮查哪些产品，就只参考这些产品和通用的问答；几个产品都查或不确定时不过滤。"""
    labels = {BRANCHES[c] for c in codes or [] if c in BRANCHES}
    if labels & {"有数", "知数"}:  # 知数跑在有数上，两边的问答互相参考（同查知识库时的做法）
        labels |= {"有数", "知数"}
    return labels if labels and len(labels) < len(BRANCHES) else None


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _nearest(session: Session, vector: list[float], source: str, exclude: set[uuid.UUID], k: int,
             min_score: float, skip_suggestions: set[uuid.UUID] = frozenset(),
             branches: set[str] | None = None, skip_candidates: set[uuid.UUID] = frozenset()) -> list[tuple[QaEntry, float]]:
    if session.get_bind().dialect.name == "postgresql":
        rows = session.execute(
            text("SELECT id, 1 - (embedding <=> CAST(:q AS vector)) AS score FROM qa_entries "
                 "WHERE source = :source AND embedding IS NOT NULL AND model = :model "
                 "ORDER BY embedding <=> CAST(:q AS vector) LIMIT :n"),
            {"q": "[" + ",".join(f"{x:.6f}" for x in vector) + "]", "source": source,
             "model": settings.embedding_model,
             "n": (k * 4 if branches else k) + len(exclude) + len(skip_suggestions) + len(skip_candidates)},
        ).all()
        scored = [(session.get(QaEntry, r.id), float(r.score)) for r in rows]
    else:  # 测试用的 SQLite：在内存里算
        entries = session.scalars(
            select(QaEntry).where(QaEntry.source == source, QaEntry.embedding.is_not(None),
                                  QaEntry.model == settings.embedding_model)
        ).all()
        scored = sorted(((e, _cosine(vector, e.embedding)) for e in entries), key=lambda x: -x[1])
    out = []
    for entry, score in scored:
        if entry is None or score < min_score or entry.message_id in exclude or entry.suggestion_id in skip_suggestions or entry.candidate_id in skip_candidates:
            continue
        if branches is not None and entry.branch not in (None, "", "通用") and entry.branch not in branches:
            continue
        out.append((entry, score))
        if len(out) >= k:
            break
    return out


def search(session: Session, question: str, exclude_messages: set[uuid.UUID] | None = None,
           exclude_same_question: bool = False, products: list[str] | None = None,
           exclude_suggestions: set[uuid.UUID] | None = None, exclude_candidates: set[uuid.UUID] | None = None) -> list[KnowledgeItem]:
    """按客户消息查相似的工作台知识和历史回复。没配置 embedding 或不需要查时返回空，失败抛 EmbeddingError。

    exclude_same_question：评测时用，题目取自真实群消息，问题原文一字不差的那条回复就是答案，不能给模型看。
    products：这一轮查的产品（bi / zs / ed），只参考这些产品和通用的问答，免得拿中台的回复去答有数的问题。
    """
    if search_query(question) is None:
        return []
    vectors = _embed([question])
    if vectors is None:
        return []
    exclude = exclude_messages or set()
    top, floor = settings.similar_qa_top, settings.similar_qa_min_score
    branches = allowed_branches(products)
    knowledge = _nearest(session, vectors[0], "knowledge", exclude, top, floor, skip_suggestions=exclude_suggestions or set(), branches=branches, skip_candidates=exclude_candidates or set())
    # 已经整理成工作台知识的那条回复，不再作为历史回复重复给模型
    distilled = {suggestion_id for suggestion_id in session.scalars(select(KnowledgeCandidate.suggestion_id).where(
        KnowledgeCandidate.id.in_([e.candidate_id for e, _ in knowledge]))) if suggestion_id is not None}
    replies = _nearest(session, vectors[0], "reply", exclude, top, floor, distilled | (exclude_suggestions or set()), branches, exclude_candidates or set())
    if exclude_same_question:
        same = question.strip()
        knowledge = [(e, x) for e, x in knowledge if e.question.strip() != same]
        replies = [(e, x) for e, x in replies if e.question.strip() != same]
    items: list[KnowledgeItem] = []
    for found, kind, prefix in ((knowledge, "workbench", "W"), (replies, "history", "H")):
        for i, (e, score) in enumerate(found, 1):
            items.append(KnowledgeItem(
                ref=f"{prefix}{i}", kind=kind, branch=e.branch or "通用", title=e.question[:120],
                source_id=str(e.candidate_id or e.suggestion_id or e.id), snippet=e.answer[:200],
                content=f"客户的问题：{e.question}\n{'审核过的答案' if kind == 'workbench' else '技术支持当时的回复'}：{e.answer}",
                author=e.author, group_name=e.group_name, score=round(score, 3)))
    return items


def related_knowledge(session: Session, question: str, exclude: uuid.UUID | None = None,
                      k: int = 5) -> list[tuple[QaEntry, float]]:
    """和这个问题相近的已收录工作台知识（自动审核查冲突、重复用），门槛比生成建议时低，交给模型判断是不是一回事。

    没配置 embedding 时返回空，失败抛 EmbeddingError。"""
    if not question.strip():
        return []
    vectors = _embed([question])
    if vectors is None:
        return []
    floor = max(0.45, settings.similar_qa_min_score - 0.2)
    found = _nearest(session, vectors[0], "knowledge", set(), k + 1, floor)
    return [(e, x) for e, x in found if e.candidate_id != exclude][:k]


def backfill(limit: int = 500) -> int:
    """补上还没存向量的回复和工作台知识（如接入 embedding 之前发出的、隧道断开期间发出的、换了模型的）。"""
    from app import db

    if embedding.get_client() is None:
        return 0
    done = 0
    with db.SessionLocal() as session:
        fresh = select(QaEntry.suggestion_id).where(QaEntry.suggestion_id.is_not(None),
                                                    QaEntry.model == settings.embedding_model)
        sugs = session.scalars(
            select(Suggestion).where(Suggestion.status.in_(REPLIED), Suggestion.final_content.is_not(None),
                                     Suggestion.id.not_in(fresh))
            .order_by(Suggestion.handled_at.desc()).limit(limit)
        ).all()
        fresh_k = select(QaEntry.candidate_id).where(QaEntry.candidate_id.is_not(None),
                                                     QaEntry.model == settings.embedding_model)
        cands = session.scalars(
            select(KnowledgeCandidate).where(KnowledgeCandidate.status == CandidateStatus.APPROVED,
                                             KnowledgeCandidate.id.not_in(fresh_k))
        ).all()
        try:
            for c in cands:
                done += index_knowledge(session, c)
            for s in sugs:
                done += index_reply(session, s)
        except EmbeddingError as exc:
            log.warning("补存相似问答向量失败，下次启动再补：%s", exc)
        session.commit()
    if done:
        log.info("补存相似问答向量 %d 条", done)
    return done
