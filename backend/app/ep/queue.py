from datetime import timedelta

from sqlalchemy import delete, select, update

from app import db
from app.config import settings
from app.ep.client import now
from app.models import EpJob, SendAgent


def seen(session, agent_id):
    agent = session.get(SendAgent, agent_id)
    if agent is None:
        agent = SendAgent(agent_id=agent_id)
        session.add(agent)
    agent.ep_seen_at = now()
    session.commit()


def claim(session, agent_id):
    # 单条条件更新保证不同进程也不会领取同一任务。
    candidate = select(EpJob.id).where(EpJob.status == 'queued').order_by(EpJob.created_at, EpJob.id).limit(1).scalar_subquery()
    job_id = session.execute(update(EpJob).where(EpJob.id == candidate, EpJob.status == 'queued')
                             .values(status='running', agent_id=agent_id, claimed_at=now()).returning(EpJob.id)).scalar_one_or_none()
    session.commit()
    return session.get(EpJob, job_id) if job_id else None


def sweep():
    with db.SessionLocal() as session:
        current = now()
        session.execute(update(EpJob).where(EpJob.status == 'running', EpJob.claimed_at < current - timedelta(seconds=settings.ep_timeout_seconds + 60))
                        .values(status='failed', error='发送电脑没交回结果', finished_at=current))
        session.execute(delete(EpJob).where(EpJob.created_at < current - timedelta(days=3)))
        session.commit()
