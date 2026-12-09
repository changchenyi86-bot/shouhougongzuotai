// 故障与投诉（旧系统 ED运维任务页的「故障与投诉」页签：故障登记、客户投诉、跟进与方案）：数据和规则仍在旧系统，经工作台后台以本人身份转发。
// 只走 ED 范围的接口（旧系统服务端固定只看 ED 平台）；字段、口径、校验照旧系统 frontend/app/ops/incident-mgmt 搬过来。
import { portalGet, portalSend, rolesOf, type PortalUser } from "../../api";
import { fmtDateTime, type WorkTask } from "../api";
import { completionTimeISO } from "../logic";

export type RecordKind = "incident" | "complaint";
export type Section = "incidents" | "complaints" | "retro";
export const SECTIONS: [Section, string][] = [
  ["incidents", "故障登记"],
  ["complaints", "客户投诉"],
  ["retro", "跟进与方案"],
];
export const SECTION_KIND: Record<Exclude<Section, "retro">, RecordKind> = { incidents: "incident", complaints: "complaint" };

export const RECORD_LABELS: Record<RecordKind, string> = { incident: "故障", complaint: "投诉" };
export const RECORD_STATUS = { new: "待处理", in_progress: "处理中", resolved: "已完成" } as const;
export type RecordStatus = keyof typeof RECORD_STATUS;
export const RECORD_PRODUCT = "ED平台";
export const RECORD_ENVS = ["生产环境", "测试环境", "仿真环境", "POC环境", "其他"];
export const SEVERITIES = ["P1", "P2", "P3"];
export const PAGE_SIZE = 20;

export interface Incident {
  review?: { document_url?: string; retrospective_id: number; review_status: string; action_status: string; completed_count: number; total_count: number };
  record_kind?: RecordKind;
  details?: { impact?: string; channel?: string; customer_demand?: string; handling_result?: string; related_incident_id?: number };
  id: number;
  title: string;
  description?: string;
  severity: string;
  status: string;
  assignee?: string;
  reporter_id?: number;
  reporter_name?: string;
  product_type?: string;
  customer_name?: string;
  env_type?: string;
  incident_time?: string | null;
  incident_type?: string;
  is_reviewed?: boolean;
  report_url?: string;
  owner?: string;
  remark?: string;
  resolved_at?: string | null;
  created_at?: string;
  updated_at?: string;
}
export interface Metrics {
  total: number;
  new_count: number;
  in_progress: number;
  resolved: number;
}
export const EMPTY_METRICS: Metrics = { total: 0, new_count: 0, in_progress: 0, resolved: 0 };

/** 跟进与方案（旧系统的 ED 复盘记录） */
export interface Retrospective {
  id: number;
  revision: number;
  source: string;
  biz_id: number;
  title: string;
  customer_name: string;
  severity: string;
  root_cause: string;
  improvement: string;
  follow_up_owner: string;
  status: string;
  due_date?: string | null;
  closed_at?: string | null;
  created_by: string;
  workflow: {
    document_url?: string;
    follow_up_mode?: FollowUpMode;
    solution_kind?: SolutionKind;
    review_status: string;
    environment?: string;
  };
  progress?: {
    review_status: string;
    action_status: string;
    completed_count: number;
    total_count: number;
    tasks: (WorkTask & { status: string })[] | null;
    governances: { id: number; title: string; status: string }[] | null;
    source_incident?: Incident;
    warning?: string;
  };
  can_edit: boolean;
}
export type FollowUpMode = "none" | "action" | "investigate";
export type SolutionKind = "resolution" | "investigation";

/* ---------- 状态与权限 ---------- */

export function incidentStatus(r: Pick<Incident, "resolved_at" | "status">): RecordStatus {
  if (r.resolved_at || ["resolved", "closed"].includes(r.status)) return "resolved";
  return r.status === "in_progress" ? "in_progress" : "new";
}
/** 故障的「已完成」叫「已恢复」 */
export const statusName = (status: RecordStatus, kind: RecordKind) => (status === "resolved" && kind === "incident" ? "已恢复" : RECORD_STATUS[status]);
export function incidentProduct(value?: string) {
  if (["ED", "NDH", "NDH平台", "数开平台", "指标平台"].includes(value || "")) return "ED平台";
  if (["BI", "CHATBI", "知数"].includes(value || "")) return "有数BI";
  return value || "";
}
/** 能编辑：运维管理员、超级管理员、登记人、负责人 */
export const canEditIncident = (me: PortalUser, r: Incident) =>
  rolesOf(me).some((x) => x === "super_admin" || x === "ops_admin") || r.reporter_id === me.id || (Boolean(me.name) && [r.owner, r.assignee].includes(me.name));

/* ---------- 登记表 ---------- */

export interface RecordForm {
  title: string;
  description: string;
  customer_name: string;
  env_type: string;
  incident_time: string;
  severity: string;
  status: RecordStatus;
  owner: string;
  resolved_at: string;
  impact: string;
  customer_demand: string;
  handling_result: string;
  related_incident_id: string;
  report_url: string;
  remark: string;
  /** 编辑时原样带回的字段 */
  incident_type: string;
  channel: string;
}
/** 后台时间 → datetime-local 输入框（按北京时间，带秒） */
export const localTime = (v?: string | null) => (v ? fmtDateTime(v).replace(" ", "T") : "");
export const timeISO = (v: string) => completionTimeISO(v);

export const emptyForm = (owner = ""): RecordForm => ({
  title: "",
  description: "",
  customer_name: "",
  env_type: "",
  incident_time: "",
  severity: "P3",
  status: "new",
  owner,
  resolved_at: "",
  impact: "",
  customer_demand: "",
  handling_result: "",
  related_incident_id: "",
  report_url: "",
  remark: "",
  incident_type: "",
  channel: "",
});
export const toForm = (r: Incident): RecordForm => ({
  ...emptyForm(),
  title: r.title || "",
  description: r.description || r.remark || "",
  customer_name: r.customer_name || "",
  env_type: r.env_type || "",
  incident_time: localTime(r.incident_time),
  incident_type: r.incident_type || "",
  severity: r.severity || "P3",
  status: incidentStatus(r),
  owner: r.owner || r.assignee || "",
  resolved_at: localTime(r.resolved_at),
  impact: r.details?.impact || "",
  channel: r.details?.channel || "",
  customer_demand: r.details?.customer_demand || "",
  handling_result: r.details?.handling_result || "",
  related_incident_id: r.details?.related_incident_id ? String(r.details.related_incident_id) : "",
  report_url: r.review?.document_url || r.report_url || "",
  remark: r.remark || "",
});
export function recordError(f: RecordForm, kind: RecordKind, now = Date.now()) {
  if (!f.title.trim()) return "请填写标题";
  if (!f.customer_name.trim()) return "请选择客户和产品";
  if (kind === "incident" && !f.env_type) return "请选择故障环境";
  if (kind === "complaint" && !f.description.trim()) return "请填写客户投诉内容";
  const at = timeISO(f.incident_time);
  if (!at) return "请填写有效发生时间";
  if (new Date(at).getTime() > now) return "发生时间不能晚于当前时间";
  if (!f.owner.trim()) return "请填写负责人";
  if (kind === "complaint" && !f.customer_demand.trim()) return "请填写客户诉求";
  if (f.status === "resolved") {
    if (!f.handling_result.trim() && (kind === "complaint" || !f.report_url.trim())) return kind === "incident" ? "请填写文档链接或处理简述" : "请填写处理结果";
    if (f.resolved_at) {
      const done = timeISO(f.resolved_at);
      if (!done || new Date(done).getTime() < new Date(at).getTime() || new Date(done).getTime() > now) return "完成时间应在发生时间与当前时间之间";
    }
  }
  if (f.report_url && !/^https?:\/\//i.test(f.report_url.trim())) return "报告或材料链接请使用 http 或 https 地址";
  return "";
}
export const buildRecord = (f: RecordForm, kind: RecordKind) => ({
  record_kind: kind,
  title: f.title.trim(),
  description: f.description.trim(),
  customer_name: f.customer_name.trim(),
  product_type: RECORD_PRODUCT,
  env_type: f.env_type,
  incident_time: timeISO(f.incident_time),
  incident_type: f.incident_type.trim(),
  severity: f.severity,
  status: f.status,
  owner: f.owner.trim(),
  assignee: f.owner.trim(),
  resolved_at: f.status === "resolved" && f.resolved_at ? timeISO(f.resolved_at) : null,
  report_url: f.report_url.trim(),
  remark: f.remark.trim(),
  details: {
    impact: f.impact.trim(),
    channel: kind === "complaint" ? f.channel : "",
    customer_demand: kind === "complaint" ? f.customer_demand.trim() : "",
    handling_result: f.handling_result.trim(),
    related_incident_id: kind === "complaint" ? Number(f.related_incident_id || 0) : 0,
  },
});

/* ---------- 跟进与方案 ---------- */

export function summaryState(r: Retrospective) {
  if (r.progress?.warning) return "执行记录待核实";
  if (r.progress?.action_status === "closed") return "已结束";
  if (r.workflow.follow_up_mode === "investigate") return "原因待查";
  if (r.progress?.action_status === "pending_validation") return "待确认效果";
  if (r.progress?.total_count) return "任务跟进中";
  if (r.improvement) return "待安排跟进";
  return "待补充总结";
}
export interface SummaryForm {
  document_url: string;
  solution_kind: SolutionKind;
  follow_up_mode: FollowUpMode;
  next_step: string;
  owner: string;
  due_date: string;
}
const bjDate = (v: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(v));
export const summaryForm = (r: Retrospective): SummaryForm => ({
  document_url: r.workflow.document_url || r.progress?.source_incident?.report_url || "",
  solution_kind: r.workflow.solution_kind || "resolution",
  follow_up_mode: r.workflow.follow_up_mode || (r.improvement ? "action" : r.progress?.source_incident?.status === "resolved" ? "none" : "investigate"),
  next_step: r.improvement || "",
  owner: r.follow_up_owner || r.progress?.source_incident?.owner || "",
  due_date: r.due_date ? bjDate(r.due_date) : "",
});
export const FOLLOW_UP_MODES: { value: FollowUpMode; title: string; note: string }[] = [
  { value: "none", title: "无需后续", note: "处理结果已确认，可以结束" },
  { value: "action", title: "需要改进", note: "已恢复，还有防复发措施" },
  { value: "investigate", title: "继续排查", note: "原因未明，继续定位问题" },
];
export const RETRO_VIEWS: [string, string][] = [
  ["pending", "待跟进"],
  ["closed", "已结束"],
  ["solutions", "方案文档"],
  ["all", "全部记录"],
];
/** 文档链接只认 http/https，且不能带账号密码 */
export function validDocURL(v: string) {
  try {
    const u = new URL(v);
    return ["http:", "https:"].includes(u.protocol) && Boolean(u.hostname) && !u.username && !u.password;
  } catch {
    return false;
  }
}
export const taskStatusName = (s: string) => (s === "completed" ? "已完成" : s === "blocked" ? "阻塞" : s === "unavailable" ? "记录不可用" : "跟进中");

/* ---------- 请求 ---------- */

export interface Filters {
  q: string;
  customer_name: string;
  env_type: string;
  status: string;
  start: string;
  end: string;
}
export const EMPTY_FILTERS: Filters = { q: "", customer_name: "", env_type: "", status: "", start: "", end: "" };
const listParams = (kind: RecordKind, f: Filters) => ({ ...f, record_kind: kind, product_type: RECORD_PRODUCT });

export const listRecords = (kind: RecordKind, f: Filters, page: number) =>
  portalGet<{ items: Incident[] | null; total: number }>("ops/ed-incidents", { ...listParams(kind, f), page, page_size: PAGE_SIZE });
export const fetchMetrics = (kind: RecordKind, f: Filters) => portalGet<Partial<Metrics>>("ops/ed-incidents/metrics", listParams(kind, f));
export const fetchRecord = (id: number) => portalGet<Incident>(`ops/ed-incidents/${id}`);
export const saveRecord = (id: number, body: unknown) => (id ? portalSend<Incident>("PUT", `ops/ed-incidents/${id}`, body) : portalSend<Incident>("POST", "ops/ed-incidents", body));
/** 投诉可关联的故障：同客户的 ED 故障 */
export const listCustomerIncidents = (customer: string) =>
  portalGet<{ items: Incident[] | null }>("ops/ed-incidents", { record_kind: "incident", product_type: RECORD_PRODUCT, customer_name: customer, page_size: 100 }).then((d) => d?.items ?? []);

export const listRetros = (view: string, q: string, page: number) =>
  portalGet<{ items: Retrospective[] | null; total: number }>("ops/ed-retrospectives", { view, q, page, page_size: PAGE_SIZE });
/** 按故障取（还没有记录时旧系统给一条没保存的草稿，id 为 0），或按跟进记录号取 */
export const fetchSummary = (incidentId: number, reviewId: number) =>
  portalGet<Retrospective>(incidentId ? `ops/ed-retrospectives/incident/${incidentId}` : `ops/ed-retrospectives/${reviewId}`);
export const saveSummary = (body: unknown) => portalSend<{ record: Retrospective; action_error?: string }>("POST", "ops/ed-retrospectives/summary", body);
export const linkTask = (id: number, revision: number, taskId: number) => portalSend<Retrospective>("POST", `ops/ed-retrospectives/${id}/task`, { revision, task_id: taskId });
/** 可关联的已有任务：同客户的 ED 任务（含已完成），再按环境筛 */
export const searchCustomerTasks = (customer: string, q: string) =>
  portalGet<{ items: WorkTask[] | null }>("ops/work-tasks", { q, customer_name: customer, customer_exact: 1, product_type: RECORD_PRODUCT, page: 1, page_size: 50 }).then((d) => d?.items ?? []);
