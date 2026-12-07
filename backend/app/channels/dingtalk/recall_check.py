"""对一遍钉钉群找撤回：库里有、消息列表里已经没有的就是在钉钉里撤回了。默认只列出来不改，加 --apply 才标成已撤回。

上线前在正式环境预演用（后台每分钟、每轮对账会自己做同样的事）：
    python -m app.channels.dingtalk.recall_check --hours 72
"""
import argparse
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app import db
from app.channels.dingtalk import events, sync
from app.channels.dingtalk.dws import BEIJING
from app.models import DingTalkChat


def check(session, chat, hours, apply=False):
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    started = datetime.now(timezone.utc)
    state, listed = {}, set()
    for obj in sync.client.list_messages(chat.cid, since, state=state):
        mid = events.message_id(obj)
        if mid is None:
            state['unidentified'] = True
        listed.add(mid)
    missing, total, doubtful = sync.recall_candidates(session, chat.cid, since, listed, state, started)
    listed.discard(None)
    print(f'【{chat.name}】列表 {len(listed)} 条，库里比对范围内 {total} 条，拉全了={bool(state.get("complete"))}，'
          f'列表里没有的 {len(missing)} 条' + ('（对不上太多，后台不会标）' if doubtful else '')
          + ('（有认不出编号的消息，这轮不判）' if state.get('unidentified') else ''))
    for m in missing:
        print(f'    {m.sent_at.astimezone(BEIJING):%m-%d %H:%M:%S}  {m.sender_name or m.sender_id}  {(m.content or "")[:20]}')
    if apply and missing and not doubtful:
        for m in missing:
            sync.recall_event(session, m.external_id)
        print(f'    已标成已撤回 {len(missing)} 条')
    return missing, doubtful


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hours', type=float, default=24, help='回看多少小时（默认 24）')
    parser.add_argument('--apply', action='store_true', help='把找到的标成已撤回（默认只列出来）')
    args = parser.parse_args(argv)
    with db.SessionLocal() as session:
        chats = session.scalars(select(DingTalkChat).where(DingTalkChat.in_group.is_(True)).order_by(DingTalkChat.name)).all()
        for chat in chats:
            if sync.receive_allowed(chat.cid, chat):
                check(session, chat, args.hours, args.apply)


if __name__ == '__main__':
    main()
