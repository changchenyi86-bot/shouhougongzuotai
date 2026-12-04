from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app import auth, routing
from app.channels.dingtalk import listener, login
from app.channels.dingtalk.sync import receive_allowed, sync_chat
from app.config import settings
from app.db import get_session
from app.models import Channel, DingTalkChat, Message, Staff

router = APIRouter(prefix='/api/dingtalk', dependencies=[Depends(auth.current_staff)])


def _enabled():
    if not settings.dingtalk_enabled:
        raise HTTPException(409, '钉钉未启用')


@router.get('/status')
def status():
    state = listener.status()
    return {**state, 'allow_chats': [x.strip() for x in settings.dingtalk_send_allow_chats.split(',') if x.strip()],
            'receive_chats': [x.strip() for x in settings.dingtalk_receive_chats.split(',') if x.strip()],
            'login': login.status()}


@router.get('/chats')
def chats(session: Session = Depends(get_session)):
    if not settings.dingtalk_enabled:
        return []  # 没开时页面每 30 秒刷新一次，给空列表，不要报错
    rows = []
    for chat in session.scalars(select(DingTalkChat)):
        count, last = session.execute(select(func.count(Message.id), func.max(Message.sent_at)).where(
            Message.channel == Channel.DINGTALK, Message.group_id == chat.cid)).one()
        owner = routing.owner_of(session, Channel.DINGTALK, chat.cid)
        rows.append(dict(cid=chat.cid, name=chat.name, external=chat.external, member_count=chat.member_count,
                         in_group=chat.in_group, joined_at=chat.joined_at, left_at=chat.left_at,
                         last_synced_at=chat.last_synced_at, last_error=chat.last_error, message_count=count,
                         last_message_at=last, receiving=receive_allowed(chat.cid, chat),
                         owner={'id': str(owner.id), 'name': owner.name} if owner else None))
    rows.sort(key=lambda x: x['last_message_at'].timestamp() if x['last_message_at'] else 0, reverse=True)
    return rows


@router.post('/chats/{cid}/sync')
def sync(cid: str, _: Staff = Depends(auth.require_admin), session: Session = Depends(get_session)):
    _enabled()
    if not session.get(DingTalkChat, cid):
        raise HTTPException(404, '钉钉群不存在')
    try:
        return {'created': sync_chat(session, cid)}
    except Exception as exc:
        session.rollback()
        raise HTTPException(502, f'钉钉同步失败：{exc}') from exc


@router.get('/login')
def login_status():
    _enabled()
    return login.status()


@router.post('/login')
def start_login(_: Staff = Depends(auth.require_admin)):
    _enabled()
    return login.start_login()


@router.post('/logout')
def logout(_: Staff = Depends(auth.require_admin)):
    _enabled()
    try:
        login.logout()
    except Exception as exc:
        raise HTTPException(502, f'退出钉钉登录失败：{exc}') from exc
    return {'ok': True}
