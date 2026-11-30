"""知识库按群分给负责人：候选知识、待补知识从哪个群来，就归负责这个群的人看、审核；管理员看全部。

混合群（群名或指定的产品里既有有数/知数、又有数据中台）可以按产品线分别设负责人：
有数、知数的问题归 BI 负责人，数据中台的归中台负责人；通用的、或那条线没设负责人的，归群负责人。
"""

import uuid
from collections import Counter
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai import products
from app.models import (Channel, GroupLineOwner, GroupName, GroupOwner, GroupProduct, Message, Role, Staff, Suggestion,
                        Team)

LINES = ("bi", "ed")
LINE_LABELS = {"bi": "BI", "ed": "中台"}
GroupKey = tuple[Channel, str]


def line_of_branch(branch: str | None) -> str | None:
    """知识的适用分支 → 产品线：有数、知数归 BI，数据中台归中台，通用不分。"""
    if branch in ("有数", "知数"):
        return "bi"
    if branch == "数据中台":
        return "ed"
    return None


def line_of_products(codes: list[str] | None) -> str | None:
    """建议查的产品 → 产品线；几条线都查或不确定时不分。"""
    lines = {"ed" if c == "ed" else "bi" for c in codes or [] if c in ("bi", "zs", "ed")}
    return lines.pop() if len(lines) == 1 else None


def line_of_team(team: Team | None) -> str | None:
    name = team.name if team else ""
    if "中台" in name:
        return "ed"
    if any(k in name.upper() for k in ("BI", "有数", "知数")):
        return "bi"
    return None


def is_mixed(codes: list[str]) -> bool:
    return bool({"bi", "zs"} & set(codes)) and "ed" in codes


def group_codes(session: Session, channel: Channel, group_id: str, group_name: str | None) -> list[str]:
    row = session.get(GroupProduct, (channel, group_id))
    if row is not None and products.normalize(row.products):
        return products.normalize(row.products)
    return products.by_name(group_name)


@dataclass
class Owners:
    """各群的负责人，一次读出来，按条判断时不再查库。"""

    group: dict[GroupKey, Staff]
    line: dict[tuple[Channel, str, str], Staff]

    @classmethod
    def load(cls, session: Session) -> "Owners":
        group = {(o.channel, o.group_id): o.owner for o in session.scalars(select(GroupOwner)) if o.owner.active}
        line = {(o.channel, o.group_id, o.line): o.owner for o in session.scalars(select(GroupLineOwner))
                if o.owner.active}
        return cls(group, line)

    def responsible(self, channel: Channel | None, group_id: str | None, line: str | None) -> Staff | None:
        if channel is None or group_id is None:
            return None
        if line and (channel, group_id, line) in self.line:
            return self.line[(channel, group_id, line)]
        return self.group.get((channel, group_id))

    def groups_of(self, staff_id: uuid.UUID) -> set[GroupKey]:
        """这个人负责的群（群负责人或某条产品线的负责人）。"""
        return {k for k, s in self.group.items() if s.id == staff_id} | {
            (c, g) for (c, g, _), s in self.line.items() if s.id == staff_id}


def can_see(staff: Staff, responsible: Staff | None, author: str | None) -> bool:
    """管理员看全部；其他人看分给自己的，和自己回复的。"""
    return staff.role == Role.ADMIN or (responsible is not None and responsible.id == staff.id) or (
        author is not None and author == staff.name)


def can_review(staff: Staff, responsible: Staff | None) -> bool:
    """审核：分给谁谁审；管理员都能审。"""
    return staff.role == Role.ADMIN or (responsible is not None and responsible.id == staff.id)


def is_mine(staff: Staff, responsible: Staff | None) -> bool:
    """算进「等我审核」：分给我的；管理员另外算没人负责的。"""
    if responsible is not None:
        return responsible.id == staff.id
    return staff.role == Role.ADMIN


# ---------- 混合群的产品线负责人：按现有数据推断 ----------


def _group_name(session: Session, channel: Channel, group_id: str) -> str | None:
    named = session.get(GroupName, (channel, group_id))
    if named is not None and named.name:
        return named.name
    return session.scalar(select(Message.group_name).where(
        Message.channel == channel, Message.group_id == group_id, Message.group_name.is_not(None),
        Message.group_name != "").order_by(Message.sent_at.desc()).limit(1))


def infer(session: Session, apply: bool = False) -> list[dict]:
    """给还没设产品线负责人的混合群推断：群负责人所在组那条线就是他；另一条线取这个群里回复最多的、那个组的同事。

    返回每个混合群的推断结果；apply=True 时把推断出来的写进库（已设的不动）。"""
    staff_by_name = {s.name: s for s in session.scalars(select(Staff).where(Staff.active.is_(True)))}
    owners = Owners.load(session)
    keys = session.execute(select(Message.channel, Message.group_id).where(Message.is_external_group)
                           .group_by(Message.channel, Message.group_id)).all()
    out = []
    for channel, group_id in keys:
        name = _group_name(session, channel, group_id)
        if name and ("非真实群" in name or name.startswith("【模拟】")):
            continue
        if not is_mixed(group_codes(session, channel, group_id, name)):
            continue
        owner = owners.group.get((channel, group_id))
        replied = Counter(n for n in session.scalars(
            select(Suggestion.handled_by).join(Message, Message.id == Suggestion.message_id)
            .where(Message.channel == channel, Message.group_id == group_id, Suggestion.handled_by.is_not(None))))
        row = {"channel": channel.value, "group_id": group_id, "group_name": name,
               "owner": owner.name if owner else None}
        for line in LINES:
            existing = owners.line.get((channel, group_id, line))
            if existing is not None:
                row[line], row[f"{line}_basis"] = existing.name, "已设置"
                continue
            pick, basis = None, None
            if owner is not None and line_of_team(owner.team) == line:
                pick, basis = owner, "群负责人就在这个组"
            else:
                for n, count in replied.most_common():
                    s = staff_by_name.get(n)
                    if s is not None and line_of_team(s.team) == line:
                        pick, basis = s, f"在这个群回复最多的{LINE_LABELS[line]}组同事（{count} 次）"
                        break
            row[line], row[f"{line}_basis"] = (pick.name if pick else None), basis
            if apply and pick is not None:
                session.add(GroupLineOwner(channel=channel, group_id=group_id, line=line, owner_id=pick.id,
                                           updated_by="按现有数据推断"))
        out.append(row)
    if apply:
        session.commit()
    return out


def main() -> None:
    """容器内运行：python -m app.knowledge_owners [--apply]，推断混合群的 BI / 中台负责人。"""
    import argparse

    from app import db

    parser = argparse.ArgumentParser(description="推断混合群的 BI / 中台负责人")
    parser.add_argument("--apply", action="store_true", help="把推断出来的写进库（已设置的不动）")
    args = parser.parse_args()
    with db.SessionLocal() as session:
        rows = infer(session, apply=args.apply)
    todo = 0
    for r in rows:
        parts = []
        for line in LINES:
            who = r[line] or "推断不了"
            todo += r[line] is None
            parts.append(f"{LINE_LABELS[line]}：{who}" + (f"（{r[line + '_basis']}）" if r[line] else ""))
        print(f"{r['group_name'] or r['group_id']}｜群负责人 {r['owner'] or '未指定'}｜" + "；".join(parts))
    print(f"混合群 {len(rows)} 个，{'已写入' if args.apply else '可推断'}的之外还有 {todo} 个位置推断不了")


if __name__ == "__main__":
    main()
