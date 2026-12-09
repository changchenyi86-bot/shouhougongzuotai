// BI 运维任务（旧运维门户叫「BI变更管理」：任务记录、排期与版本看板）的接口和口径。
// 数据、校验、权限、版本同步都在旧系统；这里的筛选、校验、冲突检查、版本推定照旧系统前端写，两边看到的一样。
import { portalGet, portalSend, rolesOf, type PortalUser } from "../api";

/* ---------- 类型 ---------- */

export interface ChangeLog {
  action?: string;
  changed_fields?: Record<string, { before: string; after: string }>;
  at?: string;
  operator?: string;
  from_progress?: string;
  to_progress?: string;
  from_current_version?: string;
  to_current_version?: string;
  from_target_version?: string;
  to_target_version?: string;
  issue?: string;
  attention_items?: string;
  script_upgrade?: string;
  time_note?: string;
  note?: string;
}

export interface Change {
  id: number;
  change_id: string;
  title: string;
  product_type: string;
  change_type: string;
  risk_level: string;
  current_version: string;
  target_version: string;
  progress: string;
  status: string;
  attention_items?: string | null;
  script_upgrade?: string | null;
  issue?: string | null;
  change_background?: string | null;
  risk_assessment?: string;
  risk_points?: string;
  risk_control?: string;
  background?: string | null;
  remark?: string;
  detail?: string;
  impact_scope?: string;
  customer_id: number;
  customer_name: string | null;
  system_name: string | null;
  applicant_name: string;
  apply_time: string;
  plan_start_time: string;
  plan_end_time: string;
  time_note?: string | null;
  executors: string[] | null;
  execute_steps?: string;
  rollback_condition?: string;
  rollback_plan?: string;
  verify_method?: string;
  progress_logs?: ChangeLog[] | null;
  actual_start_time?: string | null;
  actual_end_time?: string | null;
  verify_result?: string;
  verify_time?: string | null;
  verifier?: string;
  created_at: string;
  updated_at: string;
  revision: number;
  environment?: string;
  business_line?: string;
  customer_env_id?: number;
  environment_instance_id?: number;
  environment_name?: string;
  confirmed_version?: string;
  version_confirmed_at?: string | null;
  version_confirmed_by?: string;
  version_confirmation_note?: string;
  can_update?: boolean;
}

/* ---------- 任务记录：筛选 ---------- */

export const PROGRESS_OPTIONS = ["准备中", "执行中", "待验证", "已完成", "暂停", "回滚"];
export const RISK_LABELS: Record<string, string> = { low: "低风险", medium: "中风险", high: "高风险" };

export const DEFAULT_FILTERS = {
  keyword: "",
  progress: "",
  script_upgrade: "",
  scope: "all",
  executor: "",
  environment: "",
  risk_level: "",
  active_only: false,
  needs_review: false,
  issue_only: false,
  created_start: "",
  created_end: "",
  plan_start: "",
  plan_end: "",
  actual_start: "",
  actual_end: "",
  sort_by: "updated_at",
  sort_order: "desc",
};
export type ChangeFilters = typeof DEFAULT_FILTERS;

export const QUICK_VIEWS: [string, string][] = [
  ["all", "全部记录"],
  ["mine", "我的待处理"],
  ["today", "今日排期"],
  ["week", "本周排期"],
  ["paused", "暂停"],
  ["rollback", "回滚"],
  ["review", "待核实"],
];
export const SORTS: [string, string][] = [
  ["updated_at:desc", "最近更新"],
  ["created_at:desc", "最近创建"],
  ["plan_start_time:asc", "计划时间从早到晚"],
  ["plan_start_time:desc", "计划时间从晚到早"],
  ["actual_end_time:desc", "最近完成"],
];
export const FILTER_NAMES: Record<string, string> = {
  keyword: "搜索",
  progress: "进度",
  script_upgrade: "脚本升级",
  scope: "范围",
  executor: "执行人",
  environment: "环境",
  risk_level: "风险",
  active_only: "未结束",
  needs_review: "待核实",
  issue_only: "有背景",
  created_start: "创建起",
  created_end: "创建止",
  plan_start: "计划起",
  plan_end: "计划止",
  actual_start: "完成起",
  actual_end: "完成止",
};

export type DatePreset = "today" | "yesterday" | "week" | "last_week" | "month" | "last_month" | "recent";
export const DATE_PRESETS: [DatePreset, string][] = [
  ["today", "今天"],
  ["yesterday", "昨天"],
  ["week", "本周"],
  ["last_week", "前一周"],
  ["month", "本月"],
  ["last_month", "前一月"],
  ["recent", "最近7天"],
];
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export function datePresetRange(preset: DatePreset, now = new Date()): [string, string] {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  if (preset === "yesterday") {
    start.setDate(start.getDate() - 1);
    end.setTime(start.getTime());
  }
  if (preset === "week") {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    end.setTime(start.getTime());
    end.setDate(end.getDate() + 6);
  }
  if (preset === "last_week") {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - 7);
    end.setTime(start.getTime());
    end.setDate(end.getDate() + 6);
  }
  if (preset === "month") {
    start.setDate(1);
    end.setMonth(end.getMonth() + 1, 0);
  }
  if (preset === "last_month") {
    start.setFullYear(start.getFullYear(), start.getMonth() - 1, 1);
    end.setFullYear(end.getFullYear(), end.getMonth(), 0);
  }
  if (preset === "recent") start.setDate(start.getDate() - 6);
  return [localDate(start), localDate(end)];
}

export function quickFilters(view: string): ChangeFilters {
  const f = { ...DEFAULT_FILTERS };
  if (view === "mine") return { ...f, scope: "mine", active_only: true };
  if (view === "today" || view === "week") {
    const [start, end] = datePresetRange(view === "today" ? "today" : "week");
    return { ...f, plan_start: start, plan_end: end, sort_by: "plan_start_time", sort_order: "asc" };
  }
  if (view === "review") return { ...f, needs_review: true };
  if (view === "paused") return { ...f, progress: "暂停" };
  if (view === "rollback") return { ...f, progress: "回滚" };
  return f;
}

/** 上次的筛选按人记在浏览器里，下次打开还是那样 */
export function readSavedFilters(key: string): { filters: ChangeFilters; pageSize: number } {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "null");
    if (raw && typeof raw === "object") {
      const filters = { ...DEFAULT_FILTERS };
      for (const k of Object.keys(filters) as (keyof ChangeFilters)[])
        if (typeof raw.filters?.[k] === typeof filters[k]) (filters as Record<string, unknown>)[k] = raw.filters[k];
      return { filters, pageSize: [20, 50, 100].includes(raw.pageSize) ? raw.pageSize : 20 };
    }
  } catch {
    /* 坏了就用默认 */
  }
  return { filters: { ...DEFAULT_FILTERS }, pageSize: 20 };
}

export function changeQuery(filters: ChangeFilters, page: number, pageSize: number) {
  const q: Record<string, string | number> = { product_type: "有数BI", page, page_size: pageSize };
  for (const [k, v] of Object.entries(filters)) if (v !== "" && v !== false) q[k] = v === true ? "1" : String(v);
  return q;
}

/* ---------- 时间 ---------- */

export function displayTime(value?: string | null) {
  if (!value) return "未登记";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? "未登记"
    : new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(d);
}
export const datetimeInput = (value?: string | null) => (value ? displayTime(value).replace(" ", "T") : "");
export function datetimeISO(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return "";
  const d = new Date(value + ":00+08:00");
  if (!Number.isFinite(d.getTime()) || datetimeInput(d.toISOString()) !== value) return "";
  return d.toISOString();
}

/* ---------- 新建、编辑 ---------- */

export interface ChangeForm {
  revision: number;
  title: string;
  customer_id: number;
  customer_name: string;
  environment: string;
  business_line: string;
  customer_env_id: number;
  environment_instance_id: number;
  environment_name: string;
  system_name: string;
  current_version: string;
  target_version: string;
  plan_start_time: string;
  plan_end_time: string;
  time_note: string;
  progress: string;
  script_upgrade: string;
  attention_items: string;
  change_background: string;
  remark: string;
  detail: string;
  executors: string;
  risk_level: string;
  risk_control: string;
  risk_assessment: string;
  risk_points: string;
  execute_steps: string;
  rollback_condition: string;
  rollback_plan: string;
  verify_method: string;
  impact_scope: string;
}
export const EMPTY_FORM: ChangeForm = {
  revision: 0,
  title: "",
  customer_id: 0,
  customer_name: "",
  environment: "",
  business_line: "",
  customer_env_id: 0,
  environment_instance_id: 0,
  environment_name: "",
  system_name: "有数BI",
  current_version: "",
  target_version: "",
  plan_start_time: "",
  plan_end_time: "",
  time_note: "",
  progress: "准备中",
  script_upgrade: "否",
  attention_items: "",
  change_background: "",
  remark: "",
  detail: "",
  executors: "",
  risk_level: "low",
  risk_control: "",
  risk_assessment: "",
  risk_points: "",
  execute_steps: "",
  rollback_condition: "",
  rollback_plan: "",
  verify_method: "",
  impact_scope: "",
};

export const isScriptUpgrade = (v?: string | null) => v === "是" || v === "版本升级";

export function toChangeForm(r: Change, copy = false): ChangeForm {
  const f = { ...EMPTY_FORM };
  for (const k of Object.keys(f) as (keyof ChangeForm)[]) {
    const v = (r as unknown as Record<string, unknown>)[k];
    if (typeof v === "string" || typeof v === "number") (f as Record<string, unknown>)[k] = v;
  }
  f.change_background = r.change_background || r.issue || "";
  f.remark = r.remark || r.background || "";
  f.executors = (r.executors || []).join("、");
  f.script_upgrade = isScriptUpgrade(r.script_upgrade) ? "是" : "否";
  f.progress = PROGRESS_OPTIONS.includes(r.progress || "") ? r.progress : r.progress === "有问题" ? "暂停" : "准备中";
  f.plan_start_time = datetimeInput(r.plan_start_time);
  f.plan_end_time = datetimeInput(r.plan_end_time);
  if (copy) {
    f.revision = 0;
    f.title = (r.title || r.customer_name || "变更") + "（副本）";
    f.progress = "准备中";
    f.plan_start_time = "";
    f.plan_end_time = "";
  }
  return f;
}

export const splitExecutors = (v: string) => [
  ...new Set(
    v
      .split(/[、,，;；]/)
      .map((n) => n.trim())
      .filter(Boolean),
  ),
];

export function biChangeEnvironment(value: string) {
  const raw = value.trim().toUpperCase();
  if (["PROD", "生产", "生产环境"].includes(raw)) return "生产环境";
  if (["TEST", "测试", "测试环境"].includes(raw)) return "测试环境";
  if (["DR", "灾备", "灾备环境"].includes(raw)) return "灾备环境";
  return "";
}

export function validateChangeForm(f: ChangeForm) {
  if (!f.customer_name.trim()) return "请填写客户名称";
  if (!biChangeEnvironment(f.environment)) return "请选择生产、测试或灾备环境";
  if (!f.current_version.trim() || !f.target_version.trim()) return "请填写当前版本和目标版本";
  const start = datetimeISO(f.plan_start_time),
    end = datetimeISO(f.plan_end_time);
  if (!start || !end) return "请选择有效的计划开始和结束时间";
  if (end <= start) return "计划结束时间必须晚于开始时间";
  if (!f.detail.trim() || !f.execute_steps.trim() || !f.rollback_condition.trim() || !f.rollback_plan.trim() || !f.verify_method.trim())
    return "请填写变更内容、执行步骤、回滚条件、回滚方案和验证方法";
  if (f.risk_level === "high" && !f.risk_control.trim()) return "高风险变更必须填写风险控制措施";
  return "";
}

export function buildChangeBody(f: ChangeForm, customers: { id: number; name: string }[]) {
  return {
    ...f,
    title: f.title.trim() || f.customer_name.trim() + " 有数BI变更",
    customer_id: customers.find((c) => c.name === f.customer_name.trim())?.id || 0,
    customer_name: f.customer_name.trim(),
    product_type: "有数BI",
    environment: biChangeEnvironment(f.environment),
    change_type: "release",
    issue: f.change_background.trim(),
    background: f.remark.trim(),
    executors: splitExecutors(f.executors),
    plan_start_time: datetimeISO(f.plan_start_time),
    plan_end_time: datetimeISO(f.plan_end_time),
    impact_dimensions: f.impact_scope ? [f.impact_scope] : [],
  };
}

/** 新建时没保存的内容留在浏览器里，关掉再开还在 */
export function restoreDraft(raw: string | null): ChangeForm | null {
  try {
    const v = JSON.parse(raw || "null");
    if (!v || v.version !== 1 || !v.form || typeof v.form !== "object") return null;
    for (const [k, init] of Object.entries(EMPTY_FORM))
      if (typeof v.form[k] !== typeof init && v.form[k] !== undefined) return null;
    return { ...EMPTY_FORM, ...v.form, revision: 0 };
  } catch {
    return null;
  }
}

export interface Conflict {
  record: Change;
  sameEnvironment: boolean;
  sharedOwners: string[];
}
/** 计划窗口和别的未结束变更重叠：同一套环境，或者执行人有重叠 */
export function schedulingConflicts(f: ChangeForm, records: Change[], excludeId?: number): Conflict[] {
  const start = Date.parse(datetimeISO(f.plan_start_time)),
    end = Date.parse(datetimeISO(f.plan_end_time));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const owners = splitExecutors(f.executors);
  return records.flatMap((r) => {
    if (r.id === excludeId || ["completed", "rolled_back", "canceled"].includes(r.status) || ["已完成", "回滚"].includes(r.progress || "")) return [];
    if (Date.parse(r.plan_start_time) >= end || Date.parse(r.plan_end_time) <= start) return [];
    const sameInstance =
      f.environment_instance_id && r.environment_instance_id
        ? f.environment_instance_id === r.environment_instance_id
        : (f.business_line || "") === (r.business_line || "");
    const sameEnvironment =
      sameInstance &&
      !!f.environment.trim() &&
      r.customer_name === f.customer_name.trim() &&
      r.environment === f.environment.trim() &&
      (r.system_name || "有数BI") === f.system_name;
    const sharedOwners = (r.executors || []).filter((n) => owners.includes(n));
    return sameEnvironment || sharedOwners.length ? [{ record: r, sameEnvironment, sharedOwners }] : [];
  });
}

export const FIELD_LABELS: Record<string, string> = {
  title: "标题",
  product_type: "产品",
  change_type: "变更类型",
  customer_name: "客户",
  customer_id: "客户关联",
  environment: "环境",
  system_name: "系统",
  current_version: "当前版本",
  target_version: "目标版本",
  progress: "进度",
  status: "流程状态",
  plan_start_time: "计划开始",
  plan_end_time: "计划结束",
  executors: "执行人",
  executor_user_ids: "执行人账号关联",
  risk_level: "风险等级",
  risk_control: "风险控制",
  risk_assessment: "风险评估",
  risk_points: "风险点",
  verify_result: "验证结论",
  verifier: "验证人",
  attention_items: "注意事项",
  script_upgrade: "脚本升级",
  issue: "变更背景",
  background: "备注",
  detail: "变更内容",
  execute_steps: "执行步骤",
  rollback_condition: "回滚条件",
  rollback_plan: "回滚方案",
  verify_method: "验证方法",
  impact_scope: "影响范围",
  time_note: "时间说明",
  confirmed_version: "核实版本",
  version_confirmation_note: "核实依据",
};

/** 旧系统的权限：只读账号不能新建；超级管理员、运维管理员能编辑 */
export const canCreateChange = (u: PortalUser | null) => !!u && !rolesOf(u).includes("readonly");
export const canEditChange = (u: PortalUser | null) => canCreateChange(u) && rolesOf(u).some((r) => r === "super_admin" || r === "ops_admin");

/* ---------- 接口 ---------- */

export const listChanges = (filters: ChangeFilters, page: number, pageSize: number) =>
  portalGet<{ items: Change[] | null; total: number }>("ops/changes", changeQuery(filters, page, pageSize));
export const fetchChange = (id: number) => portalGet<Change>(`ops/changes/${id}`);
export const saveChange = (id: number | null, body: unknown) =>
  id ? portalSend<Change>("PUT", `ops/changes/${id}`, body) : portalSend<Change>("POST", "ops/changes", body);
export const saveProgress = (id: number, body: unknown) => portalSend<Change>("POST", `ops/changes/${id}/progress`, body);
export const confirmVersion = (id: number, body: unknown) => portalSend<Change>("POST", `ops/changes/${id}/version-confirmation`, body);

/* ---------- 排期与版本看板 ---------- */

export interface Inventory {
  customer: string;
  environment: string;
  rawName: string;
  key: string;
  product: string;
  system: string;
  version: string;
  basis: string;
  evidence: Change;
  date: string;
  history: Change[];
  upcoming: Change[];
  needsReview: boolean;
}
export interface Schedule {
  metadata: { source: string; syncedAt: string; timezone: string; total: number };
  records: Change[];
  inventory?: Inventory[];
}
export async function fetchSchedule() {
  const d = await portalGet<Schedule>("ops/change-schedule");
  if (!d?.metadata || !Array.isArray(d.records) || d.records.length !== d.metadata.total) throw new Error("排期数据不完整，请重新读取");
  return d;
}

// 环境只认客户名末尾由连字符分隔且含环境关键词的部分；未标注环境不并入生产，也不与已命名环境合并。
const ENVIRONMENT_PATTERN = /^(.*)[-－—]([^－—-]*(?:测试|生产|灾备|仿真|演练|UAT|开发|预发)(?:环境)?)$/i;
export function identity(r: Change) {
  const rawName = r.customer_name?.trim() || `未登记客户 · ${r.change_id}`;
  const m = rawName.match(ENVIRONMENT_PATTERN);
  const customer = m ? m[1] : rawName;
  const rawEnv = (r.environment?.trim() || (m ? m[2] : "未标注")).replace(/环境$/, "").replace(/uat/i, "UAT");
  const environment = ({ PROD: "生产", TEST: "测试", DR: "灾备" } as Record<string, string>)[rawEnv.toUpperCase()] || rawEnv;
  return { customer, environment, rawName };
}
export function versionText(value?: string | null) {
  const v = value?.trim() || "";
  return !v || /当前版本|默认版本|确认|未知|^0$/.test(v) || !/\d/.test(v) ? "待核实" : v;
}
export function progressOf(r: Change) {
  return (
    r.progress ||
    (
      {
        completed: "已完成",
        rolled_back: "回滚",
        draft: "未填写",
        waiting_verify: "待验证",
        in_progress: "执行中",
        paused: "暂停",
        scheduled: "准备中",
        canceled: "已取消",
      } as Record<string, string>
    )[r.status] ||
    "未填写"
  );
}
export function toneOf(r: Change) {
  const p = progressOf(r);
  return p === "已完成" ? "done" : ["回滚", "有问题"].includes(p) ? "danger" : p === "暂停" ? "paused" : "planned";
}
export function flowText(v: string) {
  return (
    (
      {
        completed: "流程已完成",
        draft: "草稿",
        waiting_verify: "待验证",
        rolled_back: "已回滚",
        in_progress: "执行中",
        scheduled: "已排期",
        paused: "已暂停",
        canceled: "已取消",
      } as Record<string, string>
    )[v] || v
  );
}
/** 统一成北京时间「YYYY-MM-DD HH:mm:ss」再比较 */
export function scheduleTime(value: string) {
  const text = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}+08:00`;
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) return value.replace("T", " ").slice(0, 19);
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
}
/** 跨日变更在计划窗口覆盖的每一天都显示 */
export const recordsOnDay = (rows: Change[], day: string) =>
  rows
    .filter((r) => scheduleTime(r.plan_start_time).slice(0, 10) <= day && scheduleTime(r.plan_end_time).slice(0, 10) >= day)
    .sort((a, b) => scheduleTime(a.plan_start_time).localeCompare(scheduleTime(b.plan_start_time)) || a.id - b.id);
/** 周一开头的月历，补齐前后跨月的日子 */
export function monthDays(month: string) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7;
  const total = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((offset + total) / 7) * 7 }, (_, i) => new Date(Date.UTC(y, m - 1, i - offset + 1)).toISOString().slice(0, 10));
}
export function monthRows(rows: Change[], month: string) {
  const [y, m] = month.split("-").map(Number);
  const end = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  return rows.filter((r) => scheduleTime(r.plan_start_time).slice(0, 10) <= end && scheduleTime(r.plan_end_time).slice(0, 10) >= `${month}-01`);
}

export interface ScheduleFilters {
  search: string;
  product: string;
  environment: string;
  executor: string;
  progress: string;
  version: string;
  basis: string;
}
export const EMPTY_SCHEDULE_FILTERS: ScheduleFilters = { search: "", product: "", environment: "", executor: "", progress: "", version: "", basis: "" };
export const NEEDS_REVIEW = "需核实";
function matchesBase(f: ScheduleFilters, r: Change) {
  const kw = f.search.trim().toLowerCase();
  if (kw && !`${identity(r).rawName} ${r.title} ${r.change_id} ${r.system_name || ""}`.toLowerCase().includes(kw)) return false;
  if (f.product && (r.product_type || "未填写") !== f.product) return false;
  if (f.environment && identity(r).environment !== f.environment) return false;
  return !f.executor || (r.executors || []).includes(f.executor);
}
/** 客户、产品、环境、执行人同时作用于日历和台账；排期进度只管日历，当前版本和核实状态只管台账 */
export const filterCalendar = (f: ScheduleFilters, rows: Change[]) => rows.filter((r) => matchesBase(f, r) && (!f.progress || progressOf(r) === f.progress));
export const filterInventory = (f: ScheduleFilters, items: Inventory[]) =>
  items.filter(
    (i) =>
      matchesBase(f, i.evidence) &&
      (!f.version || i.version === f.version) &&
      (!f.basis || (f.basis === NEEDS_REVIEW ? i.needsReview : i.basis === f.basis)),
  );
export const uniqueSorted = (items: string[]) => [...new Set(items.filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
