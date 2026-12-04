"""容器内运行：python -m app.channels.feishu.backfill_media [--days 30] [--apply]

补下载飞书富文本消息（一句话带截图）里的图片：12-04 前只显示「[图片]」没下载。默认只列出来，--apply 才下载，
下载后顺带识别图片内容（同步跑完再退出）。只补没挂附件、也没记过下载失败的。
"""

import argparse
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app import db
from app.channels.feishu import media
from app.config import settings
from app.models import Attachment, Channel, Message, MessageType


def pending(session, since):
    rows = session.scalars(select(Message).where(
        Message.channel == Channel.FEISHU, Message.msg_type == MessageType.TEXT, Message.attachment_id.is_(None),
        Message.media_error.is_(None), Message.recalled_at.is_(None), Message.sent_at >= since).order_by(Message.sent_at))
    return [m for m in rows if media.wants_media(m)]


def main() -> None:
    parser = argparse.ArgumentParser(description='补下载飞书富文本消息里的图片')
    parser.add_argument('--days', type=int, default=30, help='补最近几天的，默认 30')
    parser.add_argument('--apply', action='store_true', help='真的下载（不加只列出来）')
    args = parser.parse_args()
    since = datetime.now(timezone.utc) - timedelta(days=args.days)
    with db.SessionLocal() as session:
        items = [(m.id, m.group_name, m.sent_at, m.content) for m in pending(session, since)]
    print(f'要补的 {len(items)} 条')
    for _, group, sent, content in items:
        print(f'  {sent:%m-%d %H:%M} {group or ""}｜{(content or "")[:30]!r}')
    if not args.apply:
        return
    extract = settings.media_extract_enabled
    settings.media_extract_enabled = False  # 下载时不丢给后台线程识别，下面同步识别，免得脚本先退出
    ok = 0
    for i, (message_id, *_rest) in enumerate(items, 1):
        done = media.fetch(message_id)
        status = '下载好了' if done else '没下载下来'
        with db.SessionLocal() as session:
            msg = session.get(Message, message_id)
            if done and msg.attachment_id and extract:
                from app.ai import media as ai_media
                att = session.get(Attachment, msg.attachment_id)
                ai_media.extract(session, att)
                session.refresh(att)
                status += f'，识别 {att.extract_status}'
            elif not done:
                status += f'：{msg.media_error}'
        ok += bool(done)
        print(f'[{i}/{len(items)}] {status}')
    print(f'完成：下载好 {ok} 条，没下载下来 {len(items) - ok} 条')


if __name__ == '__main__':
    main()
