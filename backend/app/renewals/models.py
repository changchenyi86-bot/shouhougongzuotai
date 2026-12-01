"""维保到期跟进的两张表：每个客户一行，跟进记录按时间一条条记。"""

import uuid
from datetime import date, datetime, timezone

from sqlalchemy import Date, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

# 分类即跟进状态，页面按这个顺序分组
STAGES = ["找销售推进", "和销售确认", "和项目经理盘", "跟中台走", "在途", "待定", "已续保", "流失"]


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class RenewalItem(Base):
    __tablename__ = "renewal_items"
    __table_args__ = (UniqueConstraint("customer", "product", name="uq_renewal_customer_product"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer: Mapped[str] = mapped_column(String(128))
    product: Mapped[str] = mapped_column(String(16), default="BI")
    expire_on: Mapped[date | None] = mapped_column(Date)
    expire_basis: Mapped[str] = mapped_column(String(200), default="", comment="到期日的依据：续保合同、FPM、客户清单……")
    fpm: Mapped[str] = mapped_column(String(200), default="", comment="FPM 项目编号和名称")
    sales: Mapped[str] = mapped_column(String(64), default="")
    support: Mapped[str] = mapped_column(String(64), default="", comment="技术支持")
    stage: Mapped[str] = mapped_column(String(16), default="待定")
    situation: Mapped[str] = mapped_column(Text, default="", comment="当前情况")
    next_step: Mapped[str] = mapped_column(String(200), default="")
    next_on: Mapped[date | None] = mapped_column(Date, comment="下次跟进日期")
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_by: Mapped[str] = mapped_column(String(64), default="")
    updated_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class RenewalNote(Base):
    """跟进记录：人写的进展（kind=note），改分类、到期、下次跟进时自动记一条（kind=change）。"""

    __tablename__ = "renewal_notes"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    item_id: Mapped[int] = mapped_column(ForeignKey("renewal_items.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(16), default="note")
    author: Mapped[str] = mapped_column(String(64))
    body: Mapped[str] = mapped_column(Text)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
