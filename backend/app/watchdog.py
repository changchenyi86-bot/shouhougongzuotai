"""工作台后台看门狗：在后台之外单独跑（python -m app.watchdog，部署时用后台同一个镜像另起一个小容器）。

后台里的通道监控（app/monitor.py）管各个渠道，但后台自己挂了、卡死（比如 12-03 白屏那次连接池耗尽）、
数据库连不上时，它发不出告警。看门狗每分钟看三样：
- 后台健康检查（/api/health）有没有响应；
- 数据库能不能连上；
- 通道监控是不是还在跑（alert_states 最近一次检查的时间）。
任何一样连着 3 分钟不对，就用同一个泡泡机器人私聊告警接收人（和告警页设的是同一批人）；
没恢复 30 分钟后再提醒、间隔加倍；恢复了再说一声。发出的告警也记进告警页「最近发出的告警」（数据库连得上时）。
"""

import logging
import os
import time
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app import popo
from app.config import settings

log = logging.getLogger("app.watchdog")
BEIJING = timezone(timedelta(hours=8))

HEALTH_URL = os.environ.get("WATCHDOG_HEALTH_URL", "http://shouhou-backend:8000/api/health")
INTERVAL = float(os.environ.get("WATCHDOG_INTERVAL_SECONDS", "60"))
FAILS_NEEDED = int(os.environ.get("WATCHDOG_FAILS", "3"))
MONITOR_STALE_MINUTES = float(os.environ.get("WATCHDOG_MONITOR_STALE_MINUTES", "6"))
TIMEOUT = 15
RETRY_SEND = timedelta(minutes=5)  # 泡泡没发出去时，隔多久再试

CHECKS = {"backend": "工作台后台", "database": "工作台数据库", "monitor": "后台里的通道监控"}


def now() -> datetime:
    return datetime.now(timezone.utc)


def _clock(dt: datetime) -> str:
    return f"{dt.astimezone(BEIJING):%H:%M}"


def _engine():
    return create_engine(settings.database_url, pool_size=1, max_overflow=0, pool_pre_ping=True,
                         connect_args={"connect_timeout": 10} if settings.database_url.startswith("postgresql") else {})


class Watchdog:
    def __init__(self, engine=None, http=None):
        self.engine = engine or _engine()
        self.http = http or httpx.Client(timeout=TIMEOUT, trust_env=False)
        self.started = now()
        self.state = {key: {"fails": 0, "since": None, "notified_at": None, "count": 0, "detail": None, "attempt_at": None}
                      for key in CHECKS}
        self.receivers_cache: list[str] = []

    # ---- 三项检查：返回出问题的原因，正常返回 None ----
    def check_backend(self) -> str | None:
        try:
            r = self.http.get(HEALTH_URL)
            if r.status_code == 200 and r.json().get("status") == "ok":
                return None
            return f"健康检查返回 HTTP {r.status_code}"
        except Exception as exc:  # noqa: BLE001
            return f"健康检查 {TIMEOUT} 秒没响应或连不上（{type(exc).__name__}），网页多半打不开或白屏"

    def check_database(self) -> str | None:
        try:
            with self.engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            return None
        except Exception as exc:  # noqa: BLE001
            return f"连不上数据库（{type(exc).__name__}）"

    def check_monitor(self) -> str | None:
        if not settings.monitor_enabled or now() - self.started < timedelta(minutes=MONITOR_STALE_MINUTES):
            return None
        from sqlalchemy import func, select

        from app.models import AlertState

        try:
            with Session(self.engine) as session:
                last = session.scalar(select(func.max(AlertState.checked_at)))
        except Exception:  # noqa: BLE001  数据库连不上算在数据库那一项
            return None
        if last is None:
            return None
        if last.tzinfo is None:
            last = last.replace(tzinfo=timezone.utc)
        if now() - last > timedelta(minutes=MONITOR_STALE_MINUTES):
            return f"通道监控 {_clock(last)} 之后没再检查（后台还在，但监控停了，渠道出问题不会报）"
        return None

    # ---- 接收人：告警页设的；数据库读不到时用上次读到的，再不行用 MONITOR_RECEIVERS ----
    def receivers(self) -> list[str]:
        from app.models import AlertSetting

        value = None
        try:
            with Session(self.engine) as session:
                row = session.get(AlertSetting, "receivers")
                value = row.value if row is not None and isinstance(row.value, list) else None
        except Exception:  # noqa: BLE001
            value = None
        if value is None and not self.receivers_cache:
            value = [x for x in settings.monitor_receivers.replace("，", ",").split(",") if x.strip()]
        if value is not None:
            out = []
            for raw in value:
                try:
                    email = popo.normalize(str(raw))
                except ValueError:
                    continue
                if email not in out:
                    out.append(email)
            self.receivers_cache = out
        return self.receivers_cache

    def gap(self, count: int) -> timedelta:
        base = settings.monitor_repeat_minutes
        return timedelta(minutes=min(base * 2 ** max(count - 1, 0), max(settings.monitor_repeat_max_minutes, base)))

    def tick(self) -> list[tuple[str, str]]:
        """检查一轮；返回这一轮要发的 [(kind, key)]，kind 是 problem / repeat / recovery。"""
        t = now()
        results = {"backend": self.check_backend(), "database": self.check_database()}
        if results["backend"] is None and results["database"] is None:
            results["monitor"] = self.check_monitor()  # 后台或数据库有问题时看不出监控停没停，这一项先不动
        due = []
        for key, problem in results.items():
            s = self.state[key]
            if problem is None:
                if s["notified_at"] is not None:
                    due.append(("recovery", key))
                    s["recovered_after"] = (t - s["since"]).total_seconds() if s["since"] else 0
                s.update(fails=0, since=None, notified_at=None, count=0, detail=None, attempt_at=None)
                continue
            s["fails"] += 1
            s["since"] = s["since"] or t
            s["detail"] = problem
            if s["attempt_at"] is not None and t - s["attempt_at"] < RETRY_SEND:
                continue  # 上次泡泡没发出去，隔几分钟再试，不每分钟记一条
            if s["notified_at"] is None and s["fails"] >= FAILS_NEEDED:
                due.append(("problem", key))
            elif s["notified_at"] is not None and t - s["notified_at"] >= self.gap(s["count"]):
                due.append(("repeat", key))
        if due:
            self.notify(due, t)
        return due

    def notify(self, due: list[tuple[str, str]], t: datetime) -> None:
        lines, plain = [], []
        for label, kind in (("出问题", "problem"), ("还没恢复", "repeat"), ("已恢复", "recovery")):
            keys = [k for kd, k in due if kd == kind]
            if not keys:
                continue
            lines.append(f"**{label}**")
            for key in keys:
                s = self.state[key]
                if kind == "recovery":
                    minutes = int(s.get("recovered_after", 0) // 60)
                    text_ = f"{_clock(t)} 恢复正常，前后约 {max(minutes, 1)} 分钟"
                else:
                    text_ = f"{s['detail']}（{_clock(s['since'])} 起）"
                lines.append(f"- **{CHECKS[key]}**：{text_}")
                plain.append(f"{CHECKS[key]}：{text_}")
        problems = [k for kd, k in due if kd != "recovery"]
        if problems:
            title = f"【工作台告警】{CHECKS[problems[0]]}出问题" if len(problems) == 1 else f"【工作台告警】{len(problems)} 项出问题"
            if all(kd == "repeat" for kd, _ in due if kd != "recovery"):
                title = title.replace("出问题", "还没恢复")
        else:
            title = f"【工作台恢复】{CHECKS[due[0][1]]}已恢复" if len(due) == 1 else f"【工作台恢复】{len(due)} 项已恢复"
        body = "\n".join(lines)
        footer = "这条由后台之外的看门狗发出：后台自己挂了、卡住时也能报。急用时可在服务器上重启后台容器 shouhou-backend"
        to = self.receivers()
        base = settings.site_url
        url = f"{base}/#team/alerts" if base.startswith("https://") else ""
        sent, errors = 0, []
        for email in to:
            try:
                popo.send(email, title=title, body=body, footer=footer, plain=title + "\n" + "\n".join(plain), last=title,
                          url=url, link_text="打开工作台" if url else "", prefix="watchdog")
                sent += 1
            except popo.PopoError as exc:
                errors.append(f"{email}：{exc}")
        if not to:
            errors.append("还没设接收人")
        log.warning("看门狗%s：%s（发给 %d 人%s）", "告警" if problems else "恢复", title, sent,
                    "；" + "；".join(errors) if errors else "")
        for kind, key in due:
            if kind == "recovery":
                continue
            if sent:
                self.state[key].update(notified_at=t, attempt_at=None)
                self.state[key]["count"] += 1
            else:
                self.state[key]["attempt_at"] = t
        kind = "recovery" if not problems else "repeat" if all(kd == "repeat" for kd, _ in due if kd != "recovery") else "problem"
        self.record(title, body, to, sent > 0, "；".join(errors) or None, kind, t)

    def record(self, title, body, to, ok, error, kind, t) -> None:
        from app.models import AlertEvent

        try:
            with Session(self.engine) as session:
                session.add(AlertEvent(created_at=t, kind=kind, title=title[:200], body=body, keys=["watchdog"],
                                       receivers=to, ok=ok, error=error))
                session.commit()
        except Exception:  # noqa: BLE001  数据库连不上时只记日志
            log.warning("看门狗告警没记进数据库")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    dog = Watchdog()
    log.warning("看门狗启动：每 %d 秒看一次 %s、数据库和通道监控，连着 %d 次不对就报", INTERVAL, HEALTH_URL, FAILS_NEEDED)
    while True:
        try:
            dog.tick()
        except Exception:  # noqa: BLE001
            log.exception("看门狗这一轮出错")
        time.sleep(INTERVAL)


if __name__ == "__main__":
    main()
