import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Channel } from "./api";
import {
  AlertWatcher,
  askDesktopPermission,
  desktopState,
  getAlertPrefs,
  playDing,
  setAlertPrefs,
  subscribeAlertPrefs,
  type DesktopState,
} from "./alerts";

export const useAlertPrefs = () => useSyncExternalStore(subscribeAlertPrefs, getAlertPrefs);

/** 登录后一直盯着：工作台不在眼前时有新消息就在标签页上提示 */
export function useNewMessageAlerts(active: boolean, onOpen: (channel: Channel, groupId: string) => void) {
  const open = useRef(onOpen);
  open.current = onOpen;
  useEffect(() => {
    if (!active) return;
    const watcher = new AlertWatcher((c, g) => open.current(c, g));
    watcher.start();
    return () => watcher.stop();
  }, [active]);
}

const DENIED_TIP = "浏览器已禁止这个网站弹通知：点地址栏左边的图标，把「通知」改成「允许」后刷新页面";
const INSECURE_TIP = "浏览器只在 https 地址下允许桌面通知，请用 https://help-analysis.163yun.com 打开工作台";

function afterAsk(state: DesktopState, notify: (text: string) => void) {
  if (state === "granted") {
    setAlertPrefs({ desktop: true, asked: true });
    notify("桌面通知已打开：工作台不在眼前时，新消息会在屏幕角上弹出来");
  } else if (state === "denied") {
    setAlertPrefs({ asked: true });
    notify(DENIED_TIP);
  }
}

/** 会话页顶部问一次：要不要打开桌面通知。只在浏览器还没问过、这台电脑上也没点过「不用了」时出现 */
export function DesktopAsk({ admin, notify }: { admin: boolean; notify: (text: string) => void }) {
  const prefs = useAlertPrefs();
  const [state, setState] = useState(desktopState);
  if (prefs.asked || state !== "default") return null;
  const what = admin ? "有会话等你分配、或有人转给你" : "分给你的会话来了新消息";
  return (
    <div className="alert-ask">
      <span>
        工作台在后台时，{what}，浏览器标签上会显示数字并闪烁。打开桌面通知后，切到别的软件也能在屏幕角上看到。
      </span>
      <button
        className="primary"
        onClick={async () => {
          const next = await askDesktopPermission();
          setState(next);
          afterAsk(next, notify);
        }}
      >
        打开桌面通知
      </button>
      <button className="link" onClick={() => setAlertPrefs({ asked: true, desktop: false })}>
        不用了
      </button>
    </div>
  );
}

/** 右上角菜单里的「新消息提醒」：桌面通知、提示音，记在这台电脑的浏览器里 */
export function AlertMenuItems({ notify }: { notify: (text: string) => void }) {
  const prefs = useAlertPrefs();
  const [state, setState] = useState(desktopState);
  const desktopOn = state === "granted" && prefs.desktop;
  const desktopNote = { insecure: "要用 https 地址", unsupported: "浏览器不支持", denied: "浏览器已禁止", default: "关", granted: prefs.desktop ? "开" : "关" }[state];

  const toggleDesktop = async () => {
    if (state === "insecure") return notify(INSECURE_TIP);
    if (state === "unsupported") return notify("这个浏览器不支持桌面通知，标签页上的数字提示照常有");
    if (state === "denied") return notify(DENIED_TIP);
    if (state === "default") {
      const next = await askDesktopPermission();
      setState(next);
      return afterAsk(next, notify);
    }
    setAlertPrefs({ desktop: !prefs.desktop, asked: true });
  };

  const toggleSound = () => {
    const sound = !prefs.sound;
    setAlertPrefs({ sound });
    if (sound) playDing(); // 打开时先响一声听听
  };

  return (
    <>
      <div className="menu-label" title="工作台不在眼前时，分给你的会话来了新消息，浏览器标签上会显示数字并闪烁；回到工作台就清零">
        新消息提醒
      </div>
      <button role="menuitemcheckbox" aria-checked={desktopOn} onClick={toggleDesktop} title="切到别的软件时，在屏幕角上弹出新消息，点一下直接打开那个群">
        桌面通知
        <small>{desktopNote}</small>
        <i className={`mini-switch ${desktopOn ? "on" : ""}`} aria-hidden />
      </button>
      <button role="menuitemcheckbox" aria-checked={prefs.sound} onClick={toggleSound} title="来新消息时「叮咚」响一声">
        提示音
        <small>{prefs.sound ? "开" : "关"}</small>
        <i className={`mini-switch ${prefs.sound ? "on" : ""}`} aria-hidden />
      </button>
    </>
  );
}
