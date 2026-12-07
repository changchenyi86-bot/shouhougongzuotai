import os

os.environ["DATABASE_URL"] = "sqlite+pysqlite:///:memory:"
os.environ["APP_ENV_FILE"] = ""  # 不读本机的 backend/.env，测试只用代码里的默认配置

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app import db  # noqa: E402
from app.ai import llm, worker  # noqa: E402
from app.ai.duty import DutyCheck  # noqa: E402
from app.ai.llm import SuggestionDraft  # noqa: E402
from app.ai.reflow import Judgement  # noqa: E402
from app.ai.suggest import RoundQuery  # noqa: E402
from app.ai.refine import RefinedReply  # noqa: E402
from app.config import settings  # noqa: E402
from app.main import app  # noqa: E402
from app.tickets.schemas import TicketPrefill, TicketKnowledge, SolutionDraft, ReplyDraft  # noqa: E402


class FakeLLM:
    """记录调用并返回固定建议，避免测试访问真实模型。"""

    def __init__(self):
        self.calls: list[tuple[str, str]] = []
        self.draft_result = SuggestionDraft(can_answer=True, confidence="high",
                                            reply="您好，请清理浏览器缓存后重试。", reason="常见问题",
                                            references=[])
        self.error: Exception | None = None
        # 和 AI 对话、回流判断的固定结果，按输出结构取
        self.results: dict[type, object] = {
            DutyCheck: DutyCheck(duty="support", reason="使用问题"),
            RoundQuery: RoundQuery(question="补全后的客户问题"),
            RefinedReply: RefinedReply(reply="您好，请先清理浏览器缓存再重新导出。", note=""),
            Judgement: Judgement(general=True, reason="导出问题，别的客户也会遇到", title="报表导出一直转圈",
                                 question="报表导出一直转圈怎么办？", answer="请先清理浏览器缓存再重新导出。",
                                 module="报表导出", branch="有数", kind="troubleshoot"),
            TicketPrefill: TicketPrefill(title="【客户】【知数/智能问答】问答报错", kind="rd_support", priority="P1",
                                         product="知数", module="智能问答", category="功能异常",
                                         body="场景：问答\n实际现象：报错\n影响范围：【待补充：影响范围】",
                                         receipt="问题已登记，我们正在排查。"),
            TicketKnowledge: TicketKnowledge(general=True, reason="通用", title="问答报错", question="如何处理？",
                                             answer="检查配置", branch="知数", kind="troubleshoot", module="智能问答"),
            SolutionDraft: SolutionDraft(solution="问题：报错\n原因：待补充\n处理办法：检查配置\n适用产品和版本：待补充"),
            ReplyDraft: ReplyDraft(reply="请检查配置后重试。"),
        }
        self.generated: list[tuple[type, str]] = []
        self.images: list = []  # 每次 draft 附带的原图（None 表示没附）

    def draft(self, system: str, prompt: str, images=None):
        self.calls.append((system, prompt))
        self.images.append(images)
        if self.error:
            raise self.error
        return self.draft_result, "fake-model"

    def generate(self, system: str, prompt: str, schema):
        self.generated.append((schema, prompt))
        if self.error:
            raise self.error
        return self.results[schema], "fake-model"


@pytest.fixture()
def fake_llm(monkeypatch):
    fake = FakeLLM()
    monkeypatch.setattr(llm, "_provider", fake)
    return fake


_MYSQL = None


def _mysql_engine():
    """TEST_DATABASE_URL 指向一个空的 MySQL 库时，用例跑在 MySQL 上（迁库验收用）：表只建一次，每个用例开始前清空，
    自增编号归 1；测试里建过旧结构的表删掉，让启动时按现在的结构重建。"""
    global _MYSQL
    from sqlalchemy import inspect, text

    from app import models  # noqa: F401
    from app.db import Base
    from app.renewals import models as _renewals  # noqa: F401

    if _MYSQL is None:
        _MYSQL = create_engine(os.environ["TEST_DATABASE_URL"], pool_pre_ping=True)
    with _MYSQL.begin() as conn:
        conn.execute(text("SET FOREIGN_KEY_CHECKS=0"))
        insp = inspect(conn)
        for t in insp.get_table_names():
            meta = Base.metadata.tables.get(t)
            if meta is None or {c["name"] for c in insp.get_columns(t)} != {c.name for c in meta.columns}:
                conn.execute(text(f"DROP TABLE `{t}`"))
            else:
                conn.execute(text(f"DELETE FROM `{t}`"))
        for (t,) in conn.execute(text("SELECT table_name FROM information_schema.tables "
                                      "WHERE table_schema = DATABASE() AND auto_increment > 1")):
            conn.execute(text(f"ALTER TABLE `{t}` AUTO_INCREMENT = 1"))
        conn.execute(text("SET FOREIGN_KEY_CHECKS=1"))
    return _MYSQL


@pytest.fixture()
def client(monkeypatch, fake_llm):
    if os.environ.get("TEST_DATABASE_URL"):
        engine = _mysql_engine()
    else:
        engine = create_engine("sqlite+pysqlite:///:memory:", poolclass=StaticPool,
                               connect_args={"check_same_thread": False})
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "SessionLocal", sessionmaker(bind=engine, expire_on_commit=False))
    from app import colleagues

    monkeypatch.setattr(colleagues, "_cache", (float("-inf"), frozenset(), frozenset()))  # 每个用例重新读同事名单
    monkeypatch.setattr(colleagues, "_staff_cache", (float("-inf"), frozenset()))
    monkeypatch.setattr(settings, "colleague_auto_minutes", 0)  # 自动识别同事由用例自己调
    # 建议生成改为同步执行，便于断言
    monkeypatch.setattr(worker, "submit", lambda fn, *args: fn(*args))
    monkeypatch.setattr(worker, "schedule", lambda delay, fn, *args: worker.submit(fn, *args))
    # 测试数据的时间是固定的，不受“只为近期消息生成建议”的限制
    monkeypatch.setattr(settings, "ai_suggest_max_age_minutes", 10**8)
    # 分级审核默认关掉（老用例测人工确认、审核的流程），tests/test_auto_review.py 里单独打开
    monkeypatch.setattr(settings, "auto_review_enabled", False)
    # 待回复收敛默认关掉（老用例按一轮一项断言），tests/test_converge.py 里单独打开
    monkeypatch.setattr(settings, "ai_converge_enabled", False)
    monkeypatch.setattr(settings, "eval_rolling_enabled", False)
    monkeypatch.setattr(settings, "eval_weekly_enabled", False)
    monkeypatch.setattr(settings, "monitor_enabled", False)  # 通道监控由 tests/test_monitor.py 自己调
    with TestClient(app) as c:
        # 工作台接口都要登录：先设一个管理员并登录，Cookie 留在 c 里
        r = c.post("/api/auth/setup", json={"name": "李四", "username": "lisi", "password": "password123"})
        assert r.status_code == 201, r.text
        yield c
