"""团队设置 · 告警：各通道现在的状态、泡泡告警接收人和规则、测试和演练、最近发过的告警。只给管理员。"""

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import monitor, popo
from app.auth import require_admin
from app.config import settings
from app.db import get_session
from app.models import AlertEvent, AlertState, Staff

router = APIRouter(prefix="/api/monitor", dependencies=[Depends(require_admin)])

GROUPS = ["企业微信", "钉钉", "飞书", "EP", "AI", "定时任务", "演练"]


class SettingsIn(BaseModel):
    receivers: list[str] | None = None
    after_minutes: int | None = Field(None, ge=1, le=120)
    repeat_minutes: int | None = Field(None, ge=5, le=1440)


class MuteIn(BaseModel):
    muted: bool


class DrillIn(BaseModel):
    minutes: int = Field(3, ge=2, le=30)


def _people(session: Session) -> list[dict]:
    """有公司邮箱的在职同事（成员资料里填的，或用网易账号登录时公司给的），给「加接收人」下拉用。"""
    out = []
    for s in session.scalars(select(Staff).where(Staff.active.is_(True)).order_by(Staff.name)).all():
        email = s.email or (s.sso_account.email if s.sso_account else None)
        if not email and s.sso_account and s.sso_account.subject:
            email = s.sso_account.subject
        try:
            email = popo.normalize(email) if email else None
        except ValueError:
            email = None
        if email:
            out.append({"name": s.name, "email": email})
    return out


def overview(session: Session) -> dict:
    rows = session.scalars(select(AlertState)).all()
    silent = monitor.muted(session)
    order = {g: i for i, g in enumerate(GROUPS)}
    rows.sort(key=lambda r: (order.get(r.group, len(GROUPS)), (r.shown or r.status) == "off", r.key))
    items = [{"key": r.key, "group": r.group, "name": r.name, "status": r.shown or r.status, "detail": r.detail,
              "since": r.since, "checked_at": r.checked_at, "notified_at": r.notified_at,
              "notify_count": r.notify_count or 0, "muted": r.key in silent} for r in rows]
    events = session.scalars(select(AlertEvent).order_by(AlertEvent.created_at.desc(), AlertEvent.id.desc()).limit(20)).all()
    drill = monitor.get_setting(session, "drill")
    run = monitor.last_run()
    return {
        "items": items,
        "checked_at": run["at"] or max((r.checked_at for r in rows if r.checked_at), default=None),
        "check_error": run["error"],
        "interval_seconds": settings.monitor_interval_seconds,
        "enabled": settings.monitor_enabled,
        "receivers": monitor.receivers(session),
        "people": _people(session),
        "after_minutes": int(monitor.after_minutes(session)),
        "repeat_minutes": int(monitor.repeat_minutes(session)),
        "repeat_max_minutes": settings.monitor_repeat_max_minutes,
        "popo_ready": popo.ready(),
        "link": monitor.link(),
        "drill": drill if isinstance(drill, dict) else None,
        "events": [{"id": e.id, "created_at": e.created_at, "kind": e.kind, "title": e.title, "body": e.body,
                    "receivers": e.receivers or [], "ok": e.ok, "error": e.error} for e in events],
    }


@router.get("")
def get_overview(session: Session = Depends(get_session)) -> dict:
    return overview(session)


@router.put("/settings")
def save_settings(body: SettingsIn, staff: Staff = Depends(require_admin), session: Session = Depends(get_session)) -> dict:
    if body.receivers is not None:
        emails = []
        for raw in body.receivers:
            if not raw.strip():
                continue
            try:
                email = popo.normalize(raw)
            except ValueError as exc:
                raise HTTPException(422, f"「{raw}」不是公司邮箱：{exc}") from None
            if email not in emails:
                emails.append(email)
        if len(emails) > 20:
            raise HTTPException(422, "接收人最多 20 个")
        monitor.set_setting(session, "receivers", emails, staff.name)
    if body.after_minutes is not None:
        monitor.set_setting(session, "after_minutes", body.after_minutes, staff.name)
    if body.repeat_minutes is not None:
        monitor.set_setting(session, "repeat_minutes", body.repeat_minutes, staff.name)
    session.commit()
    return overview(session)


@router.put("/items/{key:path}/mute")
def mute(key: str, body: MuteIn, staff: Staff = Depends(require_admin), session: Session = Depends(get_session)) -> dict:
    keys = monitor.muted(session)
    if body.muted:
        keys.add(key)
    else:
        keys.discard(key)
    monitor.set_setting(session, "muted", sorted(keys), staff.name)
    session.commit()
    return overview(session)


@router.post("/test")
def test(staff: Staff = Depends(require_admin), session: Session = Depends(get_session)) -> dict:
    event = monitor.send_test(session, staff.name)
    if not event.ok:
        raise HTTPException(502, f"测试告警没发出去：{event.error}")
    return overview(session)


@router.post("/drill")
def start_drill(body: DrillIn, staff: Staff = Depends(require_admin), session: Session = Depends(get_session)) -> dict:
    current = monitor.get_setting(session, "drill")
    if isinstance(current, dict) and current.get("until"):
        raise HTTPException(409, "已经在演练了，等它结束或先点「结束演练」")
    t = monitor.now()
    monitor.set_setting(session, "drill", {"started": t.isoformat(), "until": (t + timedelta(minutes=body.minutes)).isoformat(),
                                           "by": staff.name}, staff.name)
    session.commit()
    return overview(session)


@router.delete("/drill")
def stop_drill(staff: Staff = Depends(require_admin), session: Session = Depends(get_session)) -> dict:
    """提前结束演练：到下一轮检查时按恢复处理（报过的会再发一张「已恢复」）。"""
    current = monitor.get_setting(session, "drill")
    if not isinstance(current, dict) or not current.get("until"):
        raise HTTPException(409, "现在没有在演练")
    t = monitor.now()
    if datetime.fromisoformat(current["until"]) > t:
        monitor.set_setting(session, "drill", {**current, "until": t.isoformat()}, staff.name)
        session.commit()
    return overview(session)


@router.post("/check")
def check_now(session: Session = Depends(get_session)) -> dict:
    """马上检查一轮（该报的照常报），不用等下一分钟。"""
    monitor.run_once()
    session.expire_all()
    return overview(session)
