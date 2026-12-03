"""同事的个人微信名单（管理员维护）。见 app/colleagues.py。"""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app import auth, colleagues
from app.db import get_session
from app.models import Channel, ColleagueAccount, Message, Staff
from app.schemas import ColleagueAccountIn, ColleagueAccountOut, ColleagueAdded, ColleagueCandidate

router = APIRouter(prefix="/api/colleague-accounts", dependencies=[Depends(auth.require_admin)])


@router.get("", response_model=list[ColleagueAccountOut])
def list_accounts(session: Session = Depends(get_session)) -> list[ColleagueAccount]:
    """名单：按同事处理的（人工标的、自动认出的）和管理员认定不是同事的。"""
    return session.query(ColleagueAccount).order_by(ColleagueAccount.created_at).all()


@router.get("/candidates", response_model=list[ColleagueCandidate])
def list_candidates(session: Session = Depends(get_session)) -> list[dict]:
    return colleagues.candidates(session)


def _upsert(session: Session, body: ColleagueAccountIn, staff: Staff, is_colleague: bool) -> ColleagueAccount:
    sender_id = body.sender_id.strip()
    if not sender_id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "缺少账号")
    acc = session.get(ColleagueAccount, (body.channel, sender_id))
    if acc is None:
        acc = ColleagueAccount(channel=body.channel, sender_id=sender_id, name="")
        session.add(acc)
    name = body.name.strip() or session.query(Message.sender_name).filter(
        Message.channel == body.channel, Message.sender_id == sender_id, Message.sender_name.is_not(None)
    ).order_by(Message.sent_at.desc()).limit(1).scalar() or acc.name or ""
    acc.name, acc.is_colleague, acc.source, acc.reason, acc.added_by = name[:128], is_colleague, "manual", None, staff.name
    acc.created_at = datetime.now(timezone.utc)  # 名单里显示最近一次认定的时间
    return acc


@router.post("", response_model=ColleagueAdded, status_code=status.HTTP_201_CREATED)
def add_account(body: ColleagueAccountIn, staff: Staff = Depends(auth.require_admin),
                session: Session = Depends(get_session)) -> ColleagueAdded:
    """标成同事：之后按我方处理，以前当成客户生成、还没处理的建议一起结束。"""
    acc = _upsert(session, body, staff, True)
    closed = colleagues.close_open_suggestions(session, body.channel, acc.sender_id, staff.name)
    session.commit()
    colleagues.refresh()
    return ColleagueAdded(account=ColleagueAccountOut.model_validate(acc), closed=closed)


@router.post("/not-colleague", response_model=ColleagueAccountOut)
def mark_not_colleague(body: ColleagueAccountIn, staff: Staff = Depends(auth.require_admin),
                       session: Session = Depends(get_session)) -> ColleagueAccount:
    """认定不是同事（按客户处理）：自动识别和候选都不再算它。已结束的建议不恢复。"""
    acc = _upsert(session, body, staff, False)
    session.commit()
    colleagues.refresh()
    return acc


@router.delete("/{channel}/{sender_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_account(channel: Channel, sender_id: str, session: Session = Depends(get_session)) -> None:
    """从名单删掉，回到默认：按渠道和自动识别规则判断。"""
    acc = session.get(ColleagueAccount, (channel, sender_id))
    if acc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "名单里没有这个账号")
    session.delete(acc)
    session.commit()
    colleagues.refresh()
