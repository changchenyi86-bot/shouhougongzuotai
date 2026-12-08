import { useEffect, useState } from "react";

/**
 * 上线新版网页后，开着的工作台页面自己换成新版。
 *
 * 12-07 会话页少刷新的修复上线后，同事浏览器里开着的页面还是旧版，照样每 10 秒刷新，要大家手动按 F5 才用上。
 * 现在每 3 分钟读一次首页（只到网页服务器，不经后台），里面的脚本文件名变了就是上了新版：
 * 标签页在后台、页面上没有没发出去的文字或附件时直接刷新；否则顶部提示「工作台有新版本」，点一下刷新，
 * 之后切到别的标签页时也会自动刷新。刷新前把会话页打开的群记下来，刷新后接着打开它。
 */
const CHECK_MS = 3 * 60_000;
const KEEP_KEY = "workbench-keep"; // 刷新前记下的页面状态（同一个标签页里有效）
const RELOADED_KEY = "workbench-reloaded-for"; // 为哪个新版刷新过：刷新后还是旧版就不再自动刷，免得来回刷

const kept: Record<string, unknown> = {};

/** 页面上要在刷新后接着用的状态（如会话页打开的群），刷新前一起存下来 */
export function keepForReload(key: string, value: unknown): void {
  kept[key] = value;
}

/** 读出上次自动刷新前存下的状态，读一次就清掉 */
export function restoredAfterReload<T>(key: string): T | null {
  try {
    const all = JSON.parse(sessionStorage.getItem(KEEP_KEY) ?? "{}");
    if (!(key in all)) return null;
    const value = all[key] as T;
    delete all[key];
    sessionStorage.setItem(KEEP_KEY, JSON.stringify(all));
    return value;
  } catch {
    return null;
  }
}

/** 页面现在用的脚本：正式环境是 /assets/index-<指纹>.js，本机开发没有指纹就不检查 */
function scriptOf(html: string): string | null {
  const m = html.match(/<script[^>]*type="module"[^>]*src="([^"]*\/assets\/[^"]+\.js)"/);
  return m ? m[1] : null;
}

function currentScript(): string | null {
  const el = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]');
  return el ? el.getAttribute("src") : null;
}

/** 有没有没发出去的东西：输入框里的文字、标了 data-unsaved 的地方（如输入框里待发的附件） */
function hasUnsaved(): boolean {
  if (document.querySelector('[data-unsaved="1"]')) return true;
  const fields = document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
    'textarea, input:not([type]), input[type="text"], input[type="search"]',
  );
  return Array.from(fields).some((f) => f.value.trim() !== "");
}

/** 刷新成新版（先记下页面状态）。点提示条的刷新也走这里 */
export function reloadToNewVersion(script?: string): void {
  try {
    sessionStorage.setItem(KEEP_KEY, JSON.stringify(kept));
    if (script) sessionStorage.setItem(RELOADED_KEY, script);
  } catch {
    // 存不下就不记，照样刷新
  }
  location.reload();
}

/** 有新版时返回 true（用来显示提示条）；标签页在后台、没有没发出去的东西时直接刷新 */
export function useNewVersion(): boolean {
  const [fresh, setFresh] = useState<string | null>(null);

  useEffect(() => {
    const mine = currentScript();
    if (!mine) return; // 本机开发
    let stopped = false;
    const check = async () => {
      try {
        const r = await fetch("/", { cache: "no-store", credentials: "same-origin" });
        if (!r.ok) return;
        const latest = scriptOf(await r.text());
        if (!stopped && latest && latest !== mine) setFresh(latest);
      } catch {
        // 网络不通时下次再看
      }
    };
    void check();
    const timer = window.setInterval(check, CHECK_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!fresh) return;
    // 刚为这个版本刷新过、却还是旧版（缓存等原因）：只留提示条，不再自动刷
    if (sessionStorage.getItem(RELOADED_KEY) === fresh) return;
    const tryReload = () => {
      if (document.hidden && !hasUnsaved()) reloadToNewVersion(fresh);
    };
    tryReload();
    document.addEventListener("visibilitychange", tryReload);
    return () => document.removeEventListener("visibilitychange", tryReload);
  }, [fresh]);

  return fresh !== null;
}
