"""导入维保盘点整理出来的客户（一次性）：python -m app.renewals.seed <文件.json> [--apply]

文件格式：{"imported_at": "...", "items": [{customer, product, expire_on, expire_basis, fpm, sales, support,
stage, situation, next_step, next_on, notes: [{author, body}]}]}。已在清单里的客户（同名同产品）跳过。
不加 --apply 只预演，打印会新增和跳过哪些。
"""

import argparse
import json
from datetime import date, datetime, timezone

from sqlalchemy import select

from app import db
from app.renewals.models import STAGES, RenewalItem, RenewalNote

FIELDS = ["customer", "product", "expire_basis", "fpm", "sales", "support", "stage", "situation", "next_step"]


def _date(v):
    return date.fromisoformat(v) if v else None


def load(data: dict, apply: bool, actor: str = "盘点导入") -> dict:
    at = datetime.fromisoformat(data["imported_at"]) if data.get("imported_at") else datetime.now(timezone.utc)
    added, skipped = [], []
    with db.SessionLocal() as session:
        have = {(c, p) for c, p in session.execute(select(RenewalItem.customer, RenewalItem.product))}
        for raw in data["items"]:
            row = {k: (raw.get(k) or "").strip() for k in FIELDS}
            row["product"] = row["product"] or "BI"
            if not row["customer"] or row["stage"] not in STAGES:
                raise ValueError(f"数据不对：{raw.get('customer')!r} 分类 {raw.get('stage')!r}")
            key = (row["customer"], row["product"])
            if key in have:
                skipped.append(row["customer"])
                continue
            have.add(key)
            added.append(row["customer"])
            if not apply:
                continue
            it = RenewalItem(**row, expire_on=_date(raw.get("expire_on")), next_on=_date(raw.get("next_on")),
                             created_by=actor, updated_by=actor, created_at=at, updated_at=at)
            session.add(it)
            session.flush()
            session.add(RenewalNote(item_id=it.id, kind="change", author=actor, at=at, body=f"加入跟进清单，分类：{it.stage}"))
            for n in raw.get("notes") or []:
                # 盘点时的备注记成灰色的系统记录，列表的「最近跟进」只看之后人写的
                session.add(RenewalNote(item_id=it.id, kind="change", author=n.get("author") or actor, at=at, body=n["body"]))
        if apply:
            session.commit()
    return {"added": added, "skipped": skipped, "applied": apply}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("file")
    p.add_argument("--apply", action="store_true")
    a = p.parse_args()
    # 只建这两张表（后端启动时建好了就什么都不做）。不跑 init_db：它会给老表逐个 ALTER TABLE，
    # 在线上和正在跑的后端抢锁，工作台会卡住、甚至死锁
    db.Base.metadata.create_all(db.engine, tables=[RenewalItem.__table__, RenewalNote.__table__])
    with open(a.file, encoding="utf-8") as f:
        r = load(json.load(f), a.apply)
    print(("已导入" if r["applied"] else "预演，会导入"), len(r["added"]), "家：", "、".join(r["added"]))
    if r["skipped"]:
        print("已在清单里、跳过", len(r["skipped"]), "家：", "、".join(r["skipped"]))


if __name__ == "__main__":
    main()
