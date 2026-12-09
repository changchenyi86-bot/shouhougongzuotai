// ED运维任务（含「我的待办」）：数据和规则仍在旧系统，经工作台后台以本人身份转发（backend/app/api/portal.py）。
// 字段、口径、校验照旧系统 frontend/app/ops/work-tasks 搬过来，同事用起来和旧系统一样。
import { portalGet, portalSend, rolesOf, type PortalUser } from "../api";
import { listCustomers, normProduct, owners } from "../customers/api";
import type { Governance } from "./governance/api";

/* ---------- 数据 ---------- */

export interface WorkTask {
  id: number;
  title: string;
  description: string;
  task_type: string;
  priority: string;
  status: string;
  assignee: string;
  customer_name: string;
  product_type: string;
  environment: string;
  type_fields?: Record<string, string> | null;
  due_at?: string | null;
  original_due_at?: string | null;
  due_history?: Array<{ from: string | null; to: string | null; changed_at: string; operator: string; reason: string }>;
  management?: {
    customer_complaint?: boolean;
    complaint_note?: string;
    coordination?: { impact: string; dependency: string; next_step: string } | null;
    improvement_sources?: ImprovementSource[];
    improvement_measure?: string;
    improvement_result?: string;
  };
  actual_hours: number;
  block_reason: string;
  blocked_at?: string | null;
  outcome_note: string;
  outcome_url: string;
  governance_id?: number;
  governance_title?: string;
  source?: string;
  created_by: string;
  created_by_id: number;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
}
export interface WorkTaskLog {
  id: number;
  task_id: number;
  action: string;
  operator: string;
  note: string;
  created_at: string;
}
export interface WorkTaskType {
  code: string;
  name: string;
  sort: number;
  enabled: boolean;
}
export interface WorkTaskStats {
  pending: number;
  in_progress: number;
  blocked: number;
  overdue: number;
}
export type ImprovementSource = { task_id?: number; retrospective_id?: number; incident_id?: number; issue?: string; confirmation?: string };

export interface EDVersion {
  customer_ids?: number[];
  id: number;
  version: string;
  notes: string;
  enabled: boolean;
  created_at: string;
}
export interface EDEnvironment {
  instance_id: number;
  customer_env_id: number;
  customer_id: number;
  customer_name: string;
  business_line?: string;
  environment: string;
  name: string;
  owner: string;
  current_version_id: number;
  current_version: string;
  revision: number;
  confirmed: boolean;
  archived: boolean;
}
export interface EDVersionChange {
  instance_id: number;
  expected_revision: number;
  kind: string;
  result: string;
  to_version_id: number;
  effective_at: string;
  note: string;
}
export interface CompletionPayload {
  actual_hours: number;
  outcome_note: string;
  outcome_url: string;
  governance_id?: number;
  upgrade?: EDVersionChange;
  customer_complaint?: boolean;
  complaint_note?: string;
}
export type { Governance, GovernanceTarget } from "./governance/api";
export interface DailyReportResult {
  created: number;
  failed: number;
  items: { row: number; ok: boolean; error?: string; id?: number }[];
}

/* ---------- 口径 ---------- */

export const STATUS_LABELS: Record<string, string> = { published: "待认领", in_progress: "进行中", blocked: "阻塞", completed: "已完成" };
export const ACTION_LABELS: Record<string, string> = {
  start: "开始处理",
  create: "创建",
  claim: "认领",
  transfer: "转派",
  complete: "完成",
  block: "阻塞",
  unblock: "解除阻塞",
  update: "更新",
  report: "日常填报",
  delete: "删除",
  coordination: "协调信息",
  improvement: "改进关联",
};
/** 任务来源：流转产生的是 ops，日常任务填报补录的是 daily_report；历史行没有值按 ops */
export const SOURCE_DAILY_REPORT = "daily_report";
export const SOURCE_FILTER_OPTIONS: [string, string][] = [
  ["ops", "常规（流转）"],
  [SOURCE_DAILY_REPORT, "填报（补录）"],
];
export const sourceOf = (s?: string) => (s || "").trim() || "ops";
export const sourceLabel = (s?: string) => (sourceOf(s) === SOURCE_DAILY_REPORT ? "填报" : sourceOf(s) === "ops" ? "常规" : sourceOf(s));

export const PRIORITY_OPTIONS = ["P1", "P2", "P3"];
/** 产品只分两档：ED平台（含数开平台、NDH 等旧写法）、有数BI（含知数、ChatBI） */
export const PRODUCT_TYPE_OPTIONS = ["ED平台", "有数BI"];
const PRODUCT_ALIASES: Record<string, string> = {
  数开平台: "ED平台",
  指标平台: "ED平台",
  NDH: "ED平台",
  数据服务: "ED平台",
  实时计算: "ED平台",
  标签画像: "ED平台",
  知数: "有数BI",
  BI: "有数BI",
  CHATBI: "有数BI",
};
export const canonicalProduct = (v: string) => PRODUCT_ALIASES[(v || "").trim()] || (v || "").trim();
/** 任务环境：建任务时必选，和旧系统后台一致 */
export const ENVIRONMENT_OPTIONS = ["生产环境", "测试环境", "仿真环境", "POC环境"];

export interface TypeFieldSpec {
  key: string;
  label: string;
  type: "text" | "textarea" | "datetime-local";
  placeholder?: string;
  required?: boolean;
}
/** 各类型的专属字段（按类型 code）；没列的类型没有专属字段 */
const TYPE_FIELD_SPECS: Record<string, TypeFieldSpec[]> = {
  ops_change: [{ key: "impact_scope", label: "影响范围", type: "text", placeholder: "如：仅读接口" }],
  version_upgrade: [
    { key: "current_version", label: "当前版本", type: "text", placeholder: "如：v2.3.1", required: true },
    { key: "target_version", label: "目标版本", type: "text", placeholder: "如：v2.4.0", required: true },
  ],
  incident_handling: [
    { key: "severity", label: "严重级别", type: "text", placeholder: "如：严重 / 一般" },
    { key: "resolved_at", label: "恢复时间", type: "datetime-local" },
  ],
  vuln_fix: [{ key: "vuln_id", label: "漏洞编号", type: "text", placeholder: "如：CVE-2024-12345 / 内部编号" }],
};
export const typeFieldSpecs = (code: string) => TYPE_FIELD_SPECS[code] || [];
export const typeCode = (name: string, types: WorkTaskType[]) => types.find((t) => t.name === name)?.code || "";
export const isKnownType = (name: string, types: WorkTaskType[]) => types.some((t) => t.name === name);
export function requiredTypeFieldsError(taskType: string, fields: Record<string, string> | null | undefined, code = "") {
  const missing = typeFieldSpecs(code || (taskType.trim() === "版本升级" ? "version_upgrade" : "")).find((s) => s.required && !(fields?.[s.key] || "").trim());
  return missing ? `请填写${missing.label}` : "";
}
/** 版本升级任务要从版本台账里选当前版本、目标版本 */
export const usesEDVersions = (product: string, taskType: string, types: WorkTaskType[]) =>
  product === "ED平台" && (typeCode(taskType, types) === "version_upgrade" || taskType === "版本升级" || taskType === "version_upgrade");

/* ---------- 权限：和旧系统后台一致 ---------- */

export const isWorkTaskAdmin = (u: Pick<PortalUser, "role"> | null) => rolesOf(u).some((r) => ["super_admin", "ops_admin", "task_center_admin"].includes(r));
export const canEditTask = (u: PortalUser, t: Pick<WorkTask, "created_by_id">) => isWorkTaskAdmin(u) || (u.id > 0 && t.created_by_id === u.id);
/** 日常任务填报：运维组全员和管理员（旧系统后台还会再判一次） */
export const canReport = (u: PortalUser) => isWorkTaskAdmin(u) || (u.org_group || "").trim() === "运维组";

/* ---------- 时间：都按北京时间 ---------- */

const BJ = "Asia/Shanghai";
function parts(v?: string | null) {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: BJ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { ...p, weekday: new Intl.DateTimeFormat("zh-CN", { timeZone: BJ, weekday: "short" }).format(d) } as Record<string, string>;
}
export const fmtDate = (v?: string | null) => {
  const p = parts(v);
  return p ? `${p.year}-${p.month}-${p.day}` : "-";
};
export const fmtDateTime = (v?: string | null) => {
  const p = parts(v);
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}` : "-";
};
/** 2026-09-17 周四 */
export const fmtDateWeek = (v?: string | null) => {
  const p = parts(v);
  return p ? `${p.year}-${p.month}-${p.day} ${p.weekday}` : "-";
};
/** 2026-09-17 18:09:00 周四 */
export const fmtDateTimeWeek = (v?: string | null) => {
  const p = parts(v);
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${p.weekday}` : "-";
};
/** 北京时间今天 YYYY-MM-DD */
export const todayBJ = () => fmtDate(new Date().toISOString());

/** 本地日期 YYYY-MM-DD（筛选的快捷日期按浏览器本地日历算，和旧系统一样） */
export const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function isOverdue(t: Pick<WorkTask, "due_at" | "status">) {
  if (!t.due_at || t.status === "completed" || t.status === "blocked") return false;
  return new Date(t.due_at).getTime() < Date.now();
}
/** 列表里的「当前截止」：逾期几小时/几天、今天几点到期、剩余几天 */
export function deadlineText(dueAt?: string | null, status?: string, now = new Date()) {
  if (!dueAt) return "未设置";
  const due = new Date(dueAt);
  if (Number.isNaN(due.getTime())) return "未设置";
  const short = `${due.getMonth() + 1}/${due.getDate()} ${String(due.getHours()).padStart(2, "0")}:${String(due.getMinutes()).padStart(2, "0")}`;
  if (status === "completed" || status === "blocked") return short;
  const delta = due.getTime() - now.getTime();
  if (delta < 0) {
    const hours = Math.ceil(-delta / 3600000);
    return hours < 24 ? `逾期 ${hours} 小时` : `逾期 ${Math.floor(hours / 24)} 天`;
  }
  if (localDate(due) === localDate(now)) return `今天 ${short.split(" ")[1]} 到期`;
  const days = Math.ceil(delta / 86400000);
  return days <= 7 ? `剩余 ${days} 天` : short;
}
export const completionText = (t: Pick<WorkTask, "status" | "completed_at">) => (t.status === "completed" && t.completed_at ? fmtDateWeek(t.completed_at) : "-");

/* ---------- 筛选：和旧系统同一套参数，指标卡和列表口径一致 ---------- */

export interface TaskFilters {
  taskId: string;
  q: string;
  status: string;
  taskType: string;
  priority: string;
  assignee: string;
  customerName: string;
  source: string;
  productType: string;
  environment: string;
  completedStart: string;
  completedEnd: string;
  completedRecorded: boolean;
  customerExact: boolean;
  scope: "" | "mine";
  overdue: boolean;
  createdStart: string;
  createdEnd: string;
  dueStart: string;
  dueEnd: string;
  activeOnly: boolean;
  assigneeExact: boolean;
  sortBy: "created_at" | "due_at";
  sortOrder: "asc" | "desc";
}
export const DEFAULT_FILTERS: TaskFilters = {
  taskId: "",
  q: "",
  status: "",
  taskType: "",
  priority: "",
  assignee: "",
  customerName: "",
  source: "",
  productType: "",
  environment: "",
  completedStart: "",
  completedEnd: "",
  completedRecorded: false,
  customerExact: false,
  // 默认进「我的任务」；待认领靠指标卡一键筛
  scope: "mine",
  overdue: false,
  createdStart: "",
  createdEnd: "",
  dueStart: "",
  dueEnd: "",
  activeOnly: false,
  assigneeExact: false,
  sortBy: "created_at",
  sortOrder: "desc",
};
export function filterParams(f: TaskFilters, paging?: { page: number; pageSize: number }) {
  const p: Record<string, string> = {};
  const set = (k: string, v: string | boolean) => {
    if (v === true) p[k] = "1";
    else if (typeof v === "string" && v.trim()) p[k] = v.trim();
  };
  set("task_id", f.taskId);
  set("q", f.q);
  set("status", f.status);
  set("task_type", f.taskType);
  set("priority", f.priority);
  set("assignee", f.assignee);
  set("customer_name", f.customerName);
  set("source", f.source);
  set("product_type", f.productType);
  set("environment", f.environment);
  set("completed_start", f.completedStart);
  set("completed_end", f.completedEnd);
  set("completed_recorded", f.completedRecorded);
  set("customer_exact", f.customerExact);
  set("overdue", f.overdue);
  set("scope", f.scope);
  set("created_start", f.createdStart);
  set("created_end", f.createdEnd);
  set("due_start", f.dueStart);
  set("due_end", f.dueEnd);
  set("active_only", f.activeOnly);
  set("assignee_exact", f.assigneeExact);
  if (f.sortBy !== "created_at" || f.sortOrder !== "desc") {
    p.sort_by = f.sortBy;
    p.sort_order = f.sortOrder;
  }
  if (paging) {
    p.page = String(paging.page);
    p.page_size = String(paging.pageSize);
  }
  return p;
}

/** 带筛选打开任务列表（团队分析点数字、前往任务列表处理）：#ed-tasks/list?…，参数名照旧系统 /ops/work-tasks?… */
export function listHash(f: TaskFilters) {
  const p = new URLSearchParams(filterParams(f));
  if (!f.scope) p.set("scope", "all");
  return `#ed-tasks/list?${p}`;
}
const TEXT_PARAMS: [string, keyof TaskFilters][] = [
  ["q", "q"],
  ["status", "status"],
  ["task_type", "taskType"],
  ["priority", "priority"],
  ["assignee", "assignee"],
  ["customer_name", "customerName"],
  ["source", "source"],
  ["product_type", "productType"],
  ["environment", "environment"],
  ["completed_start", "completedStart"],
  ["completed_end", "completedEnd"],
  ["created_start", "createdStart"],
  ["created_end", "createdEnd"],
  ["due_start", "dueStart"],
  ["due_end", "dueEnd"],
];
const FLAG_PARAMS: [string, keyof TaskFilters][] = [
  ["completed_recorded", "completedRecorded"],
  ["customer_exact", "customerExact"],
  ["overdue", "overdue"],
  ["active_only", "activeOnly"],
  ["assignee_exact", "assigneeExact"],
];
export function filtersFromParams(p: URLSearchParams): TaskFilters {
  const f: Record<string, unknown> = { ...DEFAULT_FILTERS };
  for (const [k, key] of TEXT_PARAMS) f[key] = p.get(k) ?? "";
  for (const [k, key] of FLAG_PARAMS) f[key] = p.get(k) === "1";
  for (const [a, b] of [
    ["createdStart", "createdEnd"],
    ["dueStart", "dueEnd"],
    ["completedStart", "completedEnd"],
  ]) {
    for (const key of [a, b]) if (f[key] && !/^\d{4}-\d{2}-\d{2}$/.test(String(f[key]))) f[key] = "";
    if (f[a] && f[b] && String(f[a]) > String(f[b])) f[b] = "";
  }
  const out = f as unknown as TaskFilters;
  out.taskId = (p.get("task_id") ?? "").trim();
  if (p.has("scope")) out.scope = p.get("scope") === "mine" ? "mine" : "";
  if (out.taskId) out.scope = "";
  out.sortBy = p.get("sort_by") === "due_at" ? "due_at" : "created_at";
  out.sortOrder = p.get("sort_order") === "asc" ? "asc" : "desc";
  return out;
}

export const QUICK_VIEWS = [
  ["all", "全部任务"],
  ["mine", "我的待办"],
  ["today", "今日到期"],
  ["soon", "近期到期"],
  ["pending", "待认领"],
  ["blocked", "阻塞"],
  ["overdue", "逾期"],
] as const;
export type QuickView = (typeof QUICK_VIEWS)[number][0];
export function quickViewFilters(view: QuickView, now = new Date()): TaskFilters {
  const f: TaskFilters = { ...DEFAULT_FILTERS, scope: "" };
  if (view === "mine") return { ...f, scope: "mine", activeOnly: true };
  if (view === "pending") return { ...f, status: "published" };
  if (view === "blocked") return { ...f, status: "blocked" };
  if (view === "overdue") return { ...f, overdue: true, sortBy: "due_at", sortOrder: "asc" };
  if (view === "today" || view === "soon") {
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (view === "soon") end.setDate(end.getDate() + 6);
    return { ...f, activeOnly: true, dueStart: localDate(now), dueEnd: localDate(end), sortBy: "due_at", sortOrder: "asc" };
  }
  return f;
}
export const sameFilters = (a: TaskFilters, b: TaskFilters) => (Object.keys(a) as (keyof TaskFilters)[]).every((k) => a[k] === b[k]);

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

/** 记住上次的筛选和每页条数（按旧系统账号分开存） */
export function readSavedView(key: string): { filters: TaskFilters; pageSize: number } {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "null");
    const filters = { ...DEFAULT_FILTERS };
    if (v?.filters && typeof v.filters === "object")
      for (const k of Object.keys(DEFAULT_FILTERS) as (keyof TaskFilters)[]) if (typeof v.filters[k] === typeof DEFAULT_FILTERS[k]) (filters as Record<string, unknown>)[k] = v.filters[k];
    filters.scope = filters.scope === "mine" ? "mine" : "";
    filters.sortBy = filters.sortBy === "due_at" ? "due_at" : "created_at";
    filters.sortOrder = filters.sortOrder === "asc" ? "asc" : "desc";
    filters.taskId = "";
    return { filters, pageSize: [20, 50, 100].includes(v?.pageSize) ? v.pageSize : 20 };
  } catch {
    return { filters: DEFAULT_FILTERS, pageSize: 20 };
  }
}

export const OPTIONAL_COLUMNS = [
  ["task_type", "类型"],
  ["source", "来源"],
  ["environment", "环境"],
  ["priority", "优先级"],
  ["created_by", "创建人"],
  ["created_at", "创建时间"],
  ["completed_at", "完成时间"],
  ["actual_hours", "工时"],
] as const;
export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number][0];
export const DEFAULT_COLUMNS: OptionalColumn[] = ["completed_at", "actual_hours"];

/* ---------- 接口 ---------- */

export const listTasks = (f: TaskFilters, page: number, pageSize: number) =>
  portalGet<{ items: WorkTask[] | null; total: number }>("ops/work-tasks", filterParams(f, { page, pageSize }));
export const fetchTask = (id: number) => portalGet<WorkTask>(`ops/work-tasks/${id}`);
export const fetchLogs = (id: number) => portalGet<{ items: WorkTaskLog[] | null }>(`ops/work-tasks/${id}/logs`).then((d) => d?.items ?? []);
export const fetchStats = (f: TaskFilters) => portalGet<Partial<WorkTaskStats>>("ops/work-task-stats", filterParams(f));
/** 任务类型：默认只有启用的；类型管理页连停用的一起要 */
export const fetchTypes = (includeDisabled = false) =>
  portalGet<{ items: WorkTaskType[] | null }>("ops/work-task-types", includeDisabled ? { include_disabled: 1 } : {}).then((d) => d?.items ?? []);
export const createType = (t: WorkTaskType) => portalSend<WorkTaskType>("POST", "ops/work-task-types", t);
export const updateType = (code: string, t: WorkTaskType) => portalSend<WorkTaskType>("PUT", `ops/work-task-types/${encodeURIComponent(code)}`, t);
export const deleteType = (code: string) => portalSend<unknown>("DELETE", `ops/work-task-types/${encodeURIComponent(code)}`);
export const createPlanBatch = (body: unknown) => portalSend<{ created: number }>("POST", "ops/work-tasks/batch", body);
export const reportDaily = (body: unknown) => portalSend<DailyReportResult>("POST", "ops/work-tasks/report", body);
export const updateTask = (id: number, body: unknown) => portalSend<WorkTask>("PUT", `ops/work-tasks/${id}`, body);
export const deleteTask = (id: number) => portalSend<unknown>("DELETE", `ops/work-tasks/${id}`);
export const claimTask = (id: number) => portalSend<unknown>("POST", `ops/work-tasks/${id}/claim`);
export const completeTask = (id: number, body: CompletionPayload) => portalSend<unknown>("POST", `ops/work-tasks/${id}/complete`, body);
export const blockTask = (id: number, reason: string) => portalSend<unknown>("POST", `ops/work-tasks/${id}/block`, { reason });
export const unblockTask = (id: number) => portalSend<unknown>("POST", `ops/work-tasks/${id}/unblock`);
export const transferTask = (id: number, assignee: string) => portalSend<unknown>("POST", `ops/work-tasks/${id}/transfer`, { assignee });

let versionsCache: Promise<EDVersion[]> | null = null;
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** 登记过的 ED 版本：大版本新的在前 */
export function fetchVersions(fresh = false) {
  if (!versionsCache || fresh) {
    const series = (v: string) =>
      v
        .match(/(?:^|[-\s])V?(\d+)(?:\.(\d+))?/i)
        ?.slice(1)
        .map((x) => Number(x || 0)) ?? [0, 0];
    versionsCache = portalGet<{ items: EDVersion[] | null }>("ops/ed-versions").then((d) =>
      [...(d?.items ?? [])].sort((a, b) => {
        const av = series(a.version),
          bv = series(b.version);
        return bv[0] - av[0] || bv[1] - av[1] || (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || collator.compare(b.version, a.version) || b.id - a.id;
      }),
    );
    versionsCache.catch(() => (versionsCache = null));
  }
  return versionsCache;
}
/** 客户某类环境下的具体环境（版本台账里的环境实例） */
export const fetchEnvironments = (params: Record<string, string>) =>
  portalGet<{ items: EDEnvironment[] | null; total: number; customer_id?: number }>("ops/ed-versions/environments", params);
export const listGovernance = (q: string) => portalGet<{ items: Governance[] | null }>("ops/governance", { q, page_size: 100 }).then((d) => d?.items ?? []);
export const fetchGovernance = (id: number) => portalGet<Governance>(`ops/governance/${id}`);
export const fetchCustomerRemark = (customerId: number, product: string) =>
  portalGet<{ customer_id: number; product_type: string; remark: string }>("customer-envs/remark", { customer_id: customerId, product_type: product });

/** 客户环境里各产品档的运维负责人（建任务时自动带出），口径同旧系统：售后任务里的运维优先，没有再用环境资料里登记的；读不到就当没有，不挡建任务 */
export async function customerOwners(customerName: string, productType: string): Promise<string> {
  const name = customerName.trim();
  if (!name) return "";
  try {
    const d = await listCustomers({ customer_name: name }, 1, 50);
    const seen: string[] = [];
    for (const row of d?.items ?? [])
      if (row.customer_name.trim().toLowerCase() === name.toLowerCase())
        for (const p of row.details ?? []) {
          if (canonicalProduct(normProduct(p.product_type)) !== productType) continue;
          const s = row.service_products?.find((x) => normProduct(x.product_type) === normProduct(p.product_type));
          for (const n of owners(p, s).ops) if (!seen.includes(n)) seen.push(n);
        }
    return seen.join("、");
  } catch {
    return "";
  }
}
