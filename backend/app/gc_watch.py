"""垃圾回收：后台只有一个 Python 进程，一次全量垃圾回收会停住所有请求。

12-07 切页面一阵一阵卡时，剖析里有几次本该几微秒的地方花了 0.15–0.23 秒，像是正好碰上全量回收（推断）。
启动完把启动时建好、不会再释放的对象（模块、表结构、接口定义等）冻结，之后的全量回收不用再一遍遍查它们；
停顿超过 100 毫秒的回收记一条日志，下次再卡能对上。

12-07 上线后日志里每 3–10 秒就有一次 0.2–0.4 秒的停顿。Python 默认每新增 700 个对象就做一次最年轻一代的回收，
一个查几百行的请求还没处理完，它手上的对象就被当成「活得久」一路升到最老一代；这些对象请求一结束就没了，
可「最老一代新进了多少」只增不减，攒够四分之一就触发一次全量回收，要把最老一代整个查一遍。
把门槛调到 5 万：请求里的临时对象在下一次回收前就已经释放，
不再升代，全量回收跟着少很多；每次年轻代回收多查些对象，也只是几毫秒。
每 10 分钟记一行这段时间各代回收了几次、共停了多久，看效果。
"""
import collections
import gc
import logging
import time

log = logging.getLogger(__name__)

SLOW_SECONDS = 0.1
THRESHOLDS = (50_000, 20, 20)  # 默认 (700, 10, 10)
SUMMARY_SECONDS = 600

_started: float | None = None
_window: dict[int, list] = {}  # 代 → [次数, 共停多少秒, 最长一次]
_window_from = time.monotonic()


def _callback(phase: str, info: dict) -> None:
    global _started, _window_from
    if phase == "start":
        _started = time.perf_counter()
        return
    if _started is None:
        return
    took, _started = time.perf_counter() - _started, None
    gen = info.get("generation")
    w = _window.setdefault(gen, [0, 0.0, 0.0])
    w[0] += 1
    w[1] += took
    w[2] = max(w[2], took)
    if took >= SLOW_SECONDS:
        log.warning("垃圾回收停顿 %.0f 毫秒（第 %s 代，回收 %s 个对象）", took * 1000, gen, info.get("collected"))
    now = time.monotonic()
    if now - _window_from >= SUMMARY_SECONDS:
        parts = [f"第 {g} 代 {n} 次共 {total * 1000:.0f} 毫秒（最长 {longest * 1000:.0f}）"
                 for g, (n, total, longest) in sorted(_window.items())]
        log.info("最近 %.0f 分钟垃圾回收：%s", (now - _window_from) / 60, "，".join(parts))
        _window.clear()
        _window_from = now


def install() -> None:
    """每个进程只做一次（测试里每个用例都会走一遍启动）。"""
    if _callback in gc.callbacks:
        return
    gc.callbacks.append(_callback)
    gc.collect()
    gc.freeze()
    gc.set_threshold(*THRESHOLDS)


def snapshot(top: int = 30) -> dict:
    """排查用：现在各代有多少对象、最老一代里哪些类型最多（会把最老一代整个过一遍，约几十到几百毫秒）。"""
    old = gc.get_objects(generation=2)
    kinds = collections.Counter(type(o).__qualname__ for o in old)
    return {
        "thresholds": gc.get_threshold(),
        "counts": gc.get_count(),
        "frozen": gc.get_freeze_count(),
        "oldest": len(old),
        "stats": gc.get_stats(),
        "top_types": kinds.most_common(top),
    }
