import { useEffect, useRef, useState } from "react";

/**
 * 浏览器标签页现在是不是显示着（没切到后台、窗口没最小化）。
 *
 * 12-07 正式环境：十几个开在后台的工作台标签页照样每 10 秒重拉聊天记录、每 15 秒重拉群列表，
 * 后台只有一个处理进程，被这些用不上的刷新挤满，前台切页面要排队好几秒。所以定时刷新都只在显示着时做。
 */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const changed = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  return visible;
}

/**
 * 每隔 ms 毫秒调一次 fn，只在 enabled 且标签页显示着时调。切回来时上次调用已经超过 ms 就马上补一次，
 * 否则等到满 ms 再调；第一次（enabled 变成 true）马上调。
 */
export function useVisibleInterval(fn: () => void, ms: number, enabled = true): void {
  const visible = usePageVisible();
  const last = useRef(0);
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!enabled || !visible) return;
    const run = () => {
      last.current = Date.now();
      latest.current();
    };
    let timer: number | undefined;
    const first = window.setTimeout(
      () => {
        run();
        timer = window.setInterval(run, ms);
      },
      Math.max(0, last.current + ms - Date.now()),
    );
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [enabled, visible, ms]);
}
