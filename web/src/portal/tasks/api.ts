// 售后任务（旧系统的发布中心、认领中心、我的任务）：接口、字段说明、权限和表单规则，规则和旧系统一致
import { fetchPortalMe, fmtDate, isTaskManager, portalGet, portalSend, todayBJ, type PortalUser } from "../api";

export type TaskStatus = "published" | "in_progress" | "blocked" | "completed";
export type TaskCategory = "customer_service" | "value_added";

export interface Task {
  id: number;
  /** 改任务时要原样带回，别人先改过就会提示刷新 */
  edit_version: string;
  title: string;
  description: string;
  category: TaskCategory | string;
  /** 逗号分隔，如「有数BI,知数」 */
  product_type: string;
  status: TaskStatus | string;
  /** 运维 / 技术支持 */
  task_role: string;
  executor: string;
  assignee: string;
  customer_name: string;
  /** 售前 / 非售前 */
  customer_stage: string;
  actual_amount: number;
  shared_months: number;
  score: number;
  project_name: string;
  /** 逗号分隔的 FPM 项目编号 */
  project_no: string;
  due_at: string | null;
  created_by_id: number;
  created_by: string;
  /** 完成时写的说明 */
  audit_comment: string;
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
}

export interface TaskLog {
  id: number;
  task_id: number;
  /** claim / transfer / complete / block / unblock */
  action: string;
  operator: string;
  /** 转派时是新负责人，阻塞时是原因，完成时是说明 */
  note: string;
  created_at: string;
}

export interface TaskPage {
  items: Task[];
  total: number;
}

export const STATUS_LABEL: Record<string, string> = {
  published: "待认领",
  in_progress: "进行中",
  blocked: "阻塞",
  completed: "已完成",
};
export const CATEGORY_LABEL: Record<string, string> = { customer_service: "客户服务", value_added: "增值服务" };
export const ROLES = ["技术支持", "运维"];
export const STAGES = ["售前", "非售前"];

export const listTasks = (params: Record<string, string | number | undefined>) => portalGet<TaskPage>("ops/tasks", params);
export const fetchTask = (id: number) => portalGet<Task>(`ops/tasks/${id}`);
export const fetchTaskLogs = (id: number) => portalGet<TaskLog[]>(`ops/tasks/${id}/logs`);
export const claimTask = (id: number) => portalSend<string>("PUT", `ops/tasks/${id}/claim`);
export const transferTask = (id: number, executor: string) => portalSend<string>("PUT", `ops/tasks/${id}/transfer`, { executor });
export const completeTask = (id: number, completedAt: string, note: string) =>
  portalSend<string>("PUT", `ops/tasks/${id}/complete`, { completed_at: completedAt, submit_note: note });
export const blockTask = (id: number, reason: string) => portalSend<string>("POST", `ops/tasks/${id}/block`, { reason });
export const unblockTask = (id: number) => portalSend<string>("POST", `ops/tasks/${id}/unblock`);
export const createTasks = (body: Record<string, unknown>) => portalSend<Task & { items: Task[] }>("POST", "ops/tasks", body);
export const updateTask = (id: number, body: Record<string, unknown>) => portalSend<Task>("PUT", `ops/tasks/${id}`, body);
export const deleteTask = (id: number) => portalSend<string>("DELETE", `ops/tasks/${id}`);

/** 发布表单要用的客户（客户标签）、FPM 项目、产品线 */
export interface CustomerTag {
  id: number;
  name: string;
  group: string;
}
export interface ProjectRelation {
  id: number;
  project_no_oa: string;
  simple_name: string;
  project_name: string;
  product_lines: string;
  sign_type: string;
}
export const fetchCustomerTags = () => portalGet<CustomerTag[]>("customers/tags");
export const fetchProjects = () =>
  portalGet<{ items: ProjectRelation[] }>("customers/project-tags-related", { page: 1, page_size: 500 }).then((d) => d?.items ?? []);
/** 产品线以旧系统的字典为准；没有权限看字典时用这两组 */
let productLines: Promise<string[]> | null = null;
export const fetchProductLines = () =>
  (productLines ??= portalGet<{ code_type: string; code_name: string }[]>("customers/maintenance-dynamics/codes")
    .then((codes) => {
      const names = [...new Set((codes ?? []).filter((c) => c.code_type === "1003").map((c) => c.code_name.trim()).filter(Boolean))];
      return names.length ? sortProducts(names) : [...PRODUCT_BI, ...PRODUCT_PLATFORM];
    })
    .catch(() => [...PRODUCT_BI, ...PRODUCT_PLATFORM]));

/* ---------- 产品：多选只能在同一组里选 ---------- */
export const PRODUCT_BI = ["有数BI", "知数", "指标平台", "ChatBI"];
export const PRODUCT_PLATFORM = ["数开平台", "NDH", "实时计算", "数据服务", "标签画像"];
const ORDER = [...PRODUCT_BI, ...PRODUCT_PLATFORM];
const sortProducts = (xs: string[]) =>
  [...xs].sort((a, b) => (ORDER.indexOf(a) < 0 ? 99 : ORDER.indexOf(a)) - (ORDER.indexOf(b) < 0 ? 99 : ORDER.indexOf(b)));

export const splitList = (v?: string | null) => [
  ...new Set(
    String(v ?? "")
      .replace(/[，、/／|;；\n\t]/g, ",")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => (x.toUpperCase() === "BI" ? "有数BI" : x.toUpperCase() === "CHATBI" ? "ChatBI" : x)),
  ),
];
const groupOf = (p: string) => (PRODUCT_BI.includes(p) ? "bi" : PRODUCT_PLATFORM.includes(p) ? "platform" : `other:${p}`);
/** 已选了 selected，还能不能再选 p */
export const productSelectable = (selected: string[], p: string) =>
  selected.length === 0 || selected.includes(p) || (groupOf(p) === groupOf(selected[0]) && !groupOf(p).startsWith("other"));
export const joinProducts = (xs: string[]) => sortProducts(xs).join(",");

/* ---------- 预期结束：售前默认一个月，非售前默认一年 ---------- */
export function defaultDue(stage: string, from = todayBJ()): string {
  if (stage !== "售前" && stage !== "非售前") return "";
  const [y, m, d] = from.split("-").map(Number);
  const total = y * 12 + (m - 1) + (stage === "售前" ? 1 : 12);
  const ty = Math.floor(total / 12);
  const tm = (total % 12) + 1;
  const last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  return `${ty}-${String(tm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
/** 旧系统按北京时间当天 23:59:59 截止 */
export const dueToISO = (date: string) => (date ? `${date}T23:59:59+08:00` : "");

/* ---------- 谁能做什么（和旧系统前后端的判断一致） ---------- */
const same = (a?: string | null, b?: string | null) => !!a?.trim() && a.trim() === (b ?? "").trim();

export function can(task: Task, me: PortalUser | null) {
  const manager = isTaskManager(me);
  const name = me?.name ?? "";
  const status = task.status;
  const designated = (task.assignee || task.executor || "").trim();
  const done = status === "completed" || !!task.completed_at;
  const mine = same(task.assignee, name) || same(task.executor, name);
  const creator = (!!me && task.created_by_id > 0 && task.created_by_id === me.id) || same(task.created_by, name);
  return {
    manager,
    claim: status === "published" && (designated ? designated === name.trim() || manager : true),
    transfer: done
      ? false
      : !designated && status === "published"
        ? manager
        : status === "in_progress"
          ? same(designated, name) || manager
          : !!designated && (same(designated, name) || manager),
    complete: task.category === "value_added" && !done && status === "in_progress" && (same(task.assignee, name) || manager),
    block: !done && status !== "blocked" && (manager || mine || creator),
    unblock: status === "blocked" && (manager || mine || creator),
    edit: manager,
    remove: manager,
  };
}

/** 客户服务任务没有「完成」：到预期结束日就自然结束 */
export const serviceEnded = (t: Task, today: string) =>
  t.category === "customer_service" && t.status !== "completed" && !!t.due_at && fmtDate(t.due_at) < today;

/** 已结束：完成了，或者客户服务到期了 */
export const isClosed = (t: Task, today: string) => t.status === "completed" || !!t.completed_at || serviceEnded(t, today);

/** 导航上的数字：指给我、还没认领的任务 */
export const fetchTaskBadge = () =>
  fetchPortalMe().then((me) =>
    listTasks({ scope: "mine", status: "published", page: 1, page_size: 200 }).then(
      (d) => (d.items ?? []).filter((t) => (t.assignee || t.executor).trim() === me.name.trim()).length,
    ),
  );
