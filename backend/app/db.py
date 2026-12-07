from collections.abc import Iterator

from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings

# 连接池默认只有 5+10=15 个连接，比 FastAPI 处理同步请求的线程（40 个）还少：连接被占满时，
# 拿着连接的请求在等线程、占着线程的请求在等连接，后台整个卡死（12-03 18:13 白屏 10 分钟）。
_pool = ({"pool_size": settings.db_pool_size, "max_overflow": settings.db_max_overflow, "pool_timeout": settings.db_pool_timeout}
         if settings.database_url.startswith("postgresql") else {})
engine = create_engine(settings.database_url, pool_pre_ping=True, **_pool)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def init_db() -> None:
    """建表。正式迭代时改为 Alembic 迁移。"""
    from app import models  # noqa: F401  确保模型已注册
    from app.renewals import models as _renewals  # noqa: F401  维保到期跟进

    if engine.dialect.name == "postgresql":
        # 知识库向量检索（问题自迭代）将依赖 pgvector
        with engine.begin() as conn:
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
    Base.metadata.create_all(engine)
    _add_missing_columns()
    _merge_conversation_ends()


# 早期版本建的表缺少的列（create_all 不会给已有表加列）
_NEW_COLUMNS = {
    "staff": {"email": "VARCHAR(128)"},
    "teams": {"lead_id": "UUID REFERENCES staff(id) ON DELETE SET NULL", "ops_for_team_id": "UUID REFERENCES teams(id) ON DELETE SET NULL"},
    "suggestions": {"duty": "VARCHAR(16)", "duty_reason": "TEXT", "duty_at": "TIMESTAMP WITH TIME ZONE", "sides_done": "JSON", "ticket_hint": "TEXT", "ticket_id": "UUID", "send_status": "VARCHAR(16)", "send_error": "TEXT", "send_agent": "VARCHAR(160)",
                    "sent_at": "TIMESTAMP WITH TIME ZONE",
                    "knowledge": "JSON", "knowledge_error": "TEXT", "knowledge_note": "TEXT",
                    "needs_reply": "BOOLEAN", "auto_dismissed": "BOOLEAN NOT NULL DEFAULT FALSE",
                    "reopened_by": "VARCHAR(64)", "fold_note": "TEXT", "adoption": "VARCHAR(16)", "adoption_score": "DOUBLE PRECISION",
                    "via_chat": "BOOLEAN NOT NULL DEFAULT FALSE", "profile": "JSON",
                    "covers": "JSON", "merged_into": "UUID", "question": "TEXT",
                    "products": "JSON", "product_source": "VARCHAR(16)", "product_reason": "TEXT",
                    "product_override": "JSON", "product_original": "JSON", "product_corrected_by": "VARCHAR(64)",
                    "images": "JSON",
                    "missed": "VARCHAR(16)", "missed_by": "VARCHAR(64)", "missed_at": "TIMESTAMP WITH TIME ZONE"},
    "eval_results": {"question": "TEXT"},
    "eval_runs": {"set_version": "INTEGER", "case_ids": "JSON"},
    "eval_cases": {"source": "VARCHAR(16) NOT NULL DEFAULT 'import'", "source_ref": "VARCHAR(80)",
                   "added_at": "TIMESTAMP WITH TIME ZONE", "added_version": "INTEGER",
                   "retired_at": "TIMESTAMP WITH TIME ZONE", "retired_version": "INTEGER",
                   "retire_reason": "VARCHAR(16)", "embedding": f"vector({settings.embedding_dim})",
                   "embedding_model": "VARCHAR(64)"},
    "knowledge_candidates": {"ticket_id": "UUID", "legacy_card": "JSON", "auto_state": "VARCHAR(16)", "auto_flags": "JSON", "auto_note": "TEXT",
                             "auto_related": "JSON", "auto_due_at": "TIMESTAMP WITH TIME ZONE"},
    "attachments": {"extracted_text": "TEXT", "extract_status": "VARCHAR(16)",
                    "extract_error": "TEXT", "extract_model": "VARCHAR(128)",
                    "extracted_at": "TIMESTAMP WITH TIME ZONE"},
    "messages": {"attachment_id": "UUID REFERENCES attachments(id) ON DELETE SET NULL", "media_error": "TEXT",
                 "recalled_at": "TIMESTAMP WITH TIME ZONE"},
    "feishu_chats": {"app_id": "VARCHAR(64)"},
    "conversations": {"started_by": "VARCHAR(64)", "co_assignee_id": "UUID", "co_assigned_at": "TIMESTAMP WITH TIME ZONE"},
    "colleague_accounts": {"is_colleague": "BOOLEAN NOT NULL DEFAULT TRUE", "source": "VARCHAR(16) NOT NULL DEFAULT 'manual'",
                           "reason": "VARCHAR(128)"},
    "send_tasks": {"external_ids": "JSON", "attachment_ids": "JSON", "replaced_by": "UUID", "mentions": "JSON", "warning": "TEXT", "assigned_agent": "VARCHAR(64)",
                   "team_id": "UUID", "tried_agents": "JSON", "handoff": "TEXT",
                   "recall_status": "VARCHAR(16)", "recall_by": "VARCHAR(64)", "recall_error": "TEXT",
                   "recall_deadline": "TIMESTAMP WITH TIME ZONE", "recall_requested_at": "TIMESTAMP WITH TIME ZONE",
                   "recall_claimed_at": "TIMESTAMP WITH TIME ZONE", "recall_finished_at": "TIMESTAMP WITH TIME ZONE",
                   "quote_message_id": "UUID REFERENCES messages(id) ON DELETE SET NULL", "quote_mode": "VARCHAR(16)",
                   "auto_retries": "INTEGER DEFAULT 0", "retry_at": "TIMESTAMP WITH TIME ZONE",
                   "edited_at": "TIMESTAMP WITH TIME ZONE", "edited_by": "VARCHAR(64)"},
    "send_agents": {"account_id": "VARCHAR(128)", "account_name": "VARCHAR(128)",
                    "account_source": "VARCHAR(16)", "team_id": "UUID", "created_at": "TIMESTAMP WITH TIME ZONE",
                    "unready_since": "TIMESTAMP WITH TIME ZONE", "retry_claimed_at": "TIMESTAMP WITH TIME ZONE",
                    "features": "JSON", "ep_seen_at": "TIMESTAMP WITH TIME ZONE",
                    "takes_groups": "BOOLEAN DEFAULT FALSE", "holder_id": "UUID"},
    "tickets": {"rd_contact": "VARCHAR(128)", "ep_id": "INTEGER", "ep_state_code": "INTEGER", "ep_submit_state": "VARCHAR(16)",
                "ep_submit_at": "TIMESTAMP WITH TIME ZONE", "ep_submit_context": "JSON"},
    "popo_feedback": {"title": "VARCHAR(80)", "outcome": "TEXT", "done_at": "TIMESTAMP WITH TIME ZONE"},
}
# 页面每几秒问一次的接口按这些列取最大值、按时间筛（/api/updates、/api/alerts），没有索引就每次把整张表扫一遍
# （12-07 忙时 messages、suggestions 每秒被读 4 万行左右）
_INDEXES = [
    "CREATE INDEX IF NOT EXISTS ix_messages_received_at ON messages (received_at)",
    "CREATE INDEX IF NOT EXISTS ix_suggestions_updated_at ON suggestions (updated_at)",
    "CREATE INDEX IF NOT EXISTS ix_suggestions_created_at ON suggestions (created_at)",
    "CREATE INDEX IF NOT EXISTS ix_suggestions_duty_at ON suggestions (duty_at)",
    "CREATE INDEX IF NOT EXISTS ix_tickets_updated_at ON tickets (updated_at)",
]
# 早期版本的非空约束需要放开
_DROP_NOT_NULL = {"send_tasks": ["suggestion_id"], "knowledge_candidates": ["suggestion_id"]}


def _add_missing_columns() -> None:
    if engine.dialect.name == "sqlite":
        from sqlalchemy import inspect
        with engine.begin() as conn:
            inspector = inspect(conn)
            for table, columns in _NEW_COLUMNS.items():
                existing = {column["name"] for column in inspector.get_columns(table)}
                for name, ddl in columns.items():
                    if name not in existing:
                        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} "
                                          f"{ddl.replace('TIMESTAMP WITH TIME ZONE', 'DATETIME')}"))
            conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_ops_for_team_id ON teams (ops_for_team_id)"))
            for ddl in _INDEXES:
                conn.execute(text(ddl))
        return
    if engine.dialect.name != "postgresql":
        return
    with engine.begin() as conn:
        for table, columns in _NEW_COLUMNS.items():
            for name, ddl in columns.items():
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {name} {ddl}"))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_ops_for_team_id ON teams (ops_for_team_id)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_eval_cases_source_ref ON eval_cases (source_ref)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_conversations_co_assignee_id ON conversations (co_assignee_id)"))
        for ddl in _INDEXES:
            conn.execute(text(ddl))
        for table, columns in _DROP_NOT_NULL.items():
            for name in columns:
                conn.execute(text(f"ALTER TABLE {table} ALTER COLUMN {name} DROP NOT NULL"))
        # 早期版本把企业微信视频存成「其他」消息，改成视频，工作台里才能下载、播放（枚举按名字存）
        conn.execute(text("UPDATE messages SET msg_type = 'VIDEO' "
                          "WHERE msg_type = 'OTHER' AND content = '[视频]' AND attachment_id IS NULL"))
        # 去掉了「转人工」：早期转人工、还没回复的消息回到待处理，记为 AI 没答上（谁、什么时候转的照留）
        conn.execute(text(
            "UPDATE suggestions SET missed = 'escalated', missed_by = handled_by, "
            "missed_at = COALESCE(handled_at, updated_at), handled_by = NULL, handled_at = NULL, "
            "status = CASE WHEN COALESCE(content, '') <> '' THEN 'READY' ELSE 'FAILED' END, "
            "error = CASE WHEN COALESCE(content, '') <> '' THEN error "
            "ELSE COALESCE(error, 'AI 没有写回复，可以重新生成') END "
            "WHERE status = 'ESCALATED'"))


def get_session() -> Iterator[Session]:
    with SessionLocal() as session:
        yield session


def _merge_conversation_ends() -> None:
    """早期版本只记了结束会话（conversation_ends），现在并入会话表 conversations。"""
    if engine.dialect.name != "postgresql":
        return
    with engine.begin() as conn:
        if conn.execute(text("SELECT to_regclass('conversation_ends')")).scalar() is None:
            return
        conn.execute(text(
            "INSERT INTO conversations (id, channel, group_id, opened_at, ended_at, ended_by, closed_count) "
            "SELECT id, channel, group_id, ended_at, ended_at, ended_by, closed_count FROM conversation_ends "
            "ON CONFLICT (id) DO NOTHING"
        ))
        conn.execute(text("DROP TABLE conversation_ends"))
