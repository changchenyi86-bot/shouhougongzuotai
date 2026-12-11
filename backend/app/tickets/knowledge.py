"""工单结案草稿与候选知识。"""
import logging
from fastapi import HTTPException
from sqlalchemy import select

from app import db
from app.ai import usage
from app.ai.llm import get_provider
from app.models import (Attachment, CandidateStatus, KnowledgeCandidate, Message, SendStatus, SendTask, Staff,
                        Suggestion, Ticket, TicketEvent, TicketLink)
from app.tickets.schemas import ReplyDraft, SolutionDraft, TicketKnowledge
from app.tickets.sla import utc
from app.tickets.views import ids

log = logging.getLogger(__name__)


def _context(session, ticket):
    events = session.scalars(select(TicketEvent).where(TicketEvent.ticket_id == ticket.id).order_by(TicketEvent.at)).all()
    links = session.scalars(select(TicketLink).where(TicketLink.ticket_id == ticket.id)).all()
    source_ids = ids(ticket.source_message_ids)
    for link in links:
        source_ids.extend(ids(link.source_message_ids))
    messages = session.scalars(select(Message).where(Message.id.in_(source_ids)).order_by(Message.sent_at)).all()
    linked_attachment_ids = [item for event in events if event.kind == "linked"
                             for item in ids((event.data or {}).get("attachment_ids", []))]
    hidden = set(ids(ticket.hidden_attachment_ids))  # 建单人去掉的图不算
    attachment_ids = [a for a in dict.fromkeys(ids(ticket.attachment_ids) + linked_attachment_ids +
                                               [m.attachment_id for m in messages if m.attachment_id]) if a not in hidden]
    attachments = session.scalars(select(Attachment).where(Attachment.id.in_(attachment_ids))).all() if attachment_ids else []
    groups = [(ticket.channel, ticket.group_id)] + [(link.channel, link.group_id) for link in links]
    suggestion_ids = [x for x in [ticket.source_suggestion_id, *(link.suggestion_id for link in links)] if x]
    replies = []
    for channel, group_id in groups:
        if channel and group_id and suggestion_ids:
            replies.extend(session.scalars(select(SendTask).where(
                SendTask.channel == channel, SendTask.group_id == group_id,
                SendTask.status.in_([SendStatus.SENT, SendStatus.MANUAL]), SendTask.suggestion_id.in_(suggestion_ids)
            ).order_by(SendTask.created_at)).all())
    sug = session.get(Suggestion, ticket.source_suggestion_id) if ticket.source_suggestion_id else None
    return (f"标题：{ticket.title}\n正文：{ticket.body}\n方案：{ticket.solution or ''}\n"
            + "\n".join(f"处理记录：{e.text}" for e in events)
            + "\n".join(f"聊天：{m.sender_name or m.sender_id}：{m.content}" for m in messages)
            + "\n".join(f"附件识别：{a.filename}：{a.extracted_text}" for a in attachments if a.extracted_text)
            + "\n".join(f"发给客户：{reply.content}" for reply in replies)
            + (f"\n客户实际回复：{sug.final_content or ''}" if sug else ""))


def _draft(session, ticket, schema, instruction):
    try:
        with usage.scope(channel=ticket.channel.value if ticket.channel else None, group_id=ticket.group_id,
                         group_name=ticket.group_name):
            output, _ = get_provider().generate(instruction, _context(session, ticket), schema)
        return output
    except Exception as exc:
        log.warning("工单草稿生成失败：%s", type(exc).__name__)
        raise HTTPException(502, "工单草稿生成失败，请手工填写") from exc


def draft_solution(session, ticket):
    return _draft(session, ticket, SolutionDraft, "依据工单事实写结案方案，包含问题、原因、处理办法、适用产品和版本。没有依据写待补充，不要编造。").solution


def draft_reply(session, ticket):
    return _draft(session, ticket, ReplyDraft, "依据处理记录写给客户的简短口语回复，不承诺时间，不编造没有依据的处理结论。").reply


def generate_candidate(ticket_id, solved_at):
    try:
        with db.SessionLocal() as session:
            ticket = session.get(Ticket, ticket_id)
            if not ticket or ticket.status != "solved" or utc(ticket.solved_at) != utc(solved_at):
                return
            old = session.get(KnowledgeCandidate, ticket.candidate_id) if ticket.candidate_id else None
            if old and old.status not in (CandidateStatus.PENDING, CandidateStatus.NOT_GENERAL):
                return
            prompt = _context(session, ticket)
            with usage.scope(channel=ticket.channel.value if ticket.channel else None, group_id=ticket.group_id,
                             group_name=ticket.group_name):
                generated, _ = get_provider().generate("判断工单是否为通用问题，将正文和方案整理成问答，不编造事实。", prompt, TicketKnowledge)
            ticket = session.get(Ticket, ticket_id, with_for_update=True)
            session.refresh(ticket)
            if ticket.status != "solved" or not ticket.solved_at or utc(ticket.solved_at) != utc(solved_at):
                return
            cand = session.get(KnowledgeCandidate, ticket.candidate_id, with_for_update=True) if ticket.candidate_id else None
            if cand and cand.status not in (CandidateStatus.PENDING, CandidateStatus.NOT_GENERAL):
                return
            sug = session.get(Suggestion, ticket.source_suggestion_id) if ticket.source_suggestion_id else None
            if cand is None:
                existing = session.scalar(select(KnowledgeCandidate.id).where(KnowledgeCandidate.suggestion_id == sug.id)) if sug else None
                cand = KnowledgeCandidate(ticket_id=ticket.id, suggestion_id=sug.id if sug and not existing else None)
                session.add(cand)
            for key in ("title", "question", "answer", "branch", "kind", "module", "reason"):
                setattr(cand, key, getattr(generated, key))
            cand.title = cand.title[:256]
            cand.module = cand.module[:64]
            if cand.branch not in ("有数", "知数", "数据中台", "通用"):
                cand.branch = "通用"
            if cand.kind not in ("how_to", "fact", "troubleshoot", "not_supported"):
                cand.kind = "troubleshoot"
            cand.status = CandidateStatus.PENDING if generated.general else CandidateStatus.NOT_GENERAL
            cand.auto_state, cand.auto_flags, cand.auto_note = "manual", ["ticket"], f"来自工单 {ticket.number}"
            cand.customer_question, cand.customer_reply = ticket.body, ticket.solution or ""
            cand.ai_suggestion, cand.group_name = sug.content if sug else None, ticket.group_name
            assignee = session.get(Staff, ticket.assignee_id) if ticket.assignee_id else None
            cand.author = assignee.name if assignee else None
            session.flush()
            ticket.candidate_id = cand.id
            session.commit()
    except Exception as exc:
        log.warning("工单结案生成候选知识失败：工单 %s，错误类型 %s", ticket_id, type(exc).__name__)
