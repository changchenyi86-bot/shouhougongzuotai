// 运维目标看板：口径、分组、文案照旧系统「运维目标与风险看板」，数据由旧系统算好（ED 故障、ED运维任务、复盘整改、环境版本、授权）
import { portalGet, todayBJ } from "../api";
import { envLabel } from "../customers/api";
import { edLink } from "../edtasks/logic";

export type DashboardFilter = { start: string; end: string; customer: string; environment: string };
export type DashboardSource = { state: "ready" | "error"; message?: string };
export type DashboardMetric = {
  key: string;
  domain: string;
  label: string;
  numerator: number;
  denominator: number;
  actual: number | null;
  state: "ready" | "empty" | "pending" | "error";
  unverified: number;
  definition: string;
  scope: "period" | "current";
  source: string;
};
export type DashboardRecord = {
  id: string;
  kind: string;
  priority: string;
  title: string;
  customer: string;
  environment: string;
  owner: string;
  status: string;
  assessment_note?: string;
  next_step?: string;
  due_at?: string;
  basis_at?: string;
  completed_at?: string;
  href: string;
};
export type DashboardTrendPoint = { date: string; incidents: number; completed: number; due: number; normal_completed: number; partial: boolean };
export type DashboardData = {
  version: string;
  product: string;
  timezone: string;
  start: string;
  end: string;
  as_of: string;
  customers: string[] | null;
  sources: Record<string, DashboardSource>;
  metrics: DashboardMetric[];
  risks: DashboardRecord[] | null;
  trend: DashboardTrendPoint[] | null;
  notices: string[] | null;
};
export type DashboardDetails = { items: DashboardRecord[] | null; total: number; page: number; page_size: number; metric: DashboardMetric; as_of: string };

/** 北京时间今天往前 days-1 天到今天 */
export function dashboardPeriod(days: number): DashboardFilter {
  const end = todayBJ();
  const from = new Date(`${end}T00:00:00+08:00`);
  from.setTime(from.getTime() - (days - 1) * 86400000);
  return { start: from.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }), end, customer: "", environment: "" };
}
const params = (f: DashboardFilter) => ({ start: f.start, end: f.end, customer: f.customer, environment: f.environment });
export const fetchDashboard = (f: DashboardFilter) => portalGet<DashboardData>("ops/ed-dashboard", params(f));
export const fetchDetails = (f: DashboardFilter, metric: string, page: number) =>
  portalGet<DashboardDetails>("ops/ed-dashboard/details", { ...params(f), metric, page });

/** 筛选条件的校验，文案照旧系统 */
export function filterError(start: string, end: string) {
  const today = todayBJ();
  if (!start || !end) return "请选择开始日期和结束日期";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return "日期格式无效，请选择有效的开始和结束日期";
  if (start > end) return "开始日期不能晚于结束日期";
  if (end > today) return `结束日期不能晚于今天（${today}）`;
  return "";
}

export function metricValue(m?: DashboardMetric) {
  if (!m || m.state === "error") return "—";
  if (m.state === "empty" || m.actual === null) return "无适用样本";
  return `${m.actual.toFixed(1)}%`;
}

export const SOURCE_LABELS: Record<string, string> = {
  tasks: "ED运维任务",
  maintenance: "任务发布中心维保",
  incidents: "ED故障",
  reviews: "复盘与整改",
  environments: "环境版本台账",
  licenses: "环境授权",
};

/** 四个目标：故障处置、任务交付、风险与改进、环境保障，每块一个主指标 */
export const DOMAINS = [
  { key: "incidents", title: "故障处置", hint: "关注恢复与客户影响", primary: "incident_recovery", tone: "blue" },
  { key: "delivery", title: "任务交付", hint: "改期、宽限与客户反馈综合判断", primary: "delivery_normal", tone: "indigo" },
  { key: "improvement", title: "风险与改进", hint: "执行完成后验证效果", primary: "remediation_closed", tone: "violet" },
  { key: "environment", title: "环境保障", hint: "确认版本与授权信息", primary: "license_coverage", tone: "teal" },
] as const;

export const RISK_GROUPS = [
  { key: "all", label: "全部事项", kinds: [] as string[] },
  { key: "incident", label: "故障恢复", kinds: ["incident"] },
  { key: "task", label: "任务交付", kinds: ["task"] },
  { key: "review", label: "复盘整改", kinds: ["review"] },
  { key: "environment", label: "环境保障", kinds: ["environment", "license"] },
];
export function filterRisks(rows: DashboardRecord[], group: string, query: string) {
  const kinds = RISK_GROUPS.find((g) => g.key === group)?.kinds || [];
  const term = query.trim().toLocaleLowerCase();
  return rows.filter(
    (r) =>
      (!kinds.length || kinds.includes(r.kind)) &&
      (!term || [r.title, r.customer, r.environment, r.owner, r.status].join(" ").toLocaleLowerCase().includes(term)),
  );
}

/** 指标明细的列名：[分子, 分母, 统计依据时间, 完成时间] */
export const DETAIL_LABELS: Record<string, [string, string, string, string?]> = {
  delivery_normal: ["正常完成", "到期任务", "当前截止时间", "实际完成时间"],
  delivery_completion: ["已完成", "到期任务", "当前截止时间", "实际完成时间"],
  incident_recovery: ["已恢复", "登记故障", "故障发生时间", "恢复时间"],
  review_completion: ["结论已确认", "登记复盘", "复盘登记时间", "结论确认时间"],
  remediation_closed: ["验证已闭环", "到期整改", "整改截止时间", "验证闭环时间"],
  version_coverage: ["版本已确认", "登记环境", "版本确认时间"],
  license_coverage: ["授权信息完整", "维保环境", "授权确认时间", "授权到期时间"],
};

/** 明细里的结果标签：好的绿、要盯的黄、坏的红、在等的蓝 */
const OUTCOME_TONES: Record<string, "ok" | "warn" | "bad" | "info"> = {
  正常完成: "ok",
  "已完成 · 存在客户投诉": "bad",
  宽限期内待完成: "info",
  逾期未完成: "warn",
  按期完成: "ok",
  延期完成: "warn",
  承诺到期未完成: "bad",
  完成时间待核实: "info",
  已恢复: "ok",
  未恢复: "bad",
  已验证闭环: "ok",
  复盘结论已确认: "ok",
  版本已确认: "ok",
  授权信息完整: "ok",
  授权已过期: "bad",
  授权30天内到期: "warn",
};
export const outcomeTone = (status: string) => OUTCOME_TONES[status] || "";

/** 北京时间 年-月-日 时:分（旧系统写法：2026/12/09 02:15） */
export function timeLabel(value?: string | null, empty = "—") {
  if (!value) return empty;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "时间待核实";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

export const recordBadge = (r: DashboardRecord) => (r.kind === "environment" || r.kind === "license" ? "台账" : r.priority || "未分级");
export const recordPlace = (r: DashboardRecord) => `${r.customer || "客户未登记"} · ${envLabel(r.environment)}`;
/** 「查看」去哪：已搬进工作台的在本页打开，其余去旧系统 */
export const recordLink = (r: DashboardRecord) => edLink(r.href);
