"""补存档中尚未入库的单聊；默认只预览。"""
import app  # SDK 必须在 sqlalchemy 之前初始化

import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app import db, routing
from app.channels.wecom import media, single
from app.channels.wecom.archive import CURSOR_KEY, get_syncer, mark_recalled, sender_kind, single_message
from app.ingest import save_message
from app.models import Channel, CustomerGroupLink, Message, SendAgent, SyncCursor


def run(syncer, session, apply=False, open_hours=72, since_hours=None):
    """since_hours：只补这么多小时以内的单聊消息（不给就补存档里留着的全部，约 5 天）。"""
    since = datetime.now(timezone.utc) - timedelta(hours=since_hours) if since_hours else None
    cursor = session.get(SyncCursor, CURSOR_KEY)
    stop = int(cursor.value) if cursor else 0
    accounts = {a.account_id: a.account_name for a in session.scalars(select(SendAgent)) if a.account_id}
    seq = 0
    imported, by_account, latest, matched, recalls = 0, Counter(), {}, set(), []
    seen, imported_groups = set(), set()
    while seq < stop:
        items = syncer.client.get_chat_data(seq, syncer._batch_size)
        if not items:
            break
        for item in items:
            item_seq = int(item['seq'])
            if item_seq > stop:
                break
            if str(item.get('publickey_ver')) in syncer._skip_versions:
                continue
            record = syncer._decrypt(item)
            if record.get('action') == 'recall':
                recalls.append(record)
                continue
            if since and record.get('msgtime', 0) / 1000 < since.timestamp():
                continue
            data = single_message(session, record, accounts, syncer.directory)
            if not data or data.external_id in seen:
                continue
            seen.add(data.external_id)
            exists = session.scalar(select(Message.id).where(Message.channel == Channel.WECOM,
                                                               Message.external_id == data.external_id))
            group_id = data.group_id
            if group_id not in latest:
                single.resolve_customer(session, group_id)
                link = session.get(CustomerGroupLink, (Channel.WECOM, group_id))
                if link and link.customer:
                    matched.add(group_id)
                if apply:
                    single.fill_owner(session, group_id)
            old = latest.get(group_id)
            if old is None or data.sent_at > old.sent_at:
                latest[group_id] = data
            if exists:
                continue
            imported += 1
            imported_groups.add(group_id)
            by_account[single.parse(group_id)[0]] += 1
            if apply:
                msg, created = save_message(session, data)
                if created and media.wants_media(msg):
                    media.submit(msg.id)
        next_seq = max(int(i['seq']) for i in items)
        if next_seq <= seq:
            break
        seq = next_seq
        if len(items) < syncer._batch_size:
            break
    recalled_ids = {(r.get('revoke') or {}).get('pre_msgid') for r in recalls}
    if apply:
        for record in recalls:
            pre = (record.get('revoke') or {}).get('pre_msgid')
            target = session.scalar(select(Message).where(Message.channel == Channel.WECOM, Message.external_id == pre))
            if not target or not single.is_single(target.group_id):
                continue
            msg = mark_recalled(session, record)
            if msg:
                from app import send_queue
                send_queue.note_archive_recall(session, msg)
        session.commit()
    cutoff = datetime.now(timezone.utc) - timedelta(hours=open_hours)
    to_open = []
    for group_id, data in latest.items():
        existing = session.scalar(select(Message).where(Message.channel == Channel.WECOM,
            Message.group_id == group_id).order_by(Message.sent_at.desc(), Message.id.desc()).limit(1))
        last_at = existing.sent_at if existing else None
        if last_at and last_at.tzinfo is None:
            last_at = last_at.replace(tzinfo=timezone.utc)
        sender = existing.sender_id if existing and last_at >= data.sent_at else data.sender_id
        sent_at = max(last_at, data.sent_at) if last_at else data.sent_at
        recalled = existing.recalled_at is not None if existing and last_at >= data.sent_at else data.external_id in recalled_ids
        if sender_kind(sender) != 'internal' and sent_at >= cutoff and not recalled and not routing.current(session, Channel.WECOM, group_id):
            to_open.append((group_id, sent_at))
    if apply:
        for group_id, at in to_open:
            routing.open_conversation(session, Channel.WECOM, group_id, at)
        session.commit()
    else:
        session.rollback()
    return {'messages': imported, 'chats': len(imported_groups), 'accounts': dict(by_account),
            'matched_customers': len(matched), 'open_conversations': len(to_open)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--open-hours', type=float, default=72, help='最后一条是客户发的、在这么多小时内的单聊开会话')
    parser.add_argument('--since-hours', type=float, default=None, help='只补这么多小时以内的消息，默认存档里留着的全部')
    args = parser.parse_args()
    syncer = get_syncer()
    if syncer is None:
        parser.error('未配置会话存档')
    with db.SessionLocal() as session:
        result = run(syncer, session, args.apply, args.open_hours, args.since_hours)
    print(('已导入' if args.apply else '预览：将导入'), result)


if __name__ == '__main__':
    main()
