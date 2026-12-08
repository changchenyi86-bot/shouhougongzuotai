// 值班排班：数据和规则都在旧运维门户。技术支持班 08:30 到次日 08:30，运维班按自然日，电话值班按月。
import { portal, portalGet, portalSend, rolesOf, type PortalUser } from "../api";

export type ShiftType = "support" | "ops";
export const SHIFT_TYPES: ShiftType[] = ["support", "ops"];
export const SHIFT_LABEL: Record<ShiftType, string> = { support: "技术支持", ops: "运维" };
export const SHIFT_HOURS: Record<ShiftType, string> = { support: "08:30 到次日 08:30", ops: "全天" };

export interface Shift {
  id: number;
  date: string;
  shift_type: ShiftType;
  engineer_id: number;
  engineer: string;
  note: string;
  updated_at: string;
  updated_by: string;
}
export interface Leave {
  id: number;
  user_id: number;
  user_name: string;
  start_date: string;
  end_date: string;
  type: string;
  note: string;
}
export interface PhoneDuty {
  year_month: string;
  engineer_id: number;
  engineer: string;
  note?: string;
}
export interface DutyView {
  shifts: Shift[];
  leaves: Leave[];
  phone_duty: PhoneDuty[];
}
export interface Swap {
  id: number;
  shift_id: number;
  target_shift_id: number;
  requester_id: number;
  target_user_id: number;
  status: "pending" | "approved" | "rejected" | "cancelled";
  created_at: string;
  updated_at: string;
  shift_date: string;
  shift_type: ShiftType;
  target_shift_date: string;
  target_shift_type: ShiftType;
  requester_name: string;
  target_user_name: string;
}

export const LEAVE_TYPES: [string, string][] = [
  ["annual", "年假"],
  ["sick", "病假"],
  ["personal", "事假"],
  ["other", "其他"],
];
export const leaveLabel = (t: string) => LEAVE_TYPES.find(([k]) => k === t)?.[1] ?? (t || "请假");

/** 排班、导入、电话值班、替别人登记请假：旧系统的超级管理员、管理员、排班管理员 */
export const canManageDuty = (u: PortalUser | null) => rolesOf(u).some((r) => r === "super_admin" || r === "admin" || r === "duty_manager");
/** 自动排班、替别人登记请假还多一个平台管理员 */
export const canAutoSchedule = (u: PortalUser | null) => canManageDuty(u) || rolesOf(u).includes("platform_admin");

// ---------- 日期（一律按北京时间） ----------
const BJ = 8 * 3600_000;
/** 北京时间的今天、现在是几点几分（分钟数）、技术支持班算哪天 */
export function nowBJ() {
  const d = new Date(Date.now() + BJ);
  const today = d.toISOString().slice(0, 10);
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  return { today, month: today.slice(0, 7), supportDate: minutes < 510 ? addDays(today, -1) : today };
}
export function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const weekdayOf = (day: string) => "日一二三四五六"[new Date(`${day}T00:00:00Z`).getUTCDay()];
export const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
/** 这个月日历要显示的格子：从月初那周的周一到月末那周的周日 */
export function monthGrid(month: string) {
  const first = `${month}-01`;
  const dow = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const start = addDays(first, -dow);
  const last = addDays(addMonth(first, 1), -1);
  const lastDow = (new Date(`${last}T00:00:00Z`).getUTCDay() + 6) % 7;
  const end = addDays(last, 6 - lastDow);
  const days: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  return days;
}
export function addMonth(day: string, n: number) {
  const d = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
export const monthLabel = (month: string) => `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;
export const shortDay = (day: string) => `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`;

/** 这个班碰上的请假：技术支持班跨到第二天早上，第二天请假也算 */
export function leavesOf(s: Pick<Shift, "date" | "shift_type" | "engineer_id">, leaves: Leave[]) {
  const end = s.shift_type === "support" ? addDays(s.date, 1) : s.date;
  return leaves.filter((l) => l.user_id === s.engineer_id && l.start_date <= end && l.end_date >= s.date);
}

// ---------- 接口 ----------
const PLAIN: [RegExp, string][] = [
  [/^invalid duty swap request: /, ""],
  [/^start_date must be <= end_date$/, "结束日期不能早于开始日期"],
  [/^request is not pending$/, "这个换班请求已经处理过了，刷新看看"],
  [/^request not found$/, "换班请求不存在，可能已经被撤回"],
  [/^invalid (start|end)_date$/, "日期不对"],
  [/^missing start\/end$/, "日期不对"],
  [/^items required$/, "没有要保存的改动"],
  [/^year_month must be YYYY-MM$/, "月份不对"],
  [/^engineer not found$|^user not found$/, "这个人在旧系统里找不到了，换一个人"],
  [/^invalid user_id$/, "请选择请假的人"],
  [/^open file failed$|^invalid xlsx$|^read sheet failed$/, "读不了这个文件，请用下载的模板另存为 .xlsx 再传"],
  [/^empty workbook$|^no data rows$/, "文件里没有排班数据"],
];
const plain = <T>(p: Promise<T>) =>
  p.catch((e: Error) => {
    for (const [re, text] of PLAIN) if (re.test(e.message)) e.message = text ? text : e.message.replace(re, "");
    throw e;
  });

/** 范围里的排班、请假、电话值班；end 多取一天，技术支持班第二天早上的请假也能算进来 */
export const fetchRange = (start: string, end: string) =>
  plain(portalGet<DutyView>("duty/range-view", { start, end: addDays(end, 1) })).then((v) => ({
    shifts: v?.shifts ?? [],
    leaves: v?.leaves ?? [],
    phone_duty: v?.phone_duty ?? [],
  }));
/** 我接下来的班（最多 20 个） */
export const fetchMine = () => plain(portalGet<Shift[] | null>("duty/me")).then((d) => d ?? []);
export const fetchPhoneList = (fromYear: number, toYear: number) =>
  plain(portalGet<PhoneDuty[] | null>("duty/phone/list", { year_from: fromYear, year_to: toYear })).then((d) => d ?? []);
export const savePhones = (items: PhoneDuty[]) => plain(portalSend<unknown>("PUT", "duty/phone/batch", { items }));

export const fetchSwaps = () => plain(portalGet<Swap[] | null>("duty/swap/me")).then((d) => d ?? []);
export const fetchPendingSwaps = () => plain(portalGet<Swap[] | null>("admin/duty/swap/pending")).then((d) => d ?? []);
/** 旧系统遇到「这两个班已经有待处理的换班」只回一句服务内部错误，这里说成人话 */
export const askSwap = (shift_id: number, target_shift_id: number, target_user_id: number) =>
  plain(portalSend<Swap>("POST", "duty/swap", { shift_id, target_shift_id, target_user_id })).catch((e: Error) => {
    if (/^服务内部错误/.test(e.message)) e.message = "没发出去：这两个班里可能有一个已经在等别的换班请求，先到「换班」里看看";
    throw e;
  });
/** 正在等回复的换班牵涉到的班：自己发起的记 out，别人找自己的记 in */
export function pendingShifts(swaps: Swap[], meId: number) {
  const m = new Map<number, "out" | "in">();
  for (const s of swaps)
    if (s.status === "pending") {
      const dir = s.requester_id === meId ? "out" : "in";
      m.set(s.shift_id, dir);
      m.set(s.target_shift_id, dir);
    }
  return m;
}
export const answerSwap = (id: number, act: "accept" | "reject" | "cancel") => plain(portalSend<unknown>("POST", `duty/swap/${id}/${act}`));

export interface LeaveDraft {
  id?: number;
  user_id: number;
  start_date: string;
  end_date: string;
  type: string;
  note: string;
}
/** 普通人只能登记自己的（旧系统强制），管理员能替别人登记 */
export const saveLeave = (d: LeaveDraft) => plain(portalSend<Leave>("POST", "duty/leave", d));
export const deleteLeave = (id: number) => plain(portalSend<unknown>("DELETE", `duty/leave/${id}`));

/** 排一个班；engineer_id 为 0 表示这天空着 */
export const saveShift = (date: string, shift_type: ShiftType, engineer_id: number, note: string) =>
  plain(portalSend<Shift>("POST", "admin/duty/shift", { date, shift_type, engineer_id, note }));
export const deleteShift = (id: number) => plain(portalSend<unknown>("DELETE", `admin/duty/shift/${id}`));

// ---------- 自动排班 ----------
export interface AutoRequest {
  start: string;
  end: string;
  shift_type: ShiftType;
  org_group: string;
  fill_empty_only: boolean;
  exclude_user_ids: number[];
  exclude_dates: string[];
  publish_after: boolean;
  seed?: number;
  preview_token?: string;
  /** 固定轮转：按这个顺序轮；continue_rotation 接着上次轮到的人往下排 */
  ordered_user_ids?: number[];
  continue_rotation?: boolean;
}
export interface AutoPlanItem {
  date: string;
  shift_type: ShiftType;
  action: "assign" | "keep_existing" | "clear" | "skip_excluded" | "unavailable";
  prev_engineer_id?: number;
  prev_engineer?: string;
  engineer_id?: number;
  engineer?: string;
  reason?: string;
}
export interface AutoPreview {
  seed: number;
  preview_token: string;
  summary: { total_days: number; assigned: number; skipped: number; unfilled?: number; warnings?: string[] };
  plan: AutoPlanItem[];
  history_stats?: { user_id: number; name: string; duties: number; weekend: number }[];
}
export const previewAuto = (r: AutoRequest) => plain(portal<AutoPreview>("admin/duty/auto-schedule?dry_run=1", { method: "POST", body: JSON.stringify(r) }));
export const runAuto = (r: AutoRequest) => plain(portalSend<AutoPreview["summary"]>("POST", "admin/duty/auto-schedule", r));

// ---------- Excel 导入 ----------
export interface ImportResult {
  total: number;
  success: number;
  failed: number;
  errors?: string[];
  date_from?: string;
  date_to?: string;
}
/** 模板是旧系统现生成的 xlsx，经后台取回来再存成文件 */
export async function downloadTemplate() {
  const res = await fetch("/api/portal/admin/duty/template");
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg = body?.error || body?.detail;
    throw new Error(typeof msg === "string" && msg ? msg : `下载失败（${res.status}）`);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = "值班导入模板.xlsx";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** 校验不过时旧系统一条都不导，把每行的问题带回来 */
export async function importExcel(file: File, overwrite: boolean): Promise<ImportResult> {
  const form = new FormData();
  form.append("file", file);
  if (overwrite) form.append("overwrite", "1");
  const res = await fetch("/api/portal/admin/duty/import", { method: "POST", body: form });
  let body: { data?: ImportResult; error?: string; detail?: string } | null = null;
  try {
    body = await res.json();
  } catch {
    /* 不是 JSON */
  }
  if (res.ok && !body?.error) return body?.data ?? { total: 0, success: 0, failed: 0 };
  const msg = body?.error || body?.detail || `导入失败（${res.status}）`;
  const err = new Error(PLAIN.find(([re]) => re.test(msg))?.[1] || msg) as Error & { result?: ImportResult };
  err.result = body?.data;
  throw err;
}
