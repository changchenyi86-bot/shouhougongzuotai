"""一次性：管理员手上进行中的会话按现在的分流规则交给技术支持（管理员不接会话）。默认只预览，加 --apply 才改。

还会列出负责人是管理员的群：这些群以后的新会话自动交给负责人同组的技术支持，要换负责人在工作台里改。
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# 先导入 app：它会预载会话存档 SDK，必须早于 SQLAlchemy 等 C 扩展
from app import db, routing
from app.models import Conversation, GroupName, GroupOwner, Message, Role, Staff
from sqlalchemy import select


def _group_name(session, channel, group_id):
    row = session.get(GroupName, (channel, group_id))
    if row:
        return row.name
    name = session.scalar(select(Message.group_name).where(
        Message.channel == channel, Message.group_id == group_id, Message.group_name.is_not(None))
        .order_by(Message.sent_at.desc()).limit(1))
    return name or group_id


def run(apply: bool) -> int:
    with db.SessionLocal() as session:
        admins = list(session.scalars(select(Staff).where(Staff.role == Role.ADMIN, Staff.active.is_(True))))
        moved = 0
        for admin in admins:
            convs = list(session.scalars(select(Conversation).where(
                Conversation.assignee_id == admin.id, Conversation.ended_at.is_(None))))
            for conv in convs:
                target = routing.pick(session, conv.channel, conv.group_id)
                print(f"会话 {_group_name(session, conv.channel, conv.group_id)}：{admin.name} → "
                      f"{target.name if target else '待管理员分配'}")
                if apply:
                    routing.assign(conv, target)
                moved += 1
            for row in session.scalars(select(GroupOwner).where(GroupOwner.owner_id == admin.id)):
                team = admin.team.name if admin.team else "无组"
                print(f"负责人是管理员的群：{_group_name(session, row.channel, row.group_id)}"
                      f"（{admin.name}，{team}；新会话交给同组技术支持）")
        if apply:
            session.commit()
        print(f"{'已改' if apply else '预览'}：{moved} 个会话")
        return moved


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="真的改（默认只预览）")
    run(parser.parse_args().apply)
