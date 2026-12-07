// 新消息提醒：工作台不在眼前（标签页在后台、浏览器窗口不在最前）时，
// 分给我的会话来了客户新消息、有会话转给我（管理员另有等他分配的会话），就在
// 标签页标题前加数字并闪烁、标签图标上画红色数字，可选弹桌面通知、响一声。回到工作台就清零。
import { type AlertItem, type Channel, fetchAlerts } from "./api";

// ---------- 个人设置（记在这台电脑的浏览器里） ----------

export interface AlertPrefs {
  /** 弹桌面通知（还要浏览器允许） */
  desktop: boolean;
  /** 来新消息时响一声 */
  sound: boolean;
  /** 会话页顶部「要不要打开桌面通知」的提示已经处理过（打开了或点了不用） */
  asked: boolean;
}

const PREFS_KEY = "msg-alerts";
const DEFAULT_PREFS: AlertPrefs = { desktop: true, sound: false, asked: false };
let prefs: AlertPrefs = readPrefs();
const listeners = new Set<() => void>();

function readPrefs(): AlertPrefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") };
  } catch {
    return DEFAULT_PREFS;
  }
}

export const getAlertPrefs = () => prefs;

export function setAlertPrefs(change: Partial<AlertPrefs>) {
  prefs = { ...prefs, ...change };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 浏览器禁用存储时只在这次打开里有效 */
  }
  listeners.forEach((l) => l());
}

export function subscribeAlertPrefs(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ---------- 桌面通知权限 ----------

/** insecure：浏览器只在 https 地址下允许桌面通知（用 IP 加端口打开的工作台用不了） */
export type DesktopState = "unsupported" | "insecure" | "default" | "denied" | "granted";

export function desktopState(): DesktopState {
  if (!window.isSecureContext) return "insecure";
  if (!("Notification" in window)) return "unsupported";
  return Notification.permission as DesktopState;
}

export async function askDesktopPermission(): Promise<DesktopState> {
  if (desktopState() !== "default") return desktopState();
  try {
    await Notification.requestPermission();
  } catch {
    /* 老浏览器只支持回调写法，结果照样从 permission 读 */
  }
  return desktopState();
}

// ---------- 提示音 ----------

let audio: AudioContext | null = null;

function audioContext(): AudioContext | null {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    return audio;
  } catch {
    return null;
  }
}

/** 浏览器要求先在页面上点过一下才能出声：打开了提示音的，点页面时顺便把声音准备好 */
export function unlockSound() {
  if (prefs.sound) audioContext();
}

/** 「叮咚」两声，很短 */
export function playDing() {
  const c = audioContext();
  if (!c) return;
  const t = c.currentTime + 0.02;
  for (const [freq, delay] of [[880, 0], [1320, 0.15]]) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t + delay);
    gain.gain.exponentialRampToValueAtTime(0.22, t + delay + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.4);
    osc.connect(gain).connect(c.destination);
    osc.start(t + delay);
    osc.stop(t + delay + 0.45);
  }
}

// ---------- 标签页图标和标题 ----------

const SPARKLE = "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"; // 和左上角的标志同一个图形

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const iconCache = new Map<string, string>();

/** 标签页图标：深色圆角方块里的白色星形；count > 0 时右上角压一个红底白字的数字 */
export function badgeIcon(count: number): string {
  const label = count <= 0 ? "" : count > 99 ? "99+" : String(count);
  const hit = iconCache.get(label);
  if (hit) return hit;
  const S = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  roundRect(ctx, 0, 0, S, S, 14);
  ctx.fillStyle = "#17171c";
  ctx.fill();
  const k = 2.6;
  ctx.save();
  ctx.translate(S / 2 - 12 * k, S / 2 - 10 * k);
  ctx.scale(k, k);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.2;
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.stroke(new Path2D(SPARKLE));
  ctx.restore();
  if (label) {
    const font = label.length > 2 ? 26 : 36;
    ctx.font = `700 ${font}px -apple-system, "Segoe UI", "PingFang SC", Arial, sans-serif`;
    const h = 44;
    const w = Math.max(h, ctx.measureText(label).width + 16);
    const x = S - w;
    roundRect(ctx, x, 0, w, h, h / 2);
    ctx.fillStyle = "#e5383b";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + w / 2, h / 2 + 2);
  }
  const url = canvas.toDataURL("image/png");
  iconCache.set(label, url);
  return url;
}

let iconLink: HTMLLinkElement | null = null;
let originalIcon: string | null = null;

function setTabIcon(count: number) {
  iconLink ??= document.querySelector<HTMLLinkElement>("link[rel~='icon']");
  if (!iconLink) {
    iconLink = document.createElement("link");
    iconLink.rel = "icon";
    document.head.appendChild(iconLink);
  }
  originalIcon ??= iconLink.getAttribute("href") ?? "";
  const href = count > 0 ? badgeIcon(count) : originalIcon || badgeIcon(0);
  if (href && iconLink.getAttribute("href") !== href) {
    iconLink.type = href.startsWith("data:image/png") ? "image/png" : "image/svg+xml";
    iconLink.href = href;
  }
}

// ---------- 定时：放在后台线程里，标签页在后台时浏览器也不会把它放慢到一分钟一次 ----------

function startTicker(onTick: () => void, ms: number): () => void {
  try {
    const src = `setInterval(function () { postMessage(0); }, ${ms});`;
    const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = onTick;
    return () => worker.terminate();
  } catch {
    const t = setInterval(onTick, ms);
    return () => clearInterval(t);
  }
}

// ---------- 盯新消息 ----------

const TICK_MS = 1000; // 标题一秒闪一次
const POLL_EVERY = 5; // 五秒问一次后台

const KIND_ORDER: Record<AlertItem["kind"], number> = { message: 0, unassigned: 1, assigned: 2, taken: 3 };

export class AlertWatcher {
  private cursor: string | null = null; // 上次问到的时间（后台的钟）；在眼前时为空
  private inflight = false;
  private seen = new Set<string>();
  private unread = 0;
  private ticks = 0;
  private flashOn = false;
  private stopped = true;
  private stopTicker: (() => void) | null = null;
  private readonly baseTitle = document.title;

  constructor(private readonly onOpen: (channel: Channel, groupId: string) => void) {}

  start() {
    this.stopped = false;
    this.stopTicker = startTicker(this.tick, TICK_MS);
    document.addEventListener("visibilitychange", this.changed);
    window.addEventListener("focus", this.changed);
    window.addEventListener("blur", this.changed);
    document.addEventListener("pointerdown", unlockSound, true);
    document.addEventListener("keydown", unlockSound, true);
    this.changed();
  }

  stop() {
    this.stopped = true;
    this.stopTicker?.();
    document.removeEventListener("visibilitychange", this.changed);
    window.removeEventListener("focus", this.changed);
    window.removeEventListener("blur", this.changed);
    document.removeEventListener("pointerdown", unlockSound, true);
    document.removeEventListener("keydown", unlockSound, true);
    this.clear();
  }

  /** 人在看工作台：标签页在前面，且浏览器窗口是当前窗口 */
  private looking() {
    return !document.hidden && document.hasFocus();
  }

  private changed = () => {
    if (this.stopped) return;
    if (this.looking()) {
      this.cursor = null;
      this.clear();
    } else if (this.cursor === null) {
      void this.poll(); // 刚离开：先记下现在的时间，之后来的才算新消息
    }
  };

  private tick = () => {
    if (this.stopped) return;
    if (this.looking()) {
      if (this.unread || this.cursor !== null) this.changed();
      return;
    }
    this.ticks += 1;
    if (this.unread) {
      this.flashOn = !this.flashOn;
      this.render();
    }
    if (this.cursor === null || this.ticks % POLL_EVERY === 0) void this.poll();
  };

  private remember(id: string) {
    this.seen.add(id);
    if (this.seen.size > 1000) this.seen = new Set([...this.seen].slice(-500));
  }

  private async poll() {
    if (this.inflight) return;
    this.inflight = true;
    try {
      const { now, items } = await fetchAlerts(this.cursor ?? undefined);
      const fresh = items.filter((i) => !this.seen.has(i.id));
      fresh.forEach((i) => this.remember(i.id));
      if (this.stopped || this.looking()) return; // 等结果的时候人回来了：这些他自己会看到
      this.cursor = now;
      if (fresh.length) this.arrive(fresh);
    } catch {
      /* 网络断了、后台重启：下次再问 */
    } finally {
      this.inflight = false;
    }
  }

  private arrive(items: AlertItem[]) {
    this.unread += items.length;
    this.flashOn = true;
    this.render();
    if (prefs.sound) playDing();
    if (prefs.desktop && desktopState() === "granted") this.notifyDesktop(items);
  }

  private render() {
    const n = this.unread;
    document.title = !n ? this.baseTitle : this.flashOn ? `【${n} 条新消息】${this.baseTitle}` : `(${n}) ${this.baseTitle}`;
    setTabIcon(n);
  }

  private clear() {
    this.unread = 0;
    this.flashOn = false;
    this.render();
  }

  /** 每个群一条通知（同一个群的新通知替换旧的）；一次来了很多群就合成一条 */
  private notifyDesktop(items: AlertItem[]) {
    const groups = new Map<string, AlertItem[]>();
    for (const i of items) {
      const key = `${i.channel}:${i.group_id}`;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    const icon = badgeIcon(0);
    const show = (title: string, body: string, tag: string, open?: AlertItem) => {
      try {
        const n = new Notification(title, { body, tag, icon, renotify: true } as NotificationOptions);
        n.onclick = () => {
          window.focus();
          if (open) this.onOpen(open.channel, open.group_id);
          n.close();
        };
      } catch {
        /* 有的浏览器只许在后台线程里发通知：只靠标签页提示 */
      }
    };
    if (groups.size > 3) {
      const names = [...groups.values()].map((g) => g[0].group_name || "客户群");
      show(`${groups.size} 个群有新消息`, names.slice(0, 5).join("、") + (names.length > 5 ? " 等" : ""), "many");
      return;
    }
    for (const [key, list] of groups) {
      const top = [...list].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind])[0];
      const name = top.group_name || "客户群";
      const msgs = list.filter((i) => i.kind !== "assigned" && i.kind !== "taken");
      const line = top.kind === "assigned" ? "" : `${top.sender_name ? `${top.sender_name}：` : ""}${top.preview || "发来一条消息"}`;
      const more = msgs.length > 1 ? `${msgs.length} 条新消息 · ` : "";
      if (top.kind === "taken") show(name, top.preview, key); // 已经不归我了，点了不打开
      // 被拉进来一起处理（技术支持和运维分工）时 preview 写明谁拉的；普通转交没有 preview
      else if (top.kind === "assigned") show(name, top.preview || "这个会话转给你处理了", key, top);
      else if (top.kind === "unassigned") show(`等你分配 · ${name}`, `${more}${line}`, key, top);
      else show(name, `${more}${line}`, key, top);
    }
  }
}
