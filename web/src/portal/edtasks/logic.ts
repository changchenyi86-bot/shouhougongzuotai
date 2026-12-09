// ED运维任务的表单、批量计划、日常填报、环境版本绑定：校验和提交内容逐条照旧系统（frontend/app/ops/work-tasks 下同名逻辑）
import { OLD_PORTAL } from "../PortalGate";
import {
  ENVIRONMENT_OPTIONS,
  canonicalProduct,
  fmtDateTime,
  requiredTypeFieldsError,
  todayBJ,
  typeCode,
  typeFieldSpecs,
  type EDEnvironment,
  type EDVersion,
  type ImprovementSource,
  type WorkTask,
  type WorkTaskType,
} from "./api";
import { GOV_HOME, govHash } from "./governance/api";
import { parseTeamView, teamHash } from "./team/api";

/* ---------- 本地偏好（草稿、视图、最近填写） ---------- */

export function readPref<T>(key: string, fallback: T): T {
  if (!key) return fallback;
  try {
    const v = JSON.parse(localStorage.getItem(key) || "null");
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
export function savePref(key: string, value: unknown) {
  if (!key) return false;
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/* ---------- 还没搬进工作台的页面：去旧系统 ---------- */

export const oldURL = (path: string) => OLD_PORTAL + path;
/** 运维治理已搬进工作台：打开某项治理，或带着来源（任务、跟进记录、故障、高频问题）新建 */
export const governanceURL = (id?: number) => (id ? `#ed-tasks/governance/${id}` : "#ed-tasks/governance");
export const newGovernanceURL = (source: ImprovementSource) => govHash({ ...GOV_HOME, source });
/** 版本台账已搬进工作台：只看某套环境，或打开整个台账 */
export const versionsURL = (instanceId?: string | number) => (Number(instanceId) > 0 ? `#ed-tasks/versions?instance=${instanceId}` : "#ed-tasks/versions");
export function improvementSourceLabel(s: ImprovementSource) {
  if (s.retrospective_id) return `复盘 #${s.retrospective_id}`;
  if (s.incident_id) return `故障 #${s.incident_id}`;
  if (s.task_id) return `任务 #${s.task_id}`;
  return s.issue || "未设置来源";
}
export function improvementSourceURL(s: ImprovementSource) {
  if (s.retrospective_id) return `/ops/work-tasks?tab=incidents&record=retro&retro_id=${s.retrospective_id}`;
  if (s.incident_id) return `/ops/work-tasks?tab=incidents&incident_id=${s.incident_id}`;
  if (s.task_id) return `/ops/work-tasks?task_id=${s.task_id}`;
  return "";
}

/** 旧系统 ED 页面的地址（来源记录、关联记录等）：已搬进工作台的换成工作台里的地址，在本页打开；其余去旧系统 */
const MOVED: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^\/ops\/work-tasks\?task_id=(\d+)$/, (m) => `#ed-tasks/task/${m[1]}`],
  [/^\/ops\/work-tasks\?tab=(defects|information)&entry_id=(\d+)/, (m) => `#ed-tasks/${m[1]}/${m[2]}`],
  [/^\/ops\/work-tasks\?tab=incidents&incident_id=(\d+)$/, (m) => `#ed-tasks/incidents/${m[1]}`],
  [/^\/ops\/work-tasks\?tab=incidents&record=retro&retro_id=(\d+)$/, (m) => `#ed-tasks/retro/${m[1]}`],
  [/^\/ops\/work-tasks\?tab=incidents(?:&record=(complaints|retro))?$/, (m) => `#ed-tasks/${m[1] || "incidents"}`],
  [/^\/ops\/work-tasks\?tab=governance&governance_view=block-history$/, () => "#ed-tasks/block-history"],
  [/^\/ops\/work-tasks\?tab=governance&governance_id=(\d+)(&confirm=mine)?$/, (m) => `#ed-tasks/governance/${m[1]}${m[2] ? "/mine" : ""}`],
  [/^\/ops\/work-tasks\?tab=governance&governance_source_(task|retrospective|incident)=(\d+)$/, (m) => `#ed-tasks/governance/new/${m[1] === "retrospective" ? "retro" : m[1]}/${m[2]}`],
  [/^\/ops\/work-tasks\?tab=governance&governance_source_issue=(.+)$/, (m) => newGovernanceURL({ issue: new URLSearchParams(`v=${m[1]}`).get("v") || "" })],
  [/^\/ops\/work-tasks\?tab=governance$/, () => "#ed-tasks/governance"],
  [/^\/ops\/work-tasks\?tab=team(?:&analysis=([a-z]+))?$/, (m) => teamHash(parseTeamView(m[1]))],
  [/^\/ops\/(?:work-tasks\?tab=service|service|sla)$/, () => "#ed-tasks/team"],
  [/^\/ops\/dashboard$/, () => "#ed-dashboard"],
  [
    /^\/ops\/work-tasks\/versions(?:\?tab=(ledger|history|pending|directory))?(?:&instance_id=(\d+))?$/,
    (m) => `#ed-tasks/versions${m[1] && m[1] !== "ledger" ? `/${m[1]}` : ""}${m[2] ? `?instance=${m[2]}` : ""}`,
  ],
  [/^\/ops\/work-tasks\/types$/, () => "#ed-tasks/types"],
  // 客户环境信息：带上客户名、产品、环境类型，打开客户资料并选中这家客户
  [/^\/customers\/envs(\?.*)?$/, (m) => `#customers${m[1] || ""}`],
];
export function edLink(path: string): { href: string; here: boolean } {
  for (const [re, to] of MOVED) {
    const m = path.match(re);
    if (m) return { href: to(m), here: true };
  }
  return { href: oldURL(path), here: false };
}
export const GOVERNANCE_STATUS: Record<string, string> = {
  not_started: "未开始",
  in_progress: "进行中",
  pending: "待安排",
  blocked: "阻塞",
  completed: "已关闭",
  excluded: "不适用",
};

/* ---------- 版本台账：具体环境绑定、版本校验 ---------- */

export interface VersionsState {
  items: EDVersion[];
  loading: boolean;
  error: string;
}
export const VERSION_BINDING_KEYS = [
  "environment_instance_id",
  "environment_revision",
  "customer_env_id",
  "customer_id",
  "environment_name",
  "business_line",
  "current_version_origin",
  "environment_binding_status",
];
export function bindEnvironment(fields: Record<string, string>, env: EDEnvironment, historical = false): Record<string, string> {
  return {
    ...fields,
    environment_instance_id: String(env.instance_id),
    environment_revision: String(env.revision),
    customer_env_id: String(env.customer_env_id),
    customer_id: String(env.customer_id),
    environment_name: env.name,
    business_line: env.business_line || "",
    environment_binding_status: "bound",
    ...(historical
      ? {}
      : env.confirmed && env.current_version_id > 0 && env.current_version
        ? { current_version: env.current_version, current_version_origin: "ledger" }
        : {
            current_version: fields.environment_instance_id && fields.environment_instance_id !== String(env.instance_id) ? "" : fields.current_version || "",
            current_version_origin: "manual",
          }),
  };
}
export const unbind = (fields: Record<string, string>, keepCurrent = true) =>
  Object.fromEntries(Object.entries(fields).filter(([k]) => !VERSION_BINDING_KEYS.includes(k) && (keepCurrent || k !== "current_version")));
export function environmentBindingError(fields: Record<string, string>) {
  if (fields.environment_binding_status === "pending" && !fields.environment_instance_id) return "";
  const id = Number(fields.environment_instance_id),
    rev = Number(fields.environment_revision);
  if (!Number.isSafeInteger(id) || id <= 0 || fields.environment_revision === undefined || !Number.isSafeInteger(rev) || rev < 0) return "请选择客户的具体ED环境";
  return "";
}
export function versionSelectionError(fields: Record<string, string>, state: VersionsState, retained: Record<string, string> = {}, historical = false) {
  if (state.loading) return "版本列表加载中，请稍后提交";
  if (state.error) return "版本列表加载失败，请重试后提交";
  for (const key of ["current_version", "target_version"]) {
    const value = (fields[key] || "").trim();
    const label = key === "current_version" ? "当前版本" : "目标版本";
    if (!value) return `请选择${label}`;
    if (value === retained[key]?.trim()) continue;
    const v = state.items.find((x) => x.version === value);
    if (!v) return `${label}未登记，请先在版本管理中登记`;
    if (key === "target_version" && !v.enabled && !historical) return "目标版本已停用，请选择启用的版本";
  }
  return "";
}

/* ---------- 时间 ---------- */

/** datetime-local 输入框和后台 ISO 时间互转（按浏览器本地时区，和旧系统一样） */
export function toDatetimeLocal(value?: string | null) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function toIsoString(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}
const bjLocal = (iso: string) => fmtDateTime(iso).replace(" ", "T");
/** 完成时间按北京时间更正 */
export function completionTimeISO(value: string) {
  value = value.replace(/\.0+$/, "");
  if (!/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) return "";
  const normalized = value.length === 16 ? `${value}:00` : value;
  const iso = `${normalized}+08:00`;
  return Number.isFinite(Date.parse(iso)) && bjLocal(iso) === normalized ? iso : "";
}
/** 只改日期，保留原来的时分秒；改成今天且原时刻还没到时用现在，免得完成时间落在将来 */
export function completionTimeForDate(date: string, original: string, now = Date.now()) {
  if (!date) return "";
  if (date === original.slice(0, 10)) return original;
  const current = bjLocal(new Date(now).toISOString());
  const originalTime = completionTimeISO(original) ? original.slice(11, 19) : "00:00:00";
  const time = date === current.slice(0, 10) && originalTime > current.slice(11) ? current.slice(11) : originalTime;
  const value = `${date}T${time}`;
  return completionTimeISO(value) ? value : "";
}

/* ---------- 编辑任务 ---------- */

export interface TaskFormValues {
  title: string;
  description: string;
  task_type: string;
  priority: string;
  assignee: string;
  customer_name: string;
  product_type: string;
  environment: string;
  due_at: string;
  due_change_reason?: string;
  /** 留空表示不修改 */
  actual_hours: string;
  type_fields: Record<string, string>;
  completed_at?: string;
  original_completed_at?: string;
  outcome_note?: string;
  outcome_url?: string;
  customer_complaint?: boolean;
  complaint_note?: string;
  governance_id?: number;
  original_governance_id?: number;
}

function typeFieldsForForm(code: string, raw: Record<string, string>) {
  const out: Record<string, string> = { ...raw };
  for (const spec of typeFieldSpecs(code)) out[spec.key] = spec.type === "datetime-local" ? toDatetimeLocal(raw[spec.key] || "") : raw[spec.key] || "";
  return out;
}
function typeFieldsForSubmit(code: string, values: Record<string, string>) {
  const out: Record<string, string> = { ...values };
  for (const spec of typeFieldSpecs(code)) {
    const v = (values[spec.key] || "").trim();
    if (!v) delete out[spec.key];
    else if (spec.type === "datetime-local") {
      const iso = toIsoString(v);
      if (iso) out[spec.key] = iso;
    } else out[spec.key] = v;
  }
  return out;
}

export function taskToForm(t: WorkTask, code: string): TaskFormValues {
  const completed = t.status === "completed";
  const completedAt = completed && t.completed_at ? bjLocal(t.completed_at) : "";
  return {
    title: t.title || "",
    description: t.description || "",
    task_type: t.task_type || "",
    priority: t.priority || "P3",
    assignee: t.assignee || "",
    customer_name: t.customer_name || "",
    // 历史取值（数开平台、NDH、知数…）归到现在的两档，免得下拉落空
    product_type: canonicalProduct(t.product_type || "") || "ED平台",
    environment: t.environment || "",
    due_at: toDatetimeLocal(t.due_at),
    // 0 小时算没填，留空（不干扰「留空 = 不修改」）
    actual_hours: t.actual_hours || (completed && t.actual_hours === 0) ? String(t.actual_hours) : "",
    type_fields: typeFieldsForForm(code, t.type_fields || {}),
    ...(completed
      ? {
          completed_at: completedAt,
          original_completed_at: completedAt,
          outcome_note: t.outcome_note || "",
          outcome_url: t.outcome_url || "",
          customer_complaint: Boolean(t.management?.customer_complaint),
          complaint_note: t.management?.complaint_note || "",
          ...(t.governance_id ? { governance_id: t.governance_id, original_governance_id: t.governance_id } : {}),
        }
      : {}),
  };
}

export function parseActualHours(raw: string): number | null {
  const v = (raw || "").trim();
  if (v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
export const isActualHoursValid = (raw: string) => (raw || "").trim() === "" || parseActualHours(raw) !== null;

/** 所有字段都显式提交：旧系统后台按「有没有这个字段」区分保留和清空，清空截止时间要提交 null */
export function buildTaskBody(v: TaskFormValues, code: string) {
  const dueAt = v.due_at ? toIsoString(v.due_at) : "";
  const hours = parseActualHours(v.actual_hours);
  return {
    title: v.title.trim(),
    description: v.description.trim(),
    task_type: v.task_type,
    priority: v.priority,
    assignee: v.assignee.trim(),
    customer_name: v.customer_name.trim(),
    product_type: v.product_type.trim(),
    environment: v.environment.trim(),
    type_fields: typeFieldsForSubmit(code, v.type_fields),
    due_at: dueAt || null,
    ...(v.due_change_reason?.trim() ? { due_change_reason: v.due_change_reason.trim() } : {}),
    ...(hours === null ? {} : { actual_hours: hours }),
    ...(v.completed_at !== undefined && v.completed_at !== v.original_completed_at ? { completed_at: completionTimeISO(v.completed_at) || null } : {}),
    ...(v.outcome_note !== undefined ? { outcome_note: v.outcome_note.trim() } : {}),
    ...(v.outcome_url !== undefined ? { outcome_url: v.outcome_url.trim() } : {}),
    ...(v.customer_complaint !== undefined ? { customer_complaint: v.customer_complaint, complaint_note: v.complaint_note?.trim() || "" } : {}),
    ...(v.product_type === "ED平台"
      ? v.governance_id
        ? v.original_governance_id === undefined || v.governance_id !== v.original_governance_id
          ? { governance_id: v.governance_id }
          : {}
        : v.original_governance_id
          ? { governance_id: 0 }
          : {}
      : v.original_governance_id
        ? { governance_id: 0 }
        : {}),
  };
}

/* ---------- 新建运维计划任务（批量） ---------- */

export interface PlanCommon {
  productType: string;
  customer: string;
  environment: string;
  assignee: string;
  priority: string;
}
export interface PlanRow {
  key: string;
  title: string;
  taskType: string;
  dueAt: string;
  description: string;
  typeFields: Record<string, string>;
  governanceId?: number;
}
let planSeq = 0;
export const emptyPlanRow = (): PlanRow => ({ key: `plan_${++planSeq}`, title: "", taskType: "", dueAt: "", description: "", typeFields: {} });
export const defaultPlanCommon = (): PlanCommon => ({ productType: "ED平台", customer: "", environment: "", assignee: "", priority: "P3" });

export function validatePlanRows(rows: PlanRow[], common: PlanCommon, types: WorkTaskType[]) {
  const errors: Record<string, string> = {};
  for (const row of rows) {
    let reason = "";
    if (!ENVIRONMENT_OPTIONS.includes(common.environment)) reason = "请选择任务环境";
    else if (!row.title.trim()) reason = "请填写任务标题";
    else if (!row.taskType || row.taskType === "日常任务" || !types.some((t) => t.name === row.taskType)) reason = "请选择任务类型";
    else if (!row.dueAt.trim()) reason = "请选择截止时间";
    else if (!toIsoString(row.dueAt)) reason = "截止时间格式无效";
    else reason = requiredTypeFieldsError(row.taskType, row.typeFields, typeCode(row.taskType, types));
    if (!reason && !common.customer.trim()) reason = "请选择或填写关联客户";
    if (reason) errors[row.key] = reason;
  }
  return errors;
}
export function buildPlanBatch(common: PlanCommon, rows: PlanRow[], types: WorkTaskType[]) {
  return {
    items: rows.map((row) => {
      const code = typeCode(row.taskType, types);
      const dueAt = toIsoString(row.dueAt);
      return {
        title: row.title.trim(),
        description: row.description.trim(),
        task_type: row.taskType,
        priority: common.priority,
        assignee: common.assignee.trim(),
        customer_name: common.customer.trim(),
        product_type: common.productType.trim(),
        environment: common.environment.trim(),
        type_fields: typeFieldsForSubmit(code, row.typeFields),
        due_at: dueAt || null,
        // 关联治理和日常填报同口径：只有 ED平台提交，没选就不带
        ...(common.productType === "ED平台" && row.governanceId ? { governance_id: row.governanceId } : {}),
      };
    }),
  };
}
export function restorePlanDraft(value: unknown): { common: PlanCommon; rows: PlanRow[] } | null {
  if (!value || typeof value !== "object") return null;
  const d = value as { version?: unknown; common?: PlanCommon; rows?: PlanRow[] };
  if (d.version !== 1 || !d.common || !Array.isArray(d.rows) || d.rows.length < 1 || d.rows.length > 50) return null;
  if (!(["productType", "customer", "environment", "assignee", "priority"] as const).every((k) => typeof d.common?.[k] === "string")) return null;
  const okRow = (r: PlanRow) =>
    r &&
    [r.title, r.taskType, r.dueAt, r.description].every((x) => typeof x === "string") &&
    (r.governanceId === undefined || (typeof r.governanceId === "number" && Number.isFinite(r.governanceId))) &&
    r.typeFields &&
    typeof r.typeFields === "object" &&
    Object.values(r.typeFields).every((x) => typeof x === "string");
  if (!d.rows.every(okRow)) return null;
  return { common: { ...d.common }, rows: d.rows.map((r) => ({ ...r, key: emptyPlanRow().key, typeFields: { ...r.typeFields } })) };
}

/* ---------- 日常任务填报 ---------- */

export interface ReportRow {
  key: string;
  completedDate: string;
  title: string;
  hours: string;
  taskType: string;
  typeFields: Record<string, string>;
  customerName: string;
  environment: string;
  outcomeNote: string;
  outcomeUrl: string;
  governanceId?: number;
}
export interface ReportCommon {
  completedDate: string;
  productType: string;
}
let reportSeq = 0;
export function emptyReportRow(seed?: Partial<Pick<ReportRow, "completedDate" | "customerName" | "environment">>): ReportRow {
  return {
    key: `row_${++reportSeq}`,
    completedDate: seed?.completedDate ?? todayBJ(),
    title: "",
    hours: "",
    taskType: "",
    typeFields: {},
    customerName: seed?.customerName || "",
    environment: seed?.environment || "",
    outcomeNote: "",
    outcomeUrl: "",
  };
}
/** 只认日历日期，不猜 Excel 序号；认不出的原样留着给逐行校验 */
export function normalizeReportDate(raw: string) {
  const text = raw.trim();
  const m = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(text);
  if (!m) return text;
  const y = Number(m[1]),
    mo = Number(m[3]),
    d = Number(m[4]);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1000 || date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return text;
  return `${m[1]}-${m[3].padStart(2, "0")}-${m[4].padStart(2, "0")}`;
}
/** 「生产」「生产环境」「prod」都认成标准环境；认不出返回空 */
export function matchEnvironment(raw: string) {
  const v = (raw || "").trim();
  if (!v) return "";
  const exact = ENVIRONMENT_OPTIONS.find((x) => x === v);
  if (exact) return exact;
  const up = v.toUpperCase();
  const kw = ENVIRONMENT_OPTIONS.find((x) => x.toUpperCase().startsWith(up) || up.startsWith(x.slice(0, 2).toUpperCase()));
  if (kw) return kw;
  if (up === "PROD" || up === "PRODUCTION") return "生产环境";
  if (up === "TEST" || up === "UAT") return "测试环境";
  return "";
}
/** 「2」「2.5」「2h」「2 小时」「1,5」都认 */
export function parseHours(raw: string): number | null {
  const s = (raw || "").replace(/[hH]$/, "").replace(/小时$/, "").replace(/\s+/g, "").replace(/,/g, ".");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
export const totalReportHours = (rows: ReportRow[]) =>
  rows.reduce((sum, r) => {
    const h = parseHours(r.hours);
    return h && h > 0 ? sum + h : sum;
  }, 0);
export const formatHours = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

export function validateReportRows(rows: ReportRow[], today: string, allowedTypes: string[]) {
  const errors: Record<string, string> = {};
  for (const r of rows) {
    const e = (() => {
      if (!r.completedDate) return "请选择完成日期";
      if (
        !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(r.completedDate) ||
        normalizeReportDate(r.completedDate) !== r.completedDate ||
        Number.isNaN(Date.parse(`${r.completedDate}T00:00:00Z`)) ||
        new Date(`${r.completedDate}T00:00:00Z`).toISOString().slice(0, 10) !== r.completedDate
      )
        return "完成日期格式无效，请填写 YYYY-MM-DD";
      if (r.completedDate > today) return "完成日期不得晚于今天";
      if (!r.title.trim()) return "标题不能为空";
      if (!r.outcomeNote.trim()) return "具体内容不能为空";
      const h = parseHours(r.hours);
      if (h === null) return "工时必须填写数字";
      if (h <= 0) return "工时必须大于 0";
      if (!matchEnvironment(r.environment)) return "请选择任务环境";
      if (!r.taskType.trim()) return "请选择任务类型";
      if (r.taskType.trim() === "日常任务" || !allowedTypes.includes(r.taskType.trim())) return "任务类型已不可选，请重新选择";
      return requiredTypeFieldsError(r.taskType, r.typeFields) || (!r.customerName.trim() ? "请选择或填写关联客户" : "");
    })();
    if (e) errors[r.key] = e;
  }
  return errors;
}
export function buildReportPayload(common: ReportCommon, rows: ReportRow[]) {
  return {
    product_type: common.productType,
    items: rows.map((r) => ({
      completed_date: r.completedDate,
      title: r.title.trim(),
      actual_hours: parseHours(r.hours) ?? 0,
      task_type: r.taskType.trim(),
      type_fields: r.typeFields,
      customer_name: r.customerName.trim(),
      environment: matchEnvironment(r.environment),
      outcome_note: r.outcomeNote.trim(),
      outcome_url: r.outcomeUrl.trim(),
      ...(r.governanceId ? { governance_id: r.governanceId } : {}),
    })),
  };
}
/** 成功的行拿掉，没通过的留在表里改了再交 */
export function applyReportResult(rows: ReportRow[], result: { created: number; failed: number; items: { row: number; ok: boolean }[] }) {
  const failedRows = new Set((result.items || []).filter((i) => !i.ok).map((i) => i.row));
  const kept = rows.filter((_, i) => failedRows.has(i + 1));
  const failed = result.failed || failedRows.size;
  const parts: string[] = [];
  if (result.created > 0) parts.push(`已补录 ${result.created} 条`);
  if (failed > 0) parts.push(`${failed} 行未通过校验，请修正后重提`);
  return { rows: kept, message: parts.join("；") || "没有可提交的行" };
}
/** Excel 复制出来的是制表符分隔，单元格里可能有带引号的换行 */
export function parseReportPaste(text: string, defaultDate: string): ReportRow[] {
  const records: string[][] = [];
  let record: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && (quoted || cell === "")) {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === "\t" || c === "\n" || c === "\r")) {
      record.push(cell);
      cell = "";
      if (c !== "\t") {
        if (record.some((v) => v.trim())) records.push(record);
        record = [];
        if (c === "\r" && text[i + 1] === "\n") i++;
      }
    } else cell += c;
  }
  if (quoted) throw new Error("粘贴内容的引号未闭合，请检查单元格内容");
  record.push(cell);
  if (record.some((v) => v.trim())) records.push(record);
  const aliases: Record<string, keyof ReportRow> = {
    完成日期: "completedDate",
    日期: "completedDate",
    completed_date: "completedDate",
    客户: "customerName",
    客户名称: "customerName",
    环境: "environment",
    任务类型: "taskType",
    类型: "taskType",
    标题: "title",
    任务标题: "title",
    具体内容: "outcomeNote",
    内容: "outcomeNote",
    工时: "hours",
    "工时（小时）": "hours",
    产出链接: "outcomeUrl",
    链接: "outcomeUrl",
  };
  const fixed: (keyof ReportRow)[] = ["customerName", "environment", "taskType", "title", "outcomeNote", "hours", "outcomeUrl"];
  const first = records[0] || [];
  const header = first.some((v) => ["标题", "任务标题"].includes(v.trim())) && first.every((v) => aliases[v.trim()]);
  const dated = !header && first.length === 8;
  const fields: (keyof ReportRow)[] = header ? first.map((v) => aliases[v.trim()]) : dated ? ["completedDate", ...fixed] : fixed;
  if (header) records.shift();
  return records.map((cells) => {
    if (cells.length > fields.length || (!header && dated && cells.length !== 8)) throw new Error("粘贴列数超过支持范围，请按提示的列顺序复制");
    const row = emptyReportRow({ completedDate: defaultDate });
    cells.forEach((v, i) => {
      if (fields[i]) (row as unknown as Record<string, unknown>)[fields[i]] = v.trim();
    });
    if (fields.includes("completedDate")) row.completedDate = normalizeReportDate(cells[fields.indexOf("completedDate")] || "");
    row.environment = matchEnvironment(row.environment) || row.environment;
    return row;
  });
}
export function restoreReportDraft(raw: unknown): { common: ReportCommon; rows: ReportRow[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as { version?: unknown; common?: ReportCommon; rows?: ReportRow[] };
  if ((d.version !== 1 && d.version !== 2) || !d.common || typeof d.common.completedDate !== "string" || typeof d.common.productType !== "string") return null;
  if (!Array.isArray(d.rows) || d.rows.length < 1 || d.rows.length > 50) return null;
  const keys = ["title", "hours", "taskType", "customerName", "environment", "outcomeNote", "outcomeUrl"] as const;
  const okRow = (r: ReportRow) =>
    r &&
    (d.version === 1 || typeof r.completedDate === "string") &&
    keys.every((k) => typeof r[k] === "string") &&
    r.typeFields &&
    typeof r.typeFields === "object" &&
    Object.values(r.typeFields).every((v) => typeof v === "string");
  if (!d.rows.every(okRow)) return null;
  const common = d.common;
  return {
    common,
    rows: d.rows.map((r) => ({ ...r, completedDate: d.version === 1 ? common.completedDate : r.completedDate, typeFields: { ...r.typeFields }, key: emptyReportRow().key })),
  };
}

/* ---------- 列表和详情里的操作：按状态决定有哪些 ---------- */

export type ActionKey = "claim" | "complete" | "block" | "unblock" | "edit" | "transfer" | "copy" | "delete";
export interface RowAction {
  key: ActionKey;
  label: string;
  danger?: boolean;
}
export function rowActions(t: WorkTask, canEdit: boolean, canDelete: boolean): RowAction[] {
  const a: RowAction[] = [];
  if (t.status === "published" && !t.assignee) a.push({ key: "claim", label: "认领" });
  if (t.status === "in_progress") a.push({ key: "complete", label: "完成" });
  if (t.status !== "completed" && t.status !== "blocked") a.push({ key: "block", label: "阻塞" });
  if (t.status === "blocked") a.push({ key: "unblock", label: "解除阻塞" });
  if (canEdit) {
    a.push({ key: "edit", label: "编辑" });
    // 已完成的不再转派（旧系统后台同样拒绝）
    if (t.status !== "completed") a.push({ key: "transfer", label: "转派" });
  }
  a.push({ key: "copy", label: "复制任务" });
  if (canDelete) a.push({ key: "delete", label: "删除", danger: true });
  return a;
}
export const PRIMARY_ACTIONS: ActionKey[] = ["claim", "complete", "unblock"];
