// 旧运维门户（售后任务、客户资料）的接口：工作台后台以本人身份转发到旧系统（backend/app/api/portal.py）。
// 旧系统统一回 {data, error}；出错时 error 是原因，有的是英文，这里换成看得懂的话。
import { AUTH_REQUIRED } from "../api";

const PLAIN: Record<string, string> = {
  "task not found": "任务不存在，可能已经被删除",
  "invalid task payload": "填写的内容不完整",
  "invalid task status transition": "任务状态已经变了，请刷新后再试",
  "task already claimed": "任务已经被别人认领了",
  "audit comment required": "请填写说明",
  forbidden: "你在旧系统里没有这个权限",
  "invalid body": "提交的内容格式不对",
  "invalid params": "填写的内容不完整",
  "url must start with http(s)://": "网址要以 http:// 或 https:// 开头",
  "invalid id": "编号不对",
  "Not Found": "这个功能还没搬进工作台",
  // ED运维任务的类型管理
  "work task type not found": "这个类型不存在，可能已经被删除，请刷新后再试",
  "invalid work task type payload": "类型标识要以小写字母开头，只用小写字母、数字和下划线，2 到 64 位；名称不能为空，也不能叫「日常任务」",
  "work task type code already exists": "这个类型标识已经有了，换一个",
  "work task type is in use": "已有任务在用这个类型，不能删除；可以改成「停用」，停用不影响历史任务",
};

export class PortalError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function portal<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/portal/${path}`, {
    ...init,
    // 传文件时让浏览器自己写 multipart 的 Content-Type
    headers: init?.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  let body: { data?: unknown; error?: unknown; detail?: unknown } | null = null;
  try {
    body = await res.json();
  } catch {
    /* 前面的网页服务器直接挡下的，不是 JSON */
  }
  if (res.ok && !body?.error) return body?.data as T;
  // 401 只会是工作台自己没登录（旧系统拒绝凭证时后台已换成 502）
  if (res.status === 401) window.dispatchEvent(new Event(AUTH_REQUIRED));
  const raw = body?.error || body?.detail;
  let msg = typeof raw === "string" ? raw : raw ? JSON.stringify(raw) : "";
  msg = PLAIN[msg] ?? msg;
  if (!msg) msg = res.status === 502 || res.status === 504 ? "工作台后台暂时连不上，请稍后再试" : `请求失败（${res.status}）`;
  throw new PortalError(msg, res.status);
}

export const portalGet = <T>(path: string, params: Record<string, string | number | undefined> = {}) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return portal<T>(s ? `${path}?${s}` : path);
};
export const portalSend = <T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown) =>
  portal<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

/** 旧系统里的我：权限按旧系统的角色算 */
export interface PortalUser {
  id: number;
  name: string;
  email: string;
  /** 可能是逗号分隔的多个角色 */
  role: string;
  org_group: string;
  status: string;
}

let meCache: Promise<PortalUser> | null = null;
/** 旧系统里的我，一次打开只问一次；失败了下次再问 */
export function fetchPortalMe(fresh = false): Promise<PortalUser> {
  if (!meCache || fresh) {
    meCache = portal<PortalUser>("auth/me");
    meCache.catch(() => (meCache = null));
  }
  return meCache;
}

export const rolesOf = (u: Pick<PortalUser, "role"> | null) =>
  (u?.role ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);

/** 能发布、改、删任务：旧系统的超级管理员、运维管理员、任务中心管理员 */
export const isTaskManager = (u: PortalUser | null) =>
  rolesOf(u).some((r) => r === "super_admin" || r === "ops_admin" || r === "task_center_admin");

/** 旧系统里的同事（转派、指定负责人用） */
export interface PortalPerson {
  id: number;
  name: string;
  email: string;
  org_group: string;
  role: string;
  status: string;
}

// 旧系统内置的账号，不是真人，选人时不列
const SYSTEM_NAMES = new Set(["Super Admin", "Duty Manager QA"]);
const GROUP_ORDER = ["运维组", "实施组", "技术支持组", "BI组", "驻场组", "商务组"];

let peopleCache: Promise<PortalPerson[]> | null = null;
export function fetchPeople(): Promise<PortalPerson[]> {
  if (!peopleCache) {
    peopleCache = portalGet<{ items: PortalPerson[] }>("users", { status: "approved" }).then((d) =>
      (d?.items ?? [])
        .filter((p) => p.name?.trim() && !SYSTEM_NAMES.has(p.name.trim()) && p.email?.toLowerCase() !== "admin@example.com")
        .sort(
          (a, b) =>
            rank(a.org_group) - rank(b.org_group) || (a.org_group || "").localeCompare(b.org_group || "", "zh-CN") || a.name.localeCompare(b.name, "zh-CN"),
        ),
    );
    peopleCache.catch(() => (peopleCache = null));
  }
  return peopleCache;
}
const rank = (g: string) => {
  const i = GROUP_ORDER.indexOf((g || "").trim());
  return i < 0 ? GROUP_ORDER.length : i;
};

/** 旧系统的时间都带时区，按北京时间显示 */
const BJ = { timeZone: "Asia/Shanghai" } as const;
export function fmtDate(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("sv-SE", BJ);
}
export function fmtDateTime(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.toLocaleDateString("sv-SE", BJ)} ${d.toLocaleTimeString("zh-CN", { ...BJ, hour: "2-digit", minute: "2-digit", hour12: false })}`;
}
/** 今天（北京时间）YYYY-MM-DD */
export const todayBJ = () => new Date().toLocaleDateString("sv-SE", BJ);
