// 运维治理（旧系统 ED运维任务页的「运维治理」页签：治理事项、阻塞历史）：数据和规则仍在旧系统，经工作台后台以本人身份转发。
// 字段、口径、校验照旧系统 frontend/app/ops/work-tasks 的治理部分搬过来。客户、环境只取名称、负责人、版本，不碰访问地址和账号
import { portalGet, portalSend } from "../../api";
import type { ImprovementSource, WorkTask } from "../api";

export type GovernanceSource = ImprovementSource;
export type TargetKind = "customer" | "environment" | "common";
export interface GovernanceTarget {
  parent_customer_key?: string;
  key: string;
  kind: TargetKind;
  customer_env_id: number;
  instance_id: number;
  customer_name: string;
  environment: string;
  name: string;
  owner: string;
  due_at?: string;
  excluded: boolean;
  exclusion_reason: string;
  task_ids: number[];
}
export type TargetDetail = GovernanceTarget & { status: string; warning: string; hours: number; tasks: WorkTask[] };
export interface GovernanceExecution {
  target_key: string;
  customer_name: string;
  environment: string;
  owner: string;
  hours: number;
  status: string;
  task_id: number;
  title: string;
  completed_at?: string;
  result: string;
}
export interface Governance {
  delivery_warnings?: string[];
  id: number;
  revision: number;
  title: string;
  kind?: "public" | "efficiency";
  task_type?: string;
  cause?: string;
  validation?: string;
  source_tasks?: WorkTask[];
  executions?: GovernanceExecution[];
  problem: string;
  measure: string;
  owner: string;
  due_at: string;
  sources: GovernanceSource[];
  targets: GovernanceTarget[];
  result: string;
  status: string;
  closed_at?: string;
  closed_by?: string;
  customer_count: number;
  completed_customers: number;
  environment_count: number;
  completed_environments: number;
  common_count: number;
  completed_common: number;
  excluded_count: number;
  hours: number;
  can_edit: boolean;
  target_details: TargetDetail[];
  logs: { at: string; operator: string; action: string }[];
}
/** 「批量选择客户」里的一行：数开平台、已分配运维的客户 */
export interface GovernanceCustomer {
  customer_env_id: number;
  customer_name: string;
  product_type: string;
  owner: string;
}
/** 「确认适用环境」里的一套具体环境 */
export interface GovernanceEnvironment {
  unavailable_reason?: string;
  customer_env_id: number;
  instance_id: number;
  customer_name: string;
  environment: string;
  name: string;
  owner: string;
  version: string;
}
export interface GovernanceSummary {
  open?: number;
  blocked?: number;
  completed?: number;
  open_customers?: number;
}
export interface GovernanceFilters {
  q: string;
  owner: string;
  customer: string;
  status: string;
}
export const EMPTY_FILTERS: GovernanceFilters = { q: "", owner: "", customer: "", status: "" };

/* ---------- 阻塞历史 ---------- */

export interface BlockEvent {
  id: string;
  task_id: number;
  title: string;
  customer_name: string;
  environment: string;
  assignee: string;
  task_status: string;
  task_deleted: boolean;
  reason: string;
  operator: string;
  resolved_by: string;
  started_at: string | null;
  ended_at: string | null;
  duration_hours: number | null;
  status: "open" | "resolved" | "unknown";
  resolution: string;
  warning: string;
}
export interface BlockHistoryPage {
  start: string;
  end: string;
  as_of: string;
  items: BlockEvent[];
  total: number;
  page: number;
  page_size: number;
  summary: { events: number; tasks: number; resolved: number; open: number; unknown: number; duration_hours: number };
}
export interface BlockFilters {
  start: string;
  end: string;
  q: string;
  customer: string;
  assignee: string;
}
export const BLOCK_PAGE_SIZE = 20;
export const BLOCK_STATUS = { open: "未解除", resolved: "已解除", unknown: "待核对" } as const;
/** 默认查最近 30 天（北京时间） */
export function blockHistoryDates(now = new Date()) {
  const end = new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  const start = new Date(`${end}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 29);
  return { start: start.toISOString().slice(0, 10), end };
}
export function blockDuration(hours?: number | null) {
  if (hours == null || !Number.isFinite(hours) || hours < 0) return "待核对";
  if (hours < 1 / 60) return "不足1分钟";
  if (hours < 1) return `${Math.round(hours * 60)}分钟`;
  return `${hours.toFixed(1)}小时`;
}

/* ---------- 口径 ---------- */

/** 一次治理最多选的执行项 */
export const TARGET_LIMIT = 500;
export const hours2 = (h: number) => (Number(h) || 0).toFixed(2);
/** 状态标签的颜色：已关闭/已完成绿、阻塞橙、进行中蓝，其余灰 */
export const statusTone = (s: string) => (s === "completed" ? "ok" : s === "blocked" ? "warn" : s === "in_progress" ? "info" : "");
export const splitNames = (v: string) =>
  (v || "")
    .split(/[、,，;；]/)
    .map((s) => s.trim())
    .filter(Boolean);
export const customerTarget = (c: GovernanceCustomer): GovernanceTarget => ({
  key: `customer:${c.customer_env_id}`,
  kind: "customer",
  customer_env_id: c.customer_env_id,
  instance_id: 0,
  customer_name: c.customer_name,
  environment: "",
  name: c.product_type,
  owner: c.owner,
  excluded: false,
  exclusion_reason: "",
  task_ids: [],
});
/** 列表和详情标题下的一句话进度 */
export function progressText(g: Governance) {
  return (
    [
      g.customer_count ? `${g.completed_customers}/${g.customer_count} 客户已完成` : "",
      g.environment_count ? `${g.completed_environments}/${g.environment_count} 环境完成` : "",
      g.common_count ? `${g.completed_common}/${g.common_count} 成果完成` : "",
    ]
      .filter(Boolean)
      .join(" · ") || (g.kind === "efficiency" ? (g.result ? "验证结果已记录" : "分析与改进中") : "待确认执行范围")
  );
}
/** 客户环境治理统计：按客户 + 环境类型汇总人员、完成记录、工时 */
export function executionSummary(executions: GovernanceExecution[]) {
  const groups = new Map<string, { customer: string; environment: string; owners: string[]; hours: number; total: number; completed: number }>();
  for (const e of executions) {
    const key = JSON.stringify([e.customer_name, e.environment]);
    const row = groups.get(key) || { customer: e.customer_name, environment: e.environment, owners: [], hours: 0, total: 0, completed: 0 };
    for (const name of splitNames(e.owner)) if (!row.owners.includes(name)) row.owners.push(name);
    row.hours += e.hours;
    row.total++;
    if (e.status === "completed") row.completed++;
    groups.set(key, row);
  }
  return [...groups.values()].sort((a, b) => a.customer.localeCompare(b.customer, "zh-CN") || a.environment.localeCompare(b.environment, "zh-CN"));
}

/* ---------- 地址 ---------- */

/**
 * 运维治理在工作台里的地址：#ed-tasks/governance、#ed-tasks/governance/12（打开第 12 项）、#ed-tasks/governance/12/mine（只看我负责的待确认客户）、
 * #ed-tasks/governance/new/retro/7 等（带着来源新建：task / retro / incident / issue）、#ed-tasks/block-history（阻塞历史）
 */
export interface GovRoute {
  view: "items" | "history";
  id: number;
  mine: boolean;
  source: GovernanceSource | null;
}
export const GOV_HOME: GovRoute = { view: "items", id: 0, mine: false, source: null };
export function readGovHash(hash: string): GovRoute | null {
  if (hash === "#ed-tasks/block-history") return { ...GOV_HOME, view: "history" };
  const m = hash.match(/^#ed-tasks\/governance(?:\/(\d+)(\/mine)?|\/new\/(task|retro|incident|issue)\/(.+))?$/);
  if (!m) return null;
  if (m[3]) {
    const raw = m[4];
    const n = Number(raw);
    if (m[3] === "issue") {
      let issue = "";
      try {
        issue = decodeURIComponent(raw).trim();
      } catch {
        issue = "";
      }
      return issue ? { ...GOV_HOME, source: { issue } } : GOV_HOME;
    }
    if (!Number.isSafeInteger(n) || n <= 0) return GOV_HOME;
    return { ...GOV_HOME, source: m[3] === "task" ? { task_id: n } : m[3] === "retro" ? { retrospective_id: n } : { incident_id: n } };
  }
  return { ...GOV_HOME, id: Number(m[1] || 0), mine: Boolean(m[1] && m[2]) };
}
export function govHash(r: GovRoute) {
  if (r.view === "history") return "#ed-tasks/block-history";
  const s = r.source;
  if (s?.retrospective_id) return `#ed-tasks/governance/new/retro/${s.retrospective_id}`;
  if (s?.incident_id) return `#ed-tasks/governance/new/incident/${s.incident_id}`;
  if (s?.task_id) return `#ed-tasks/governance/new/task/${s.task_id}`;
  if (s?.issue) return `#ed-tasks/governance/new/issue/${encodeURIComponent(s.issue)}`;
  return r.id ? `#ed-tasks/governance/${r.id}${r.mine ? "/mine" : ""}` : "#ed-tasks/governance";
}

/* ---------- 取数 ---------- */

export const listGovernancePage = (f: GovernanceFilters, page: number, pageSize: number) =>
  portalGet<{ items: Governance[] | null; total: number; summary?: GovernanceSummary }>("ops/governance", { ...f, page, page_size: pageSize });
export const getGovernance = (id: number) => portalGet<Governance>(`ops/governance/${id}`);
export const saveGovernance = (id: number, body: unknown) => (id ? portalSend<Governance>("PUT", `ops/governance/${id}`, body) : portalSend<Governance>("POST", "ops/governance", body));
export const listGovernanceCustomers = (q: string, page: number, pageSize: number) =>
  portalGet<{ items: GovernanceCustomer[] | null; total: number }>("ops/governance/customers", { q, page, page_size: pageSize });
export const environmentOptions = (id: number, targetKey: string) =>
  portalGet<GovernanceEnvironment[] | null>(`ops/governance/${id}/environment-options`, { target_key: targetKey }).then((d) => (Array.isArray(d) ? d : []));
export const confirmEnvironments = (id: number, body: unknown) => portalSend<Governance>("POST", `ops/governance/${id}/confirm-environments`, body);
export const assignPlans = (id: number, body: unknown) => portalSend<Governance>("POST", `ops/governance/${id}/assign`, body);
export const linkCompletedTask = (id: number, taskId: number) => portalSend<Governance>("POST", `ops/governance/${id}/completed-task-links`, { task_id: taskId });
export const unlinkTask = (id: number, revision: number, targetKey: string, taskId: number) =>
  portalSend<Governance>("DELETE", `ops/governance/${id}/task-links`, { revision, target_key: targetKey, task_id: taskId });
export const recordResult = (id: number, body: unknown) => portalSend<Governance>("PUT", `ops/governance/${id}/results`, body);
export const saveEvaluation = (id: number, revision: number, result: string) => portalSend<Governance>("PUT", `ops/governance/${id}/evaluation`, { revision, result });
export const closeGovernance = (id: number, revision: number, result: string) => portalSend<Governance>("POST", `ops/governance/${id}/complete`, { revision, result });
export const listBlockHistory = (f: BlockFilters, status: string, page: number) =>
  portalGet<BlockHistoryPage>("ops/work-tasks/block-history", { ...f, status, page, page_size: BLOCK_PAGE_SIZE });
