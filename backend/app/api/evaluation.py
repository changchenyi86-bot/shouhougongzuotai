"""回复建议评测：导入题库、一键跑一轮、看各块通过率和逐题结果、和上一轮对比。

评测在后台直接走生成建议的流程，不发到任何群，不进会话，不算采纳统计（见 app/ai/evaluate.py）。
所有人能看结果；导入题目、开始和停止只有管理员能做（每轮要调几百次模型）。
"""

import json
import uuid
from collections import Counter
from datetime import datetime

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai import evaluate, eval_refresh
from app.ai.evaluate import EvalError
from app.auth import current_staff, require_admin
from app.db import get_session
from app.models import EvalCase, EvalResult, EvalRun, EvalSetVersion, Staff, SyncCursor
from app.config import settings
from app.schemas import (EvalBucket, EvalCompare, EvalImportResult, EvalResultOut, EvalRunDetail, EvalRunOut,
                         EvalSetOut, EvalStartIn)

router = APIRouter(prefix="/api/eval", dependencies=[Depends(current_staff)])

MAX_IMPORT_BYTES = 20 * 1024 * 1024


def _run(session: Session, run_id: uuid.UUID) -> EvalRun:
    run = session.get(EvalRun, run_id)
    if run is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "没有这轮评测")
    return run


def _done(session: Session, run_id: uuid.UUID) -> int:
    return session.scalar(select(func.count()).select_from(EvalResult).where(EvalResult.run_id == run_id)) or 0


def _out(session: Session, run: EvalRun) -> EvalRunOut:
    summary = evaluate.summarize(session, run)
    return EvalRunOut.model_validate(run).model_copy(update={
        "done": _done(session, run.id), "summary": [EvalBucket(**b) for b in summary["areas"]]})


@router.get("/sets", response_model=list[EvalSetOut])
def list_sets(session: Session = Depends(get_session)) -> list[EvalSetOut]:
    cases = session.scalars(select(EvalCase)).all()
    sets: dict[str, list[EvalCase]] = {}
    reviewing: Counter = Counter()
    for c in cases:
        if c.active:
            sets.setdefault(c.set_name, []).append(c)
        elif (c.data or {}).get("status") == evaluate.REVIEWING:
            reviewing[c.set_name] += 1
    return [EvalSetOut(name=name, total=len(cs), areas=dict(Counter(c.area for c in cs)),
                       kinds=dict(Counter(c.kind for c in cs)), updated_at=max(c.updated_at for c in cs),
                       reviewing=reviewing[name], version=evaluate.current_version(session, name),
                       rolling=name == settings.eval_rolling_set,
                       caps=eval_refresh.caps() if name == settings.eval_rolling_set else None,
                       last_refresh_at=_last_refresh(session) if name == settings.eval_rolling_set else None,
                       schedule={"refresh_hour": settings.eval_refresh_hour, "weekly_weekday": settings.eval_weekly_weekday,
                                 "weekly_hour": settings.eval_weekly_hour, "refresh_enabled": settings.eval_rolling_enabled,
                                 "weekly_enabled": settings.eval_weekly_enabled} if name == settings.eval_rolling_set else None,
                       sources={k: sum((c.source or "import") == k for c in cs) for k in ("import", "seed", "auto")})
            for name, cs in sorted(sets.items())]


@router.post("/sets/{name}/import", response_model=EvalImportResult)
async def import_set(name: str, file: UploadFile = File(...), me: Staff = Depends(require_admin),
                     session: Session = Depends(get_session)) -> EvalImportResult:
    """导入评测集文件（.jsonl，一行一题；也接受 JSON 数组）。同编号的题覆盖，文件里没有了的题停用。"""
    name = name.strip()
    if not name or len(name) > 32:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "题库名 1～32 个字")
    raw = await file.read(MAX_IMPORT_BYTES + 1)
    if len(raw) > MAX_IMPORT_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "文件太大")
    try:
        text = raw.decode("utf-8-sig").strip()
        records = json.loads(text) if text.startswith("[") else [json.loads(ln) for ln in text.splitlines() if ln.strip()]
    except (UnicodeDecodeError, ValueError) as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"文件不是有效的 JSON Lines：{exc}") from exc
    if not all(isinstance(r, dict) for r in records):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "每一题应是一个 JSON 对象")
    try:
        counts = await run_in_threadpool(evaluate.import_cases, session, name, records, by=me.name)
    except EvalError as exc:
        session.rollback()
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    return EvalImportResult(name=name, **counts)


def _last_refresh(session: Session):
    cursor = session.get(SyncCursor, "eval_refresh")
    if cursor:
        try:
            return datetime.fromisoformat(cursor.value)
        except ValueError:
            pass
    return None


@router.get("/sets/{name}/versions")
def versions(name: str, limit: int = 30, session: Session = Depends(get_session)):
    rows = session.scalars(select(EvalSetVersion).where(EvalSetVersion.set_name == name)
                           .order_by(EvalSetVersion.version.desc()).limit(min(max(limit, 1), 100)))
    return [{k: getattr(v, k) for k in ("version", "created_at", "by", "added", "retired", "total", "areas", "note", "changes")} for v in rows]


@router.post("/sets/{name}/refresh")
def refresh_set(name: str, _: Staff = Depends(require_admin), session: Session = Depends(get_session)):
    if name != settings.eval_rolling_set:
        raise HTTPException(status.HTTP_409_CONFLICT, "只有滚动题库可以自动补题")
    return eval_refresh.refresh(session)


@router.get("/trend")
def trend(set_name: str, limit: int = 26, session: Session = Depends(get_session)):
    runs = session.scalars(select(EvalRun).where(EvalRun.set_name == set_name, EvalRun.status.in_(("done", "stopped")))
                           .order_by(EvalRun.started_at.desc())).all()
    out = []
    for run in runs:
        if run.areas:
            continue
        results = session.execute(select(EvalResult, EvalCase.area).join(EvalCase, EvalResult.case_id == EvalCase.id)
                                  .where(EvalResult.run_id == run.id)).all()
        done = len(results)
        if run.status == "stopped" and (not run.total or done / run.total < .9):
            continue
        areas = [{"area": area, "done": sum(a == area for _, a in results),
                  "passed": sum(a == area and r.passed is True for r, a in results)}
                 for area in evaluate.AREAS if any(a == area for _, a in results)]
        out.append({"run_id": run.id, "started_at": run.started_at, "started_by": run.started_by,
                    "set_version": run.set_version, "model": run.model, "note": run.note, "total": run.total,
                    "done": done, "passed": sum(r.passed is True for r, _ in results), "areas": areas})
        if len(out) >= min(max(limit, 1), 100):
            break
    return list(reversed(out))


@router.get("/runs", response_model=list[EvalRunOut])
def list_runs(limit: int = 20, session: Session = Depends(get_session)) -> list[EvalRunOut]:
    runs = session.scalars(select(EvalRun).order_by(EvalRun.started_at.desc()).limit(min(max(limit, 1), 100)))
    return [_out(session, r) for r in runs]


@router.post("/runs", response_model=EvalRunOut, status_code=status.HTTP_201_CREATED)
def start_run(body: EvalStartIn, me: Staff = Depends(require_admin),
              session: Session = Depends(get_session)) -> EvalRunOut:
    try:
        run = evaluate.start(session, body.set_name, body.areas, me.name, body.note)
    except EvalError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    session.refresh(run)
    return _out(session, run)


@router.post("/runs/{run_id}/stop", response_model=EvalRunOut)
def stop_run(run_id: uuid.UUID, _: Staff = Depends(require_admin),
             session: Session = Depends(get_session)) -> EvalRunOut:
    return _out(session, evaluate.stop(session, _run(session, run_id)))


@router.get("/runs/{run_id}", response_model=EvalRunDetail)
def run_detail(run_id: uuid.UUID, session: Session = Depends(get_session)) -> EvalRunDetail:
    run = _run(session, run_id)
    summary = evaluate.summarize(session, run)
    previous = None
    prev = evaluate.previous_run(session, run)
    if prev is not None:
        now, before = evaluate.passed_map(session, run.id), evaluate.passed_map(session, prev.id)
        both = now.keys() & before.keys()
        previous = EvalCompare(
            run_id=prev.id, started_at=prev.started_at,
            summary=[EvalBucket(**b) for b in evaluate.summarize(session, prev)["areas"]],
            better=sum(1 for k in both if now[k] and not before[k]),
            worse=sum(1 for k in both if before[k] and not now[k]))
    return EvalRunDetail.model_validate(run).model_copy(update={
        "done": _done(session, run.id), "summary": [EvalBucket(**b) for b in summary["areas"]],
        "kinds": [EvalBucket(**b) for b in summary["kinds"]], "previous": previous})


@router.get("/runs/{run_id}/results", response_model=list[EvalResultOut])
def run_results(run_id: uuid.UUID, session: Session = Depends(get_session)) -> list[EvalResultOut]:
    """这一轮的逐题结果，按题目顺序；还没跑到的题也列出来（done=false）。"""
    run = _run(session, run_id)
    results = {r.case_id: r for r in session.scalars(select(EvalResult).where(EvalResult.run_id == run.id))}
    cases = evaluate.selected_cases(session, run)
    listed = {c.id for c in cases}
    extra = results.keys() - listed  # 跑过之后被停用的题
    if extra:
        cases += list(session.scalars(select(EvalCase).where(EvalCase.id.in_(extra)).order_by(EvalCase.sort)))
    prev = evaluate.previous_run(session, run)
    before = evaluate.passed_map(session, prev.id) if prev else {}
    out = []
    for c in cases:
        r = results.get(c.id)
        fields = {}
        if r is not None:
            fields = {k: getattr(r, k) for k in ("error", "reply", "can_answer", "confidence", "needs_reply", "reason",
                                                  "knowledge", "knowledge_error", "retrieval_rank", "verdict",
                                                  "verdict_reason", "passed", "seconds")}
        out.append(EvalResultOut(
            case_id=c.id, code=c.code, source=c.source or "import", added_at=c.added_at, kind=c.kind, area=c.area, branch=c.branch, question=c.question, understood_question=r.question if r else None,
            context=c.context, expected=c.expected, must_not=c.must_not, reference=c.reference,
            expect_reply=c.expect_reply, data=c.data, done=r is not None, has_expected_docs=bool(c.expected_keys),
            previous_passed=before.get(c.id), **fields))
    return out
