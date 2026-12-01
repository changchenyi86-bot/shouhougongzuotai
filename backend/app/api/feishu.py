from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app import auth, routing
from app.channels.feishu import listener
from app.channels.feishu.sync import receive_allowed, sync_chat
from app.db import get_session
from app.models import Channel, FeishuChat, Message, Staff

router = APIRouter(prefix='/api/feishu', dependencies=[Depends(auth.current_staff)])


@router.get('/chats')
def chats(session: Session = Depends(get_session)):
    rows = []
    for chat in session.scalars(select(FeishuChat)):
        count, last = session.execute(select(func.count(Message.id), func.max(Message.sent_at)).where(
            Message.channel == Channel.FEISHU, Message.group_id == chat.chat_id)).one()
        owner = routing.owner_of(session, Channel.FEISHU, chat.chat_id)
        rows.append(dict(chat_id=chat.chat_id, name=chat.name, bot_name=listener.bot_name(chat.app_id),
                         receiving=receive_allowed(chat.chat_id), external=chat.external, bot_in=chat.bot_in,
                         joined_at=chat.joined_at, left_at=chat.left_at, last_synced_at=chat.last_synced_at,
                         last_error=chat.last_error, message_count=count, last_message_at=last,
                         owner={'id': str(owner.id), 'name': owner.name} if owner else None))
    rows.sort(key=lambda x: x['last_message_at'].timestamp() if x['last_message_at'] else 0, reverse=True)
    return rows


@router.post('/chats/{chat_id}/sync')
def sync(chat_id: str, _: Staff = Depends(auth.require_admin), session: Session = Depends(get_session)):
    if not session.get(FeishuChat, chat_id):
        raise HTTPException(404, '飞书群不存在')
    try:
        return {'created': sync_chat(session, chat_id)}
    except Exception as exc:
        session.rollback()
        raise HTTPException(502, f'飞书同步失败：{exc}') from exc
