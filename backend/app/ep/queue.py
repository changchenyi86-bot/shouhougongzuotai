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
    candidate = select(EpJob.id).where(EpJob.status == 'queued').order_by(EpJob.created_at, EpJob.id).limit(1)
    if session.get_bind().dialect.name != 'sqlite':
        candidate = candidate.with_for_update(skip_locked=True)
    job_id = session.scalar(candidate)
    if job_id is not None:
        changed = session.execute(update(EpJob).where(EpJob.id == job_id, EpJob.status == 'queued')
                                  .values(status='running', agent_id=agent_id, claimed_at=now())).rowcount
        if not changed:
            job_id = None
    session.commit()
    return session.get(EpJob, job_id) if job_id else None


def sweep():
    with db.SessionLocal() as session:
        current = now()
        session.execute(update(EpJob).where(EpJob.status == 'running', EpJob.claimed_at < current - timedelta(seconds=settings.ep_timeout_seconds + 60))
                        .values(status='failed', error='发送电脑没交回结果', finished_at=current))
        session.execute(delete(EpJob).where(EpJob.created_at < current - timedelta(days=3)))
        session.commit()
