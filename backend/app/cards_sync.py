"""审核通过的知识每天定时写进售后数字人（自建实例）的 BI 纠错卡库。

数字人和工作台在同一台服务器上：数字人的卡库目录（case-cards）挂进后端容器，路径配在 CARDS_SYNC_DIR。
后台每天 CARDS_SYNC_TIME（北京时间，默认 18:30）同步一次；当天到点后没同步成的（后台重启过、出错），
接着补跑，出错后过 CARDS_SYNC_RETRY_MINUTES 分钟再试。连着出错由通道监控用泡泡告警。

一次同步：
1. 取工作台要放进卡库的卡片（审核通过的，和写入后又停用的），编号 bi-verified-wb- 开头；没有新变化就不写；
2. 读数字人正在用的卡库（目录里 bi-case-cards-v*.json 文件名排在最后的一个）；
3. 去掉里面旧的工作台卡片，换成工作台现在的，其余卡片（技术支持在运营看板审核的）原样保留；
4. 校验后存成新版本 bi-case-cards-v<原版本>.wb<时间>.json（先写临时文件再改名），数字人自动重新加载；
5. 记下已写入，再经检索服务核对数字人确实读到了。

数字人那边以后发布了更高版本的卡库，工作台的卡会暂时不在新卡库里：手动跑一次 --force 即可合进去。

手动跑（后端容器里）：
    python -m app.cards_sync             # 有要同步的就同步
    python -m app.cards_sync --dry-run   # 只看要改什么，不写
    python -m app.cards_sync --force     # 没有新变化也重新写一版
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import pathlib
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app import cards, db
from app.config import settings
from app.models import SyncCursor

log = logging.getLogger(__name__)
BEIJING = timezone(timedelta(hours=8))
CURSOR = "cards_sync"  # 记最近一次每天定时同步成功的日期（北京时间），后台重启后不重复跑
LIBRARY = "bi-case-cards-v"
REQUIRED = ["card_id", "product", "module", "kind", "title", "question", "phrasings", "answer",
            "internal_note", "not_applicable", "must_not", "sources", "deprecate_docs", "versions",
            "visibility", "gaps", "status", "confidence", "author", "reviewer", "created", "review_by"]
ENUMS = {"product": {"bi"}, "kind": {"how_to", "fact", "troubleshoot", "not_supported"},
         "visibility": {"public", "internal"}, "status": {"draft", "confirmed", "retired"},
         "confidence": {"low", "medium", "high"}}
_lock = threading.Lock()


class SyncError(Exception):
    """同步不了（目录不在、卡库读不了、校验不通过等），什么都没写。"""


@dataclass
class Result:
    status: str  # nothing（没有要同步的）/ preview（只预览）/ synced
    message: str
    file: str | None = None
    added: list[str] = field(default_factory=list)
    changed: list[str] = field(default_factory=list)
    removed: list[str] = field(default_factory=list)
    check: str | None = None  # 核对数字人读到没有


def validate(merged: list[dict]) -> list[str]:
    errs, seen = [], set()
    for c in merged:
        cid = c.get("card_id", "?")
        if cid in seen:
            errs.append(f"{cid}: 编号重复")
        seen.add(cid)
        errs += [f"{cid}: 缺字段 {k}" for k in REQUIRED if k not in c]
        errs += [f"{cid}: {k}={c.get(k)!r} 不合规" for k, ok in ENUMS.items() if k in c and c[k] not in ok]
        if not str(cid).startswith("bi-verified-"):
            errs.append(f"{cid}: 编号应以 bi-verified- 开头")
        if c.get("status") == "confirmed" and not c.get("reviewer"):
            errs.append(f"{cid}: 已确认的卡必须写审核人")
    return errs


def next_name(latest: str, now: datetime) -> str:
    """新版本文件名：原版本号后接 .wb<北京时间>，数字人按文件名排序取最后一个，所以必须排在原文件后面。"""
    base = latest[len(LIBRARY):-len(".json")].split(".wb")[0]
    name = f"{LIBRARY}{base}.wb{now.astimezone(BEIJING):%Y%m%d%H%M%S}.json"
    if sorted([latest, name])[-1] != name:
        raise SyncError(f"新文件名 {name} 排不到 {latest} 后面，没有写")
    return name


def _folder(folder: str | os.PathLike | None) -> pathlib.Path:
    path = folder or settings.cards_sync_dir
    if not path:
        raise SyncError("没配置 CARDS_SYNC_DIR（数字人卡库目录挂进后端容器的路径）")
    path = pathlib.Path(path)
    if not path.is_dir():
        raise SyncError(f"卡库目录 {path} 不在，数字人的 case-cards 目录可能没挂进后端容器")
    return path


def _write(folder: pathlib.Path, name: str, merged: list[dict], like: pathlib.Path) -> None:
    """先写隐藏的临时文件再改名，数字人不会读到写了一半的卡库；权限、属主和原卡库文件一样，数字人容器能读。"""
    tmp = folder / f".{name}.uploading"
    try:
        tmp.write_text(json.dumps(merged, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        os.chmod(tmp, 0o644)
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            st = like.stat()
            os.chown(tmp, st.st_uid, st.st_gid)
        os.replace(tmp, folder / name)
    except OSError as exc:
        tmp.unlink(missing_ok=True)
        raise SyncError(f"写卡库失败：{exc}") from exc


def check_loaded(card: dict, wait: float = 15) -> str:
    """经检索服务查这张卡，确认数字人已经读到新卡库。"""
    from app.ai import knowledge

    client = knowledge.get_client()
    if client is None:
        return "没配置检索服务（KNOWLEDGE_MCP_URL），没有核对"
    retired = card["status"] == "retired"
    deadline = time.monotonic() + wait
    while True:
        try:
            res = client.call("case_card", {"card_id": card["card_id"]})
        except knowledge.KnowledgeError as exc:
            return f"没能核对（检索服务连不上：{exc}）"
        res = res if isinstance(res, dict) else {}
        found = res.get("found", True) is not False and res.get("card_status") is not None
        if retired and (not found or res.get("card_status") == "retired"):
            return "数字人已经读到新卡库（停用的卡不再使用）"
        if not retired and found and res.get("card_status") == "confirmed":
            return "数字人已经读到新卡库"
        if time.monotonic() >= deadline:
            return "数字人还没读到新卡库，稍后再核对一次"
        time.sleep(1.5)


def sync_once(session: Session, folder: str | os.PathLike | None = None, dry_run: bool = False, force: bool = False,
              now: datetime | None = None, check_wait: float = 15) -> Result:
    """同步一次。没有要同步的不写；出错时抛 SyncError，卡库和工作台记录都不动。"""
    with _lock:
        path = _folder(folder)
        mine, unsynced = cards.library(session)
        if not unsynced and not force:
            return Result("nothing", f"工作台的 {len(mine)} 张卡都已写入，没有要同步的")

        names = sorted(p.name for p in path.iterdir() if p.name.startswith(LIBRARY) and p.name.endswith(".json"))
        if not names:
            raise SyncError(f"{path} 里没有 {LIBRARY}*.json，要先由数字人那边发布一版卡库")
        latest = names[-1]
        try:
            current = json.loads((path / latest).read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise SyncError(f"读不了数字人现在用的卡库 {latest}：{exc}") from exc
        if not isinstance(current, list):
            raise SyncError(f"{latest} 不是卡片列表，没有改动")
        others = [c for c in current if not str(c.get("card_id", "")).startswith(cards.CARD_PREFIX)]
        old = {c["card_id"]: c for c in current if str(c.get("card_id", "")).startswith(cards.CARD_PREFIX)}
        merged = others + sorted(mine, key=lambda c: c["card_id"])
        errs = validate(merged)
        if errs:
            raise SyncError("校验不通过，没有写：" + "；".join(errs[:10]) + (f" 等 {len(errs)} 处" if len(errs) > 10 else ""))

        ids = {c["card_id"] for c in mine}
        result = Result("preview" if dry_run else "synced", "",
                        added=[c["card_id"] for c in mine if c["card_id"] not in old],
                        changed=[c["card_id"] for c in mine if c["card_id"] in old and old[c["card_id"]] != c],
                        removed=[cid for cid in old if cid not in ids])
        name = next_name(latest, now or datetime.now(timezone.utc))
        summary = (f"数字人原来用 {latest}（{len(current)} 张，其中工作台的 {len(old)} 张）；新卡库 {name}（{len(merged)} 张）："
                   f"新增 {len(result.added)}、更新 {len(result.changed)}、移除 {len(result.removed)}，其他来源的 {len(others)} 张原样保留")
        if dry_run:
            result.message = summary + "。只是预览，没有写"
            return result

        _write(path, name, merged, path / latest)
        cards.mark_synced(session, name[len("bi-case-cards-"):-len(".json")], sorted(ids))
        result.file, result.message = name, summary
        log.info("知识同步到数字人：%s", summary)
    # 新卡库已写好、工作台已记下；核对在锁外，等数字人重新加载
    changed = [c for c in mine if c["card_id"] in result.added + result.changed] or mine
    if changed:
        result.check = check_loaded(changed[-1], wait=check_wait)
        log.info("知识同步到数字人：%s", result.check)
    return result


# ---------- 每天定时 ----------


def due_time() -> tuple[int, int]:
    try:
        hour, minute = (int(x) for x in settings.cards_sync_time.strip().split(":"))
        if 0 <= hour < 24 and 0 <= minute < 60:
            return hour, minute
    except ValueError:
        pass
    log.warning("CARDS_SYNC_TIME=%r 不是「时:分」，按 18:30", settings.cards_sync_time)
    return 18, 30


def last_daily(session: Session) -> str | None:
    cursor = session.get(SyncCursor, CURSOR)
    return cursor.value if cursor else None


def run_if_due(now: datetime | None = None) -> Result | None:
    """到了今天的同步时间、今天还没同步成，就同步一次；不到点或今天已同步过返回 None。出错抛异常。"""
    local = (now or datetime.now(timezone.utc)).astimezone(BEIJING)
    hour, minute = due_time()
    if local < local.replace(hour=hour, minute=minute, second=0, microsecond=0):
        return None
    today = local.date().isoformat()
    with db.SessionLocal() as session:
        if last_daily(session) == today:
            return None
        result = sync_once(session, now=now)
        cursor = session.get(SyncCursor, CURSOR)
        if cursor is None:
            session.add(SyncCursor(key=CURSOR, value=today))
        else:
            cursor.value = today
        session.commit()
    return result


async def loop() -> None:
    """后台循环：每分钟看一次到点没有；出错后隔几分钟再试，成功或今天已同步过就等明天。"""
    import asyncio

    from app import monitor

    await asyncio.sleep(30)
    while True:
        wait = 60
        try:
            result = await asyncio.to_thread(run_if_due)
            if result is not None:
                monitor.note_ok(CURSOR)
        except Exception as exc:  # noqa: BLE001  目录没挂上、卡库读不了等，过一会儿再试，连着出错由通道监控告警
            log.exception("知识同步到数字人出错")
            monitor.note_error(CURSOR, exc)
            wait = max(settings.cards_sync_retry_minutes, 1) * 60
        await asyncio.sleep(wait)


def main() -> None:
    ap = argparse.ArgumentParser(description="把工作台审核通过的知识写进售后数字人的 BI 纠错卡库")
    ap.add_argument("--dry-run", action="store_true", help="只看要改什么，不写")
    ap.add_argument("--force", action="store_true", help="工作台没有新变化也重新写一版（数字人发布了新版本卡库时用）")
    ap.add_argument("--dir", help="卡库目录，默认用 CARDS_SYNC_DIR")
    args = ap.parse_args()
    try:
        with db.SessionLocal() as session:
            result = sync_once(session, folder=args.dir, dry_run=args.dry_run, force=args.force)
    except SyncError as exc:
        raise SystemExit(f"没有同步：{exc}") from exc
    print(result.message)
    if result.file:
        print(f"已写入 {result.file}，工作台已记下")
    if result.check:
        print(result.check)


if __name__ == "__main__":
    main()
