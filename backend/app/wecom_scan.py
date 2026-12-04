"""发送电脑上的企业微信要扫码时（被踢下线要重新登录、弹出扫码验证），发送程序传上来的画面，和管理员要它做的事。

- 画面只放在后台内存里：二维码等于登录凭据，不进数据库、不写日志。扫完（发送程序报「不用扫了」）马上清掉；
  发送程序超过 STALE_SECONDS 没传新画面也当作没有。后台重启后，发送程序最多 20 秒内会重新传。
- 管理员在工作台点「刷新二维码」「打开企业微信」、点截图上的按钮，先排在这里，发送程序下一次心跳时领走照做
  （要扫码时它每 3 秒心跳一次）。
"""

import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

KINDS = ("login", "verify", "screen", "not_running")
STALE_SECONDS = 90  # 发送程序多久没传新画面，就当作没有（电脑断网、发送程序关了）
COMMAND_TTL = 60  # 管理员点的操作多久没被领走就作废（发送程序不在了，不要等它回来再点）
MAX_IMAGE_BYTES = 6 * 1024 * 1024
FEATURE = "scan"  # 会传扫码画面、会照做工作台操作的发送程序领任务时报上来的

KIND_LABEL = {"login": "要扫码登录", "verify": "要扫码验证", "screen": "没登录", "not_running": "没有运行"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass
class Scan:
    agent_id: str
    kind: str
    note: str
    image: bytes | None
    width: int
    height: int
    qr: list[int] | None
    seq: int
    received_at: datetime
    received_mono: float
    since: datetime  # 这一次要扫码从什么时候开始（画面换了也不变）
    expires_at: datetime | None = None  # 验证窗口上的倒计时到点的时间


@dataclass
class _Commands:
    items: list[dict] = field(default_factory=list)


_scans: dict[str, Scan] = {}
_commands: dict[str, _Commands] = {}
_lock = threading.Lock()


def put(agent_id: str, kind: str, note: str, image: bytes | None, width: int, height: int,
        qr: list[int] | None, seq: int, expires_in: int | None = None) -> Scan:
    with _lock:
        old = _scans.get(agent_id)
        since = old.since if old is not None and not _stale(old) else _now()
        scan = Scan(agent_id=agent_id, kind=kind, note=note, image=image, width=width, height=height, qr=qr, seq=seq,
                    received_at=_now(), received_mono=time.monotonic(), since=since,
                    expires_at=_now() + timedelta(seconds=expires_in) if expires_in is not None else None)
        _scans[agent_id] = scan
        return scan


def clear(agent_id: str) -> None:
    with _lock:
        _scans.pop(agent_id, None)
        _commands.pop(agent_id, None)


def _stale(scan: Scan) -> bool:
    return time.monotonic() - scan.received_mono > STALE_SECONDS


def current(agent_id: str) -> Scan | None:
    with _lock:
        scan = _scans.get(agent_id)
        if scan is not None and _stale(scan):
            _scans.pop(agent_id, None)
            return None
        return scan


def summary(agent_id: str) -> dict | None:
    """给工作台看的（谁都能看）：要不要扫码、什么时候的画面。不含画面本身。"""
    scan = current(agent_id)
    if scan is None:
        return None
    return {"kind": scan.kind, "note": scan.note, "seq": scan.seq, "has_image": scan.image is not None,
            "width": scan.width, "height": scan.height, "captured_at": scan.received_at, "since": scan.since,
            "qr": scan.qr, "expires_at": scan.expires_at}


def queue(agent_id: str, kind: str, **extra) -> dict:
    """排一条要发送程序做的事。同一种只留最新的一条（连点几次「刷新」只刷一次）。"""
    command = {"id": uuid.uuid4().hex[:12], "type": kind, **extra}
    with _lock:
        box = _commands.setdefault(agent_id, _Commands())
        box.items = [c for c in box.items if c["type"] != kind and time.monotonic() - c["_at"] <= COMMAND_TTL]
        box.items.append({**command, "_at": time.monotonic()})
    return command


def take(agent_id: str) -> list[dict]:
    """发送程序心跳时领走排着的事（领走就删）。"""
    with _lock:
        box = _commands.pop(agent_id, None)
    if box is None:
        return []
    return [{k: v for k, v in c.items() if k != "_at"} for c in box.items if time.monotonic() - c["_at"] <= COMMAND_TTL]


def reset() -> None:
    """测试用。"""
    with _lock:
        _scans.clear()
        _commands.clear()
