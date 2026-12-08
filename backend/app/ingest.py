"""消息入库的统一入口：去重写入，新消息触发 AI 回复建议。"""

from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import GroupName, Message
from app.schemas import MessageIn


def _find(session: Session, data: MessageIn) -> Message | None:
    return session.scalar(
        select(Message).where(Message.channel == data.channel, Message.external_id == data.external_id)
    )


def save_message(session: Session, data: MessageIn) -> tuple[Message, bool]:
    """写入消息，返回 (消息, 是否新建)。同一 channel + external_id 只入库一次。"""
    existing = _find(session, data)
    if existing:
        return existing, False
    if not data.group_name:
        # 渠道查不到群名时，用技术支持在工作台里填的
        manual = session.get(GroupName, (data.channel, data.group_id))
        if manual:
            data = data.model_copy(update={"group_name": manual.name})
    msg = Message(**data.model_dump())
    session.add(msg)
    try:
        session.commit()
    except IntegrityError:
        # 渠道并发重试回调：另一请求已先写入同一条消息
        session.rollback()
        existing = _find(session, data)
        if existing is None:
            raise
        return existing, False
    return msg, True


def _is_recent(msg: Message) -> bool:
    """首次接入时会导入历史消息，只为近期消息生成建议，避免大量调用模型、塞满收件箱。"""
    sent = msg.sent_at if msg.sent_at.tzinfo else msg.sent_at.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - sent <= timedelta(minutes=settings.ai_suggest_max_age_minutes)


def ingest(session: Session, data: MessageIn) -> tuple[Message, bool]:
    """入库，并对需要回复的新消息异步生成 AI 建议。返回 (消息, 是否新建)。"""
    from app.ai import worker
    from app.channels import ADAPTERS

    from app import reach, routing

    from app.ai.suggest import joins_round

    msg, created = save_message(session, data)
    if not created:
        return msg, created
    # 企业微信群里接入工作台的发送号一个都不在（如只有还没接入的平台-小帆在的群）：工作台回不了，
    # 消息照常存，但不开会话、不分给人、不生成 AI 建议；号被移出群时，进行中的会话随之结束（见 app/reach.py）
    reach.note(msg)
    unreachable = reach.unreachable(session, msg.channel, msg.group_id)
    if unreachable:
        reach.release_group(session, msg.channel, msg.group_id)
    if not ADAPTERS[msg.channel].is_customer(msg):
        # 我方在群里说了话（工作台发的、同事直接在企业微信等里回的）：之前客户发的都算已回复
        from app import answered

        answered.after_our_message(session, msg)
        return msg, created
    if unreachable:
        return msg, created
    if _is_recent(msg) and (ADAPTERS[msg.channel].needs_reply(msg) or joins_round(session, msg)):
        # 群里没有进行中的会话就开一个，按分流规则分给人
        routing.open_conversation(session, msg.channel, msg.group_id, msg.sent_at)
        if settings.ai_duty_enabled and routing.duty_pair(session, msg.channel, msg.group_id):
            worker.enqueue(msg.id, duty_pending=True)
        else:
            worker.enqueue(msg.id)
    return msg, created
