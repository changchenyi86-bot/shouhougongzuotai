// 运维团队分析：数据和口径仍在旧系统（ops/work-task-stats/*），经工作台后台以本人身份转发。
// 类型、日期范围、下钻到任务列表的筛选、人员配色、饱和核对规则、待办日历都照旧系统 frontend/app/ops/work-tasks 搬过来
import { portalGet, portalSend } from "../../api";
import { DATE_PRESETS, DEFAULT_FILTERS, datePresetRange, fmtDate, type DatePreset, type TaskFilters, type WorkTask } from "../api";

/* ---------- 数据 ---------- */

export type AnalyticsFilters = { start: string; end: string };
export type WorkTaskCapacity = { start: string; end: string; as_of: string; standard_daily_hours: number; work_days: number; calendar_complete: boolean; note: string };
export type MemberOverdueStats = { as_of: string; due_count: number; overdue_open_count: number; completed_count: number; observing_open_count: number; rate: number | null };
export type MemberOverdueView = "overdue" | "due" | "observing";
export type OverdueTask = WorkTask & { observation_ends_at: string; overdue_days: number | null };
export type MemberOverduePage = { member: string; metric: MemberOverdueView; start: string; end: string; stats: MemberOverdueStats; items: OverdueTask[]; total: number; page: number; page_size: number };
export type AnalyticsLoad = {
  name: string;
  open_count: number;
  completed_count: number;
  actual_hours: number;
  blocked_count: number;
  overdue_count: number;
  personal_overdue?: MemberOverdueStats;
  available_hours?: number | null;
  leave_hours?: number;
  utilization?: number | null;
  capacity_status?: string;
};
export type AnalyticsStructure = { name: string; completed_count: number; actual_hours: number };
export type TrendMember = { name: string; actual_hours: number; completed_count: number };
export type TrendPoint = {
  date: string;
  created_count: number;
  completed_count: number;
  actual_hours: number;
  members?: TrendMember[];
  future?: boolean;
  partial?: boolean;
  period_start?: string;
  period_end?: string;
  clipped?: boolean;
};
export type Grain = "day" | "week" | "month";
export type EffortTrend = { grain: Grain; start: string; end: string; as_of?: string; points: TrendPoint[] };
export type CustomerOwnership = {
  as_of: string;
  available: boolean;
  note: string;
  total_customers: number;
  assigned_members: number;
  members: Array<{ name: string; customer_count: number; customers: Array<{ customer_id: number; customer_name: string }> }>;
};
export type FrequentIssue = { name: string; keywords: string[]; excludes?: string[]; count: number; actual_hours: number; customer_count: number; samples: WorkTask[] };
export type Summary = {
  due_soon_count?: number;
  created_count: number;
  completed_count: number;
  actual_hours: number;
  open_count: number;
  pending_count: number;
  in_progress_count: number;
  blocked_count: number;
  overdue_count: number;
  on_time_count: number;
  on_time_total: number;
  zero_hours_count: number;
  missing_completion_count: number;
};
export type Analytics = {
  customer_ownership?: CustomerOwnership;
  capacity?: WorkTaskCapacity;
  flow?: {
    as_of: string;
    created_count: number;
    completed_count: number;
    opening_open: number;
    closing_open: number;
    change: number;
    unknown_completion_count: number;
    trend: Array<{ date: string; created_count: number; completed_count: number; open_count: number; future: boolean; partial: boolean }>;
  };
  coordination_tasks?: WorkTask[];
  improvements?: WorkTask[];
  start: string;
  end: string;
  trend_bucket: "day" | "month";
  summary: Summary;
  trend: TrendPoint[];
  effort_trend?: EffortTrend;
  members: AnalyticsLoad[];
  customers: AnalyticsLoad[];
  types: AnalyticsStructure[];
  products: AnalyticsStructure[];
  environments: AnalyticsStructure[];
  frequent_issues: FrequentIssue[];
  blocked_tasks: Array<WorkTask & { blocked_hours: number }>;
  overdue_tasks: Array<WorkTask & { overdue_hours: number }>;
  due_soon_tasks?: WorkTask[];
  high_hours_tasks?: WorkTask[];
  open_tasks?: WorkTask[];
  delivery?: { as_of: string };
};

/* ---------- 接口 ---------- */

const ED = "ED平台";
export const fetchAnalytics = (f: AnalyticsFilters) => portalGet<Analytics>("ops/work-task-stats/analytics", { start: f.start, end: f.end, product_type: ED });
export const fetchEffortTrend = (start: string, end: string, grain: Grain) => portalGet<EffortTrend>("ops/work-task-stats/effort-trend", { start, end, grain });
export const fetchMemberLoad = (start: string, end: string) =>
  portalGet<{ members: AnalyticsLoad[]; capacity: WorkTaskCapacity }>("ops/work-task-stats/member-load", { start, end });
export const fetchMemberOverdue = (member: string, start: string, end: string, metric: MemberOverdueView, page: number) =>
  portalGet<MemberOverduePage>("ops/work-task-stats/member-overdue-tasks", { member, start, end, metric, page, page_size: 20 });
export const saveCoordination = (id: number, coordination: { impact: string; dependency: string; next_step: string } | null) =>
  portalSend<unknown>("PUT", `ops/work-tasks/${id}/coordination`, { coordination });
export const saveImprovement = (id: number, body: { sources: unknown[]; measure: string; result: string }) => portalSend<unknown>("PUT", `ops/work-tasks/${id}/improvement`, body);
export const createTask = (body: unknown) => portalSend<WorkTask>("POST", "ops/work-tasks", body);

/* ---------- 日期范围：上海时区，默认本月，按人记住 ---------- */

/** 按上海时区的“今天”套日期预设，不受电脑时区影响 */
export function analyticsDateRange(preset: DatePreset, now = new Date()): [string, string] {
  const [y, m, d] = fmtDate(now.toISOString()).split("-").map(Number);
  return datePresetRange(preset, new Date(y, m - 1, d, 12));
}
export const defaultAnalyticsFilters = (now = new Date()): AnalyticsFilters => {
  const [start, end] = analyticsDateRange("month", now);
  return { start, end };
};
export function analyticsFilterError(f: AnalyticsFilters) {
  for (const v of [f.start, f.end])
    if (v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(v).getTime()) || new Date(v).toISOString().slice(0, 10) !== v)) return "日期无效，请选择有效日期";
  return f.start && f.end && f.start > f.end ? "开始日期不能晚于结束日期" : "";
}
export function restoreAnalyticsFilters(v: unknown, now = new Date()): AnalyticsFilters {
  const fallback = defaultAnalyticsFilters(now);
  if (!v || typeof v !== "object" || Array.isArray(v)) return fallback;
  const s = v as Record<string, unknown>;
  if (typeof s.start !== "string" || typeof s.end !== "string") return fallback;
  const next = { start: s.start, end: s.end };
  return analyticsFilterError(next) ? fallback : next;
}
export { DATE_PRESETS };
export const rangeText = (start: string, end: string) => (start && end ? `${start} 至 ${end}` : start ? `${start} 起` : end ? `截至 ${end}` : "全部时间");

/* ---------- 点数字去任务列表：和旧系统一样带上对应筛选 ---------- */

export type Drilldown = {
  metric: "created" | "completed" | "open" | "pending" | "in_progress" | "blocked" | "overdue" | "due_soon";
  group?: "member" | "customer" | "type" | "product" | "environment";
  name?: string;
  range?: { start: string; end: string };
};
export const isPlaceholder = (t: Drilldown) => (t.group === "member" && t.name === "未指派") || (t.group === "customer" && t.name === "未关联客户");
export function drilldownFilters(f: AnalyticsFilters, t: Drilldown): TaskFilters | null {
  if (isPlaceholder(t)) return null;
  const next: TaskFilters = { ...DEFAULT_FILTERS, scope: "", productType: ED };
  if (t.metric === "completed") Object.assign(next, { status: "completed", completedStart: t.range?.start ?? f.start, completedEnd: t.range?.end ?? f.end, completedRecorded: true });
  else if (t.metric === "created") Object.assign(next, { createdStart: f.start, createdEnd: f.end });
  else
    Object.assign(next, {
      activeOnly: true,
      status: t.metric === "blocked" ? "blocked" : t.metric === "pending" ? "published" : t.metric === "in_progress" ? "in_progress" : "",
      overdue: t.metric === "overdue",
    });
  if (t.metric === "due_soon") {
    const [today] = analyticsDateRange("today");
    const end = new Date(`${today}T12:00:00+08:00`);
    end.setUTCDate(end.getUTCDate() + 6);
    Object.assign(next, { dueStart: today, dueEnd: end.toISOString().slice(0, 10), sortBy: "due_at", sortOrder: "asc" });
  }
  if (t.group === "member") Object.assign(next, { assignee: t.name || "", assigneeExact: true });
  if (t.group === "customer") Object.assign(next, { customerName: t.name || "", customerExact: true });
  if (t.group === "type") next.taskType = t.name || "";
  if (t.group === "product") next.productType = t.name || "";
  if (t.group === "environment") next.environment = t.name || "";
  return next;
}

/* ---------- 排序、TOP5 加其他、数字格式 ---------- */

export function sortLoad(rows: readonly AnalyticsLoad[], metric: "actual_hours" | "completed_count") {
  const other = metric === "actual_hours" ? "completed_count" : "actual_hours";
  return [...rows].sort((a, b) => b[metric] - a[metric] || b[other] - a[other] || a.name.localeCompare(b.name, "zh-CN"));
}
export type Slice = { name: string; value: number; aggregated: boolean; names: string[]; target?: Drilldown };
const PLACEHOLDERS = ["未关联客户", "未分类", "未设置产品", "未设置环境"];
export function topSeries(
  rows: readonly { name: string; actual_hours?: number; completed_count?: number }[],
  metric: "actual_hours" | "completed_count",
  group: "customer" | "type" | "product" | "environment",
): { total: number; slices: Slice[] } {
  const other = metric === "actual_hours" ? "completed_count" : "actual_hours";
  const positive = rows
    .filter((r) => Number.isFinite(r[metric]) && (r[metric] ?? 0) > 0)
    .map((r) => ({ name: r.name, value: r[metric]!, secondary: r[other] ?? 0 }))
    .sort((a, b) => b.value - a.value || b.secondary - a.secondary || a.name.localeCompare(b.name, "zh-CN"));
  const total = positive.reduce((s, r) => s + r.value, 0);
  const slices: Slice[] = positive.slice(0, 5).map((r) => ({
    name: r.name,
    value: r.value,
    aggregated: false,
    names: [r.name],
    target: r.name && !PLACEHOLDERS.includes(r.name) ? { group, name: r.name, metric: "completed" } : undefined,
  }));
  if (positive.length > 5) {
    const rest = positive.slice(5);
    slices.push({ name: "其他", value: rest.reduce((s, r) => s + r.value, 0), aggregated: true, names: rest.map((r) => r.name) });
  }
  return { total, slices };
}
export const fmtHours = (h: number) => new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(h);
export const share = (v: number, total: number) => (total > 0 ? Math.min(100, Math.max(0, (v / total) * 100)) : 0);
export function fmtDuration(hours: number) {
  if (!hours || hours <= 0) return "-";
  if (hours < 24) return `${hours.toFixed(1)} 小时`;
  const days = Math.floor(hours / 24),
    rest = Math.round(hours % 24);
  return rest > 0 ? `${days} 天 ${rest} 小时` : `${days} 天`;
}

/* ---------- 人员登记工时：按天 / 周 / 月汇总 ---------- */

export const GRAIN_LABEL: Record<Grain, string> = { day: "按天", week: "按周", month: "按月" };
const DAY = 86400000;
function periodBounds(date: string, grain: Grain) {
  const day = new Date(`${date.length === 7 ? `${date}-01` : date}T00:00:00Z`);
  if (grain === "week") day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  if (grain === "month") day.setUTCDate(1);
  const next = new Date(day);
  if (grain === "month") next.setUTCMonth(next.getUTCMonth() + 1);
  else next.setUTCDate(next.getUTCDate() + (grain === "week" ? 7 : 1));
  return [day.toISOString().slice(0, 10), new Date(next.getTime() - DAY).toISOString().slice(0, 10)];
}
/** 旧系统没返回 effort_trend 时，用每日趋势自己汇总（14 天内按天，半年内按周，再长按月） */
export function fallbackEffortTrend(points: TrendPoint[], monthly: boolean): EffortTrend {
  const start = points[0]?.date ? periodBounds(points[0].date, monthly ? "month" : "day")[0] : "";
  const tail = points[points.length - 1];
  const end = tail?.date ? periodBounds(tail.date, monthly ? "month" : "day")[1] : "";
  const grain: Grain = monthly ? "month" : points.length <= 14 ? "day" : points.length <= 180 ? "week" : "month";
  if (monthly)
    return {
      grain,
      start,
      end,
      points: points.map((p) => {
        const [from, to] = periodBounds(p.date, "month");
        return { ...p, period_start: p.period_start || from, period_end: p.period_end || to };
      }),
    };
  const buckets = new Map<string, TrendPoint>();
  for (const p of points) {
    const [from, to] = periodBounds(p.date, grain);
    const date = grain === "month" ? from.slice(0, 7) : from;
    const t = buckets.get(date) || { date, created_count: 0, completed_count: 0, actual_hours: 0, members: [], future: true, partial: false, period_start: p.date, period_end: p.date, clipped: false };
    t.period_end = p.date;
    t.future = t.future && Boolean(p.future);
    t.partial = t.partial || Boolean(p.partial);
    t.clipped = t.period_start !== from || t.period_end !== to;
    t.actual_hours += p.actual_hours;
    t.completed_count += p.completed_count;
    t.created_count += p.created_count;
    for (const m of p.members || []) {
      const old = t.members!.find((v) => v.name === m.name);
      if (old) {
        old.actual_hours += m.actual_hours;
        old.completed_count += m.completed_count;
      } else t.members!.push({ ...m });
    }
    buckets.set(date, t);
  }
  return { grain, start, end, points: [...buckets.values()] };
}
export function periodLabel(p: TrendPoint, grain: Grain) {
  const mark = p.partial ? "（更新中）" : p.clipped ? "（部分期间）" : "";
  if (grain === "week") return `${(p.period_start || p.date).slice(5)}～${(p.period_end || p.date).slice(5)}${mark}`;
  return `${grain === "month" ? p.date : p.date.slice(5)}${mark}`;
}
export const periodFrom = (p: TrendPoint) => p.period_start || (p.date.length === 7 ? `${p.date}-01` : p.date);
export const periodTo = (p: TrendPoint) => p.period_end || periodFrom(p);
/** 各周期所有人共用一根从 0 开始的纵轴，切换视图、筛人都不变 */
export function memberAxisMax(points: TrendPoint[]) {
  const max = Math.max(0, ...points.filter((p) => !p.future).flatMap((p) => (p.members || []).map((m) => m.actual_hours)));
  if (max <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(max / 5));
  return Math.ceil((max * 1.2) / step) * step;
}
export const trendMemberNames = (points: TrendPoint[]) =>
  [...new Set(points.filter((p) => !p.future).flatMap((p) => (p.members || []).map((m) => m.name)))].sort((a, b) => a.localeCompare(b, "zh-CN"));

/* ---------- 人员配色：按人固定，换视图、筛人都不变色（存在本机） ---------- */

/** 工作台主色起头的八色分类色板，相邻两色色弱也分得开（已用色板校验脚本核过） */
export const SERIES = ["#5b5bd6", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#257de0", "#ec4647"];
export const OTHER_COLOR = "#a3a3b1";
const COLOR_KEY = "ed-work-task-member-colors-v1";
let colors: Record<string, string> | null = null;
export function memberColor(name: string) {
  if (!colors) {
    colors = {};
    try {
      const saved = JSON.parse(localStorage.getItem(COLOR_KEY) || "null");
      if (saved?.version === 2 && saved.colors && typeof saved.colors === "object") for (const [k, v] of Object.entries(saved.colors)) if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) colors[k] = v.toLowerCase();
    } catch {
      /* 存不了就只在内存里固定 */
    }
  }
  if (!colors[name]) {
    const used = new Set(Object.values(colors));
    colors[name] = SERIES.find((c) => !used.has(c)) || OTHER_COLOR;
    try {
      localStorage.setItem(COLOR_KEY, JSON.stringify({ version: 2, colors }));
    } catch {
      /* 同上 */
    }
  }
  return colors[name];
}
/** 按姓名顺序先给本期出现的人分好颜色，第一次打开时颜色也按姓名顺序排 */
export const allocateColors = (names: string[]) => [...names].sort((a, b) => a.localeCompare(b, "zh-CN")).forEach(memberColor);

/* ---------- 高工时、低完成数：只提示核对，不判效率 ---------- */

export type LoadConflict = { name: string; utilization: number; completedCount: number; referenceCompleted: number; completionPercent: number; peerCount: number };
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b),
    m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** 登记饱和度 ≥ 90%，且完成数 ≤ 同期其他人折算中位数的 70%（至少少 3 项）；参考人数不足 3 人不判 */
export function loadConflicts(rows: readonly AnalyticsLoad[]): LoadConflict[] {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.name.trim(), (counts.get(r.name.trim()) || 0) + 1);
  const comparable: { name: string; utilization: number; completedCount: number; workDays: number; perDay: number }[] = [];
  for (const r of rows) {
    const name = r.name.trim(),
      available = r.available_hours;
    if (!name || name === "未指派" || counts.get(name) !== 1 || r.capacity_status === "unknown" || r.utilization == null || !Number.isFinite(r.utilization)) continue;
    if (available == null || !Number.isFinite(available) || available <= 0 || !Number.isFinite(r.actual_hours) || r.actual_hours < 0) continue;
    if (!Number.isSafeInteger(r.completed_count) || r.completed_count < 0) continue;
    const workDays = available / 8;
    comparable.push({ name, utilization: (r.actual_hours / available) * 100, completedCount: r.completed_count, workDays, perDay: r.completed_count / workDays });
  }
  const out: LoadConflict[] = [];
  for (const r of comparable) {
    if (r.utilization < 90) continue;
    const peers = comparable.filter((p) => p.name !== r.name && p.completedCount > 0);
    if (peers.length < 3) continue;
    const reference = median(peers.map((p) => p.perDay)) * r.workDays;
    if (r.completedCount <= reference * 0.7 + 1e-9 && reference - r.completedCount >= 3 - 1e-9)
      out.push({ name: r.name, utilization: r.utilization, completedCount: r.completedCount, referenceCompleted: reference, completionPercent: (r.completedCount / reference) * 100, peerCount: peers.length });
  }
  return out;
}

/* ---------- 待办日历 ---------- */

export const validMonth = (v: string) => /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(v);
export function calendarDays(month: string): string[] {
  if (!validMonth(month)) return [];
  const [y, m] = month.split("-").map(Number);
  const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => new Date(Date.UTC(y, m - 1, i - offset + 1)).toISOString().slice(0, 10));
}
export function shiftMonth(month: string, delta: number) {
  if (!validMonth(month)) return month;
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}
export const deadlineDay = (t: Pick<WorkTask, "due_at">) => (t.due_at && Number.isFinite(new Date(t.due_at).getTime()) ? fmtDate(t.due_at) : "");
export const dueOn = (tasks: WorkTask[], day: string) =>
  tasks.filter((t) => t.status !== "completed" && deadlineDay(t) === day).sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime() || b.id - a.id);
export type Tone = "overdue" | "blocked" | "active" | "pending";
export const TONE_LABEL: Record<Tone, string> = { overdue: "逾期", blocked: "阻塞", active: "进行中", pending: "待认领" };
export const taskHint = (t: Pick<WorkTask, "title" | "assignee">) => `${t.title}\n负责人：${t.assignee?.trim() || "未指派"}`;
export function taskTone(t: Pick<WorkTask, "status" | "due_at">, now: number): Tone {
  if (t.status === "blocked") return "blocked";
  if (t.due_at && new Date(t.due_at).getTime() < now) return "overdue";
  return t.status === "in_progress" ? "active" : "pending";
}
export function inProgressOwners(tasks: readonly Pick<WorkTask, "status" | "assignee">[]) {
  const counts = new Map<string, number>();
  for (const t of tasks) {
    if (t.status !== "in_progress") continue;
    const names = [...new Set((t.assignee || "").split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean))];
    for (const n of names.length ? names : ["未指派"]) counts.set(n, (counts.get(n) || 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
}

/* ---------- 改进跟踪：从哪条任务、哪个疑似问题来的 ---------- */

export type ImprovementContext = { task?: WorkTask; issue?: string; improvement?: WorkTask };
export const linkedImprovements = (ctx: ImprovementContext, all: WorkTask[]) =>
  all.filter((t) => (!ctx.task && !ctx.issue) || t.management?.improvement_sources?.some((s) => (ctx.task ? s.task_id === ctx.task.id : s.issue === ctx.issue)));

/* ---------- 地址：#ed-tasks/team、#ed-tasks/team/personnel …（旧系统 ?tab=team&analysis=personnel） ---------- */

export const TEAM_VIEWS = [
  { key: "overview", label: "完成概览" },
  { key: "personnel", label: "人员投入" },
  { key: "customers", label: "客户投入" },
  { key: "improvement", label: "问题与改进" },
  { key: "risk", label: "待办与风险" },
] as const;
export type TeamView = (typeof TEAM_VIEWS)[number]["key"];
export const parseTeamView = (v?: string | null): TeamView => TEAM_VIEWS.find((x) => x.key === v)?.key || "overview";
export const teamHash = (v: TeamView) => (v === "overview" ? "#ed-tasks/team" : `#ed-tasks/team/${v}`);
export function readTeamHash(hash: string): TeamView | null {
  const m = hash.match(/^#ed-tasks\/team(?:\/([a-z]+))?$/);
  return m ? parseTeamView(m[1]) : null;
}
