"""给渠道不给真名的人填真名（管理员）。见 app/channels/feishu/names.py。"""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import auth
from app.db import get_session
from app.models import Channel, Message, SenderAlias, Staff

router = APIRouter(prefix="/api/sender-aliases", dependencies=[Depends(auth.require_admin)])


class SenderAliasIn(BaseModel):
    channel: Channel = Channel.FEISHU
    sender_id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=64)


class SenderAliasOut(BaseModel):
    channel: Channel
    sender_id: str
    name: str
    masked: str | None = None
    changed: int = Field(default=0, description="跟着改好的消息条数")


@router.post("", response_model=SenderAliasOut)
def set_alias(body: SenderAliasIn, staff: Staff = Depends(auth.require_admin),
              session: Session = Depends(get_session)) -> SenderAliasOut:
    """填真名：之后这个人说的话、别人 @ 他、引用他的话都显示真名，已收到的消息一起改好。"""
    from app.channels.feishu import names, sync

    if body.channel != Channel.FEISHU:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "目前只有飞书需要填真名")
    sender_id, name = body.sender_id.strip(), body.name.strip()
    if not name or names.is_masked(name):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "请填这个人的真名")
    shown = set(session.scalars(select(Message.sender_name).where(
        Message.channel == Channel.FEISHU, Message.sender_id == sender_id, Message.sender_name.is_not(None)).distinct()))
    alias = session.get(SenderAlias, (Channel.FEISHU, sender_id))
    if alias is None:
        if not shown:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "飞书群里没见过这个人说话")
        alias = SenderAlias(channel=Channel.FEISHU, sender_id=sender_id,
                            masked=next((n for n in shown if names.is_masked(n)), None))
        session.add(alias)
    old = shown | {alias.name, alias.masked}
    alias.name, alias.set_by, alias.set_at = name, staff.name, datetime.now(timezone.utc)
    session.flush()
    names.refresh(session)
    changed = sync.apply_alias(session, sender_id, old - {name})
    session.commit()
    return SenderAliasOut(channel=alias.channel, sender_id=sender_id, name=name, masked=alias.masked, changed=changed)
