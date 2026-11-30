"""主循环：心跳、领取任务、操作企业微信发送、回报结果。

不依赖 Windows，便于测试；真正操作界面的是 ui.WeComDriver。
"""

import logging
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from wecom_agent.config import AgentConfig
from wecom_agent.server import Server, ServerError, ServerRejected, Task

log = logging.getLogger("wecom_agent")


@dataclass
class SendResult:
    ok: bool
    error: str | None = None
    warning: str | None = None  # 发出去了，但有没做到的（如有人没 @ 上），工作台会提示
    # 失败时：确定什么都没发出（一个发送键都没按过）。工作台可以放心换同组的别的号再发
    nothing_sent: bool = False
    reason: str | None = None  # 失败的种类。group_not_found：这个号的企业微信里搜不到这个群


class Driver(Protocol):
    def status(self) -> tuple[bool, str]:
        """(企业微信是否可用, 说明)。"""

    def send(self, group_name: str, content: str, files: list[Path] | None = None,
             mentions: list | None = None) -> SendResult:
        """打开群、核对群名、先发图片和文件再发文字（文字里要 @ 的人在企业微信里真正 @）。
        任何一步不确定都要返回失败，不能发错群。"""


class Runner:
    def __init__(self, server: Server, driver: Driver, cfg: AgentConfig, sleep=time.sleep, clock=time.monotonic):
        self.server, self.driver, self.cfg = server, driver, cfg
        self.sleep, self.clock = sleep, clock
        self.pending: tuple[str, SendResult] | None = None  # 已发送但还没成功回报的结果
        self.last_send: float | None = None
        self.stop = threading.Event()
        self.ui_lock = threading.Lock()  # 发送时不做状态检查，避免抢窗口

    # ---------- 心跳 ----------

    def heartbeat_once(self) -> None:
        with self.ui_lock:
            ready, detail = self.driver.status()
        try:
            self.server.heartbeat(ready, detail)
        except (ServerError, ServerRejected) as exc:
            log.warning("心跳失败：%s", exc)

    def heartbeat_loop(self) -> None:
        while not self.stop.is_set():
            try:
                self.heartbeat_once()
            except Exception:  # noqa: BLE001  心跳出错不能让程序退出
                log.exception("检查企业微信状态出错")
            self.stop.wait(self.cfg.heartbeat_seconds)

    # ---------- 发送 ----------

    def step(self) -> float:
        """处理一轮，返回下一轮前要等的秒数。"""
        if self.pending:
            task_id, result = self.pending
            try:
                self.server.report(task_id, result.ok, result.error, result.warning,
                                   nothing_sent=result.nothing_sent, reason=result.reason)
            except ServerError as exc:
                log.warning("回报结果失败，稍后重试：%s", exc)
                return self.cfg.poll_seconds
            except ServerRejected as exc:
                log.error("服务端拒收结果，放弃回报：%s", exc)
            self.pending = None

        if self.last_send is not None:
            wait = self.cfg.min_interval_seconds - (self.clock() - self.last_send)
            if wait > 0:
                return wait

        asked = self.clock()
        try:
            task, retry_after = self.server.claim(self.cfg.long_poll_seconds)
        except (ServerError, ServerRejected) as exc:
            log.warning("领取任务失败：%s", exc)
            return max(self.cfg.poll_seconds, 10)
        if task is None:
            if self.cfg.long_poll_seconds > 0 and self.clock() - asked >= self.cfg.long_poll_seconds / 2:
                return retry_after  # 工作台已经替我们等过了，马上接着问
            # 工作台立刻回了“没有任务”（旧版工作台，或限速中）：隔一会儿再问
            return max(self.cfg.poll_seconds, retry_after)

        started = self.clock()
        self.pending = (task.id, self._send(task))
        self.last_send = self.clock()
        log.info("从领到任务到发送完成用了 %.2f 秒", self.last_send - started)
        return 0

    def _send(self, task: Task) -> SendResult:
        log.info("开始发送 %s 到「%s」", task.id, task.group_name)
        with tempfile.TemporaryDirectory(prefix="wecom-agent-") as tmp:
            try:
                files = [self.server.download(a, Path(tmp)) for a in task.attachments]
            except Exception as exc:  # noqa: BLE001
                log.warning("下载附件失败：%s", exc)
                return SendResult(False, f"发送电脑下载图片或文件失败，未发送：{exc}", nothing_sent=True)
            with self.ui_lock:
                try:
                    result = self.driver.send(task.group_name, task.content, files, task.mentions)
                except Exception as exc:  # noqa: BLE001
                    log.exception("发送出错")
                    result = SendResult(False, f"发送程序出错，未确认是否发出，请到群里确认：{exc}")
        if result.ok:
            log.info("已发送 %s%s", task.id, f"（{result.warning}）" if result.warning else "")
        else:
            log.warning("发送失败 %s：%s", task.id, result.error)
        return result

    def run(self) -> None:
        threading.Thread(target=self.heartbeat_loop, daemon=True).start()
        while not self.stop.is_set():
            wait = self.step()
            if wait > 0:
                self.sleep(wait)
