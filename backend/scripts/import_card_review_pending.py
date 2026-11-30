"""Import unreviewed legacy cards as manual-review candidates; default is read-only."""
import argparse
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# 先导入 app：它会预载会话存档 SDK，必须早于 SQLAlchemy 等 C 扩展，否则在开了会话存档的容器里一启动就崩溃
from app import db
from app.ai import auto_review
from app.models import CandidateStatus, KnowledgeCandidate
from sqlalchemy import select

SOURCE = '旧纠错卡导入'


def read_inputs(package_path, events_path):
    package = json.loads(Path(package_path).read_text(encoding='utf-8'))
    if not isinstance(package, dict) or not isinstance(package.get('cards'), list) or not isinstance(package.get('pending'), list):
        raise ValueError('卡片包格式有误。')
    events = []
    for line in Path(events_path).read_text(encoding='utf-8').splitlines():
        if line.strip():
            event = json.loads(line)
            if isinstance(event, dict):
                events.append(event)
    reviewed = {e.get('cardId') for e in events if e.get('type') == 'review'}
    answered = {e.get('cardId') for e in events if e.get('type') == 'answer'}
    cards = [c for c in package['cards'] if c.get('card_id') not in reviewed]
    pending = [c for c in package['pending'] if c.get('card_id') not in answered]
    return package, events, cards, pending


def build(card):
    card_id = str(card.get('card_id') or '').strip()
    question = str(card.get('question') or '').strip()
    answer = str(card.get('answer') or '').strip()
    if not card_id or not question or not answer:
        raise ValueError('卡片缺少编号、问题或答案。')
    kind = card.get('kind') if card.get('kind') in ('how_to', 'fact', 'troubleshoot', 'not_supported') else 'how_to'
    # Keep the complete original and show readable restrictions to the reviewer.
    def readable(value):
        if isinstance(value, list):
            return '；'.join(readable(v) for v in value)
        if isinstance(value, dict):
            return '，'.join(str(v) for v in value.values() if v)
        return str(value or '')
    parts = [SOURCE, '编号：' + card_id]
    for key, label in (('visibility', '可见范围'), ('internal_note', '内部说明'),
                       ('not_applicable', '不适用'), ('must_not', '禁止事项'), ('sources', '来源'),
                       ('versions', '版本'), ('gaps', '待补充')):
        value = readable(card.get(key))
        if value:
            parts.append(label + '：' + value)
    reason = '；'.join(parts)
    return KnowledgeCandidate(suggestion_id=None, status=CandidateStatus.PENDING, title=str(card.get('title') or question[:80])[:256],
        question=question, answer=answer, branch='有数' if card.get('product') == 'bi' else '通用',
        kind=kind, module=str(card.get('module') or '')[:64], reason=reason, legacy_card=card,
        # 旧卡没有客户原话和实际回复，这两栏留空，免得审核时误当成客户原话
        customer_question='', customer_reply='', author=str(card.get('author') or '')[:64] or None,
        confirmed_by=SOURCE, confirmed_at=datetime.now(timezone.utc), auto_state='manual')


def import_cards(session, cards):
    counts = Counter()
    for card in cards:
        try:
            cand = build(card)
        except (TypeError, ValueError):
            counts['invalid'] += 1
            continue
        # Exact source ID or the same Q&A in any state must not be inserted twice.
        existing = session.scalar(select(KnowledgeCandidate.id).where(
            (KnowledgeCandidate.legacy_card['card_id'].as_string() == str(card['card_id'])) |
            ((KnowledgeCandidate.question == cand.question) & (KnowledgeCandidate.answer == cand.answer))))
        if existing or auto_review.find_duplicate(session, cand):
            counts['duplicate'] += 1
            continue
        session.add(cand)
        session.flush()
        counts['imported'] += 1
    return counts


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--package', required=True)
    parser.add_argument('--events', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--apply', action='store_true')
    mode.add_argument('--dry-run', action='store_true', help='只统计和预览（默认）')
    args = parser.parse_args()
    package, events, cards, pending = read_inputs(args.package, args.events)
    print(f"卡片 {len(package['cards'])}，已审核 {len(package['cards']) - len(cards)}，未审核 {len(cards)}；"
          f"待补 {len(package['pending'])}，已回答 {len(package['pending']) - len(pending)}，未回答 {len(pending)}；"
          f"事件 {len(events)}（审核 {sum(e.get('type') == 'review' for e in events)}，回答 {sum(e.get('type') == 'answer' for e in events)}）。")
    valid = []
    for card in cards:
        try:
            valid.append(build(card))
        except (TypeError, ValueError):
            pass
    print(f'未审核卡中可导入 {len(valid)}，缺少编号、问题或答案 {len(cards)-len(valid)}；无答案待补项不导入。')
    for cand in valid[:3]:
        print(f'摘要：{cand.title[:80]} | {cand.question[:100]}')
    if not args.apply:
        print('试运行，未写入；实际查重在 --apply 时进行。')
        return
    with db.SessionLocal() as session:
        counts = import_cards(session, cards)
        session.commit()
    print(f"写入 {counts['imported']}，重复跳过 {counts['duplicate']}，格式无效 {counts['invalid']}。")


if __name__ == '__main__':
    main()
