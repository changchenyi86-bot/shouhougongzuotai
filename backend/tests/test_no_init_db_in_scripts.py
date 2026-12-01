"""init_db 只能在后端启动时跑：它会给老表逐个 ALTER TABLE，命令行脚本在线上跑会和在跑的后端抢锁。"""

import re
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "app"
ALLOWED = {"db.py", "main.py"}


def test_only_startup_calls_init_db():
    bad = [str(p.relative_to(APP)) for p in APP.rglob("*.py")
           if p.name not in ALLOWED and re.search(r"\binit_db\s*\(", p.read_text(encoding="utf-8"))]
    assert not bad, (f"{bad} 调了 init_db。命令行脚本要建表就只建自己的表："
                     "db.Base.metadata.create_all(db.engine, tables=[...])")
