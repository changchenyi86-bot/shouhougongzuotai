"""垃圾回收：后台只有一个 Python 进程，一次全量垃圾回收会停住所有请求。

12-07 切页面一阵一阵卡时，剖析里有几次本该几微秒的地方花了 0.15–0.23 秒，像是正好碰上全量回收（推断）。
启动完把启动时建好、不会再释放的对象（模块、表结构、接口定义等）冻结，之后的全量回收不用再一遍遍查它们；
停顿超过 100 毫秒的回收记一条日志，下次再卡能对上。
"""
import gc
import logging
import time

log = logging.getLogger(__name__)

SLOW_SECONDS = 0.1
_started: float | None = None


def _callback(phase: str, info: dict) -> None:
    global _started
    if phase == "start":
        _started = time.perf_counter()
        return
    if _started is None:
        return
    took, _started = time.perf_counter() - _started, None
    if took >= SLOW_SECONDS:
        log.warning("垃圾回收停顿 %.0f 毫秒（第 %s 代，回收 %s 个对象）", took * 1000,
                    info.get("generation"), info.get("collected"))


def install() -> None:
    """每个进程只做一次（测试里每个用例都会走一遍启动）。"""
    if _callback in gc.callbacks:
        return
    gc.callbacks.append(_callback)
    gc.collect()
    gc.freeze()
