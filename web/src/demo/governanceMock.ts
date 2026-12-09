// 演示模式：运维治理（治理事项、阻塞历史）的虚构数据。执行进度、状态、统计照旧系统 ops_governance 的口径简化着算；
// 计划任务、关联工单、阻塞记录都用 ED运维任务（edMock）里的任务
import { MockHttpError } from "./httpError";
import { edAddGovTask, edBlockLogs, edCustomers, edEnvironmentsOf, edTask, edTasksWhere, type EdMe } from "./edMock";

type Row = Record<string, any>;

const BJ = 8 * 3600_000;
const ok = (data: unknown) => ({ data, error: null });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fail = (status: number, msg: string): never => {
  throw new MockHttpError(status, msg);
};
const at = (days: number, hm: string) => {
  const d = new Date(Date.now() + BJ);
  d.setUTCDate(d.getUTCDate() + days);
  return new Date(`${d.toISOString().slice(0, 10)}T${hm}:00+08:00`).toISOString();
};
const bjDate = (iso: string) => new Date(Date.parse(iso) + BJ).toISOString().slice(0, 10);
const names = (v: unknown) =>
  String(v || "")
    .split(/[、,，;；]/)
    .map((s) => s.trim())
    .filter(Boolean);
const hasName = (v: unknown, name: string) => Boolean(name) && names(v).includes(name);
const isAdmin = (me: EdMe) => me.role.split(",").some((r) => ["super_admin", "ops_admin", "task_center_admin"].includes(r.trim()));
const ENV_TYPES = ["生产环境", "测试环境", "仿真环境", "POC环境"];

/* ---------- 可选客户：数开平台、已分配运维 ---------- */
const OWNERS = ["胡耀民", "林涛", "李四"];
function customers(): Row[] {
  return edCustomers().map(([name, id], i) => ({ customer_env_id: 100 + id, customer_name: name, product_type: "数开平台", owner: OWNERS[i % OWNERS.length] }));
}
const customerOf = (name: string) => customers().find((c) => c.customer_name === name)!;
const customerTarget = (c: Row, extra: Row = {}): Row => ({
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
  manual_results: [],
  ...extra,
});
const envTarget = (c: Row, e: Row, extra: Row = {}): Row => ({
  key: `env:${c.customer_env_id}:${e.instance_id}`,
  parent_customer_key: `customer:${c.customer_env_id}`,
  kind: "environment",
  customer_env_id: c.customer_env_id,
  instance_id: e.instance_id,
  customer_name: c.customer_name,
  environment: e.environment,
  name: e.name,
  owner: c.owner,
  excluded: false,
  exclusion_reason: "",
  task_ids: [],
  manual_results: [],
  ...extra,
});
const envOf = (customer: string, environment: string) => edEnvironmentsOf(customer).find((e) => e.environment === environment) ?? { instance_id: 399, environment, name: environment };
const govTaskIds = (id: number) => edTasksWhere((t) => t.governance_id === id).map((t) => t.id);

/* ---------- 治理事项 ---------- */
let recs: Row[] = [];
let seq = 44;
function seed() {
  if (recs.length) return;
  const base = { revision: 3, task_type: "", cause: "", validation: "", result: "", closed_at: null, closed_by: "", requests: [] as string[] };
  const sampleTask = edTasksWhere((t) => t.title.endsWith("调度任务大面积延迟排查"))[0];
  recs = [
    {
      ...base,
      id: 41,
      title: "HDFS 小文件治理",
      kind: "public",
      problem: "多个客户 HDFS 小文件数量超过 5000 万，NameNode 内存吃紧，重启要 40 分钟以上。",
      measure: "按环境排查小文件来源，合并 Hive 小分区并开启自动合并；NameNode 堆内存按文件数调到推荐值。",
      owner: "胡耀民",
      created_by: "胡耀民",
      due_at: at(12, "18:00"),
      sources: [{ issue: "HDFS 小文件过多导致 NameNode 重启慢", confirmation: "近两个月 3 个客户出现同类问题，团队分析里排在高频问题第一位。" }],
      targets: [
        customerTarget(customerOf("示例青岚科技")),
        envTarget(customerOf("示例远帆能源"), envOf("示例远帆能源", "测试环境"), { task_ids: govTaskIds(41) }),
        envTarget(customerOf("示例星河制造"), envOf("示例星河制造", "生产环境"), {
          manual_results: [{ environment: "生产环境", owner: "胡耀民", hours: 2.5, result: "合并 312 个 Hive 小分区，小文件数从 6200 万降到 2100 万，NameNode 重启缩短到 12 分钟。", completed_at: at(-3, "17:20") }],
        }),
        customerTarget(customerOf("示例山川零售")),
        customerTarget(customerOf("示例海岳汽车"), { excluded: true, exclusion_reason: "客户只用 Kudu 存储，没有 HDFS 小文件问题。" }),
      ],
      logs: [
        { at: at(-10, "10:20"), operator: "胡耀民", action: "新建治理事项" },
        { at: at(-8, "15:00"), operator: "林涛", action: "确认 示例远帆能源 的 1 个具体环境并创建执行计划；本次只处理测试环境，生产环境等下月窗口。" },
        { at: at(-6, "11:10"), operator: "胡耀民", action: "确认客户不适用：示例海岳汽车；客户只用 Kudu 存储，没有 HDFS 小文件问题。" },
        { at: at(-3, "17:20"), operator: "胡耀民", action: "直接登记完成结果：示例星河制造 · 生产环境" },
      ],
    },
    {
      ...base,
      id: 42,
      title: "调度任务告警阈值统一",
      kind: "efficiency",
      task_type: "问题排查",
      problem: "调度延迟排查每次都要人工比对各客户的告警阈值，单次 2 到 3 小时。",
      measure: "整理统一的调度告警阈值模板，排查时先按模板核对，差异一目了然。",
      cause: "各客户的告警阈值是历次变更时手工改的，没有记录；排查时只能逐台登录比对配置。",
      validation: "选取后续 3 次同类调度延迟排查，比较单次耗时能否降到 1 小时以内。",
      owner: "林涛",
      created_by: "林涛",
      due_at: at(20, "18:00"),
      sources: sampleTask ? [{ task_id: sampleTask.id }] : [],
      targets: [{ key: "common:alarm-template", kind: "common", customer_env_id: 0, instance_id: 0, customer_name: "", environment: "", name: "调度告警阈值模板", owner: "林涛", excluded: false, exclusion_reason: "", task_ids: [], manual_results: [] }],
      logs: [{ at: at(-2, "16:40"), operator: "林涛", action: "新建治理事项" }],
    },
    {
      ...base,
      id: 43,
      title: "生产环境证书到期巡检",
      kind: "public",
      problem: "示例白露数据的 HTTPS 证书过期导致门户打不开，排查时发现其他客户也有证书快到期。",
      measure: "统一巡检各客户生产环境证书有效期，30 天内到期的提前更新，并登记到期时间。",
      owner: "李四",
      created_by: "李四",
      due_at: at(5, "18:00"),
      sources: [],
      targets: [
        envTarget(customerOf("示例白露数据"), envOf("示例白露数据", "生产环境"), { task_ids: govTaskIds(43) }),
        customerTarget(customerOf("示例山川零售"), { excluded: true, exclusion_reason: "证书由客户自己的运维统一管理，不在本次范围。" }),
        customerTarget(customerOf("示例晨光医药")),
        customerTarget(customerOf("示例云岭农业")),
      ],
      logs: [
        { at: at(-4, "09:40"), operator: "李四", action: "新建治理事项" },
        { at: at(-3, "10:00"), operator: "李四", action: "确认 示例白露数据 的 1 个具体环境并创建执行计划；" },
      ],
    },
    {
      ...base,
      id: 44,
      revision: 6,
      title: "Kafka 磁盘水位告警补齐",
      kind: "public",
      problem: "Kafka 磁盘写满导致消费中断，事后发现部分客户没有配磁盘水位告警。",
      measure: "为各客户 Kafka 补齐 80% 和 90% 两级磁盘水位告警，并做一次告警演练。",
      owner: "胡耀民",
      created_by: "胡耀民",
      due_at: at(-5, "18:00"),
      sources: [],
      targets: [
        envTarget(customerOf("示例星河制造"), envOf("示例星河制造", "测试环境"), {
          manual_results: [{ environment: "测试环境", owner: "胡耀民", hours: 1, result: "补齐两级告警，演练时 3 分钟内收到通知。", completed_at: at(-7, "16:00") }],
        }),
        envTarget(customerOf("示例青岚科技"), envOf("示例青岚科技", "生产环境"), {
          owner: "林涛",
          manual_results: [{ environment: "生产环境", owner: "林涛", hours: 1.5, result: "补齐两级告警，并把告警接到客户值班群。", completed_at: at(-6, "15:30") }],
        }),
      ],
      result: "两家客户的 Kafka 都已补齐两级磁盘告警，演练通过；新客户上线清单里加了这一项。",
      closed_at: at(-4, "18:30"),
      closed_by: "胡耀民",
      logs: [
        { at: at(-12, "10:00"), operator: "胡耀民", action: "新建治理事项" },
        { at: at(-7, "16:00"), operator: "胡耀民", action: "直接登记完成结果：示例星河制造 · 测试环境" },
        { at: at(-6, "15:30"), operator: "林涛", action: "直接登记完成结果：示例青岚科技 · 生产环境" },
        { at: at(-4, "18:30"), operator: "胡耀民", action: "人工确认关闭治理" },
      ],
    },
  ];
}

const canEdit = (g: Row, me: EdMe) => isAdmin(me) || g.created_by === me.name || hasName(g.owner, me.name);
const canArrange = (g: Row, t: Row, me: EdMe) => canEdit(g, me) || hasName(t.owner, me.name);
const taskMatches = (task: Row, t: Row) =>
  task.product_type === "ED平台" && (t.kind === "common" || (task.customer_name === t.customer_name && (t.kind === "customer" || task.environment === t.environment)));

/** 详情：执行项状态、工时、执行明细、客户统计和整体状态，和旧系统一样算 */
function view(g: Row, me: EdMe): Row {
  const v: Row = { ...clone(g), status: "in_progress", target_details: [], executions: [], can_edit: canEdit(g, me) };
  delete v.requests;
  delete v.created_by;
  v.source_tasks = (g.sources || []).filter((s: Row) => s.task_id).flatMap((s: Row) => edTask(s.task_id) ?? []);
  Object.assign(v, { customer_count: 0, completed_customers: 0, environment_count: 0, completed_environments: 0, common_count: 0, completed_common: 0, excluded_count: 0, hours: 0 });
  const seen = new Set<number>();
  let applicable = 0,
    completed = 0,
    blocked = false;
  for (const t of g.targets as Row[]) {
    const row: Row = { ...clone(t), status: "pending", warning: "", hours: 0, tasks: [] };
    delete row.manual_results;
    if (t.excluded) {
      row.status = "excluded";
      v.excluded_count++;
      v.target_details.push(row);
      continue;
    }
    applicable++;
    if (t.kind === "environment") v.environment_count++;
    else if (t.kind === "common") v.common_count++;
    let allDone = t.task_ids.length > 0 || t.manual_results.length > 0;
    for (const id of t.task_ids as number[]) {
      const task = edTask(id);
      if (!task) {
        row.warning = "执行任务已删除，请重新关联";
        allDone = false;
        continue;
      }
      row.tasks.push(task);
      if (!taskMatches(task, t)) {
        row.warning = "任务客户或环境已变更，请重新核对";
        allDone = false;
        continue;
      }
      row.hours += task.actual_hours;
      if (!seen.has(id)) {
        v.hours += task.actual_hours;
        v.executions.push({ target_key: t.key, customer_name: task.customer_name, environment: task.environment, owner: task.assignee, hours: task.actual_hours, status: task.status, task_id: task.id, title: task.title, completed_at: task.completed_at, result: task.outcome_note });
        seen.add(id);
      }
      if (task.status !== "completed") allDone = false;
      if (task.status === "blocked") row.status = "blocked";
    }
    for (const r of t.manual_results as Row[]) {
      if (row.tasks.some((task: Row) => taskMatches(task, t) && (t.kind === "common" || task.environment === r.environment))) continue;
      v.executions.push({ target_key: t.key, customer_name: t.customer_name, environment: r.environment, owner: r.owner, hours: r.hours, status: "completed", task_id: 0, title: t.name, completed_at: r.completed_at, result: r.result });
      row.hours += r.hours;
      v.hours += r.hours;
    }
    if (row.warning) {
      row.status = "blocked";
      allDone = false;
    } else if (allDone) row.status = "completed";
    else if (row.status !== "blocked" && (row.tasks.length || t.manual_results.length)) row.status = "in_progress";
    if (row.status === "blocked") blocked = true;
    if (row.status === "completed") {
      completed++;
      if (t.kind === "environment") v.completed_environments++;
      else if (t.kind === "common") v.completed_common++;
    }
    v.target_details.push(row);
  }
  const groups = new Map<string, Row[]>();
  for (const row of v.target_details as Row[]) {
    if (row.excluded) continue;
    const key = row.kind === "customer" ? row.key : row.parent_customer_key;
    if (key) groups.set(key, [...(groups.get(key) || []), row]);
  }
  v.customer_count = groups.size;
  v.completed_customers = [...groups.values()].filter((rows) => rows.every((r) => r.status === "completed")).length;
  v.hours = Math.round(v.hours * 100) / 100;
  if (blocked) v.status = "blocked";
  else if (completed === applicable && g.closed_at) v.status = "completed";
  return v;
}

const findRec = (id: number) => recs.find((g) => g.id === id) ?? fail(404, "治理事项不存在");
function checkRevision(g: Row, revision: unknown) {
  if (Number(revision) !== g.revision) fail(409, "治理事项已被他人更新，请刷新后重试");
}
function save(g: Row, me: EdMe, action: string) {
  g.revision++;
  g.logs.push({ at: new Date().toISOString(), operator: me.name, action });
}
const reopen = (g: Row) => Object.assign(g, { result: "", closed_at: null, closed_by: "" });

/** 新建、编辑：照旧系统的校验；编辑时同一执行项保留已关联的任务和直接登记的结果 */
function applyInput(d: Row, old: Row | null): Row {
  const title = String(d.title || "").trim(),
    problem = String(d.problem || "").trim(),
    measure = String(d.measure || "").trim(),
    owner = String(d.owner || "").trim();
  if (!title || !problem || !measure || !owner || !d.due_at) fail(400, "请填写标题、问题、治理措施、负责人和截止时间");
  const sources: Row[] = Array.isArray(d.sources) ? d.sources : [];
  if (sources.some((s) => s.issue && !String(s.confirmation || "").trim())) fail(400, "请填写高频问题确认依据");
  const targets: Row[] = Array.isArray(d.targets) ? d.targets : [];
  if (targets.length > 500) fail(400, "治理执行范围最多500项");
  if (targets.some((t) => (t.kind === "common" && !String(t.name || "").trim()) || (t.excluded && !String(t.exclusion_reason || "").trim()))) fail(400, "请填写成果名称或不适用原因");
  const before = new Map<string, Row>((old?.targets || []).map((t: Row) => [t.key, t]));
  for (const t of old?.targets || []) if (!targets.some((x) => x.key === t.key) && (t.task_ids.length || t.manual_results.length)) fail(400, "已有执行记录的执行项不能移除，可标记不适用");
  return {
    title,
    kind: d.kind === "efficiency" ? "efficiency" : "public",
    task_type: String(d.task_type || ""),
    cause: String(d.cause || "").trim(),
    validation: String(d.validation || "").trim(),
    problem,
    measure,
    owner,
    due_at: d.due_at,
    sources: clone(sources),
    targets: targets.map((t) => ({
      ...clone(t),
      owner: String(t.owner || "").trim(),
      excluded: Boolean(t.excluded),
      exclusion_reason: String(t.exclusion_reason || "").trim(),
      task_ids: before.get(t.key)?.task_ids || [],
      manual_results: before.get(t.key)?.manual_results || [],
    })),
  };
}

/** 关联已完成工单：先按客户、环境找已有执行项，找不到就按已分配运维的客户补一个 */
function linkTarget(g: Row, task: Row, me: EdMe): Row {
  if (!canEdit(g, me) && !isAdmin(me) && !hasName(task.assignee, me.name) && task.created_by_id !== me.id) fail(403, "forbidden");
  if ((g.sources || []).some((s: Row) => s.task_id === task.id)) fail(400, "来源工单不能同时作为执行工单");
  for (const t of g.targets as Row[]) {
    if (t.kind !== "common" && taskMatches(task, t)) {
      if (t.excluded) fail(400, "该客户已标记不适用，请先调整治理范围");
      if (!canArrange(g, t, me)) fail(403, "forbidden");
      return t;
    }
  }
  const c = customers().find((x) => x.customer_name === task.customer_name) ?? fail(400, "未找到该客户已分配运维的数开平台台账");
  if (!canEdit(g, me) && !hasName(c.owner, me.name)) fail(403, "forbidden");
  const t = customerTarget(c);
  g.targets.push(t);
  return t;
}

/* ---------- 阻塞历史：按任务的阻塞、解除、完成记录拼出每一次阻塞 ---------- */
function blockEvents(): Row[] {
  const events: Row[] = [];
  const open = new Map<number, Row>();
  const count = new Map<number, number>();
  for (const l of edBlockLogs()) {
    const cur = open.get(l.task_id);
    if (l.action === "block") {
      if (cur) continue;
      const n = (count.get(l.task_id) || 0) + 1;
      count.set(l.task_id, n);
      const e: Row = { id: `${l.task_id}:${n}`, task_id: l.task_id, reason: l.note || "", operator: l.operator || "", resolved_by: "", started_at: l.created_at, ended_at: null, status: "open", resolution: "", warning: "" };
      open.set(l.task_id, e);
      events.push(e);
    } else if (cur) {
      Object.assign(cur, { ended_at: l.created_at, status: "resolved", resolution: l.action === "complete" ? "complete" : "unblock", resolved_by: l.operator || "" });
      open.delete(l.task_id);
    }
  }
  const now = Date.now();
  return events.map((e) => {
    const t = edTask(e.task_id);
    const end = e.ended_at ? Date.parse(e.ended_at) : now;
    return {
      ...e,
      title: t?.title || `任务 #${e.task_id}`,
      customer_name: t?.customer_name || "",
      environment: t?.environment || "",
      assignee: t?.assignee || "",
      task_status: t?.status || "",
      task_deleted: !t,
      duration_hours: Math.round(((end - Date.parse(e.started_at)) / 3600_000) * 10) / 10,
    };
  });
}
function blockHistory(q: URLSearchParams): Row {
  const p = (k: string) => (q.get(k) || "").trim();
  const start = p("start"),
    end = p("end"),
    s = p("q").toLowerCase();
  if (start && end && start > end) fail(400, "开始日期不得晚于结束日期");
  const rows = blockEvents()
    .filter((e) => {
      const d = bjDate(e.started_at);
      if ((start && d < start) || (end && d > end)) return false;
      if (s && ![e.title, String(e.task_id), e.reason].some((v) => v.toLowerCase().includes(s))) return false;
      if (p("customer") && !e.customer_name.includes(p("customer"))) return false;
      if (p("assignee") && !e.assignee.includes(p("assignee"))) return false;
      return true;
    })
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  const summary = {
    events: rows.length,
    tasks: new Set(rows.map((e) => e.task_id)).size,
    resolved: rows.filter((e) => e.status === "resolved").length,
    open: rows.filter((e) => e.status === "open").length,
    unknown: 0,
    duration_hours: Math.round(rows.reduce((n, e) => n + e.duration_hours, 0) * 10) / 10,
  };
  const status = p("status");
  const shown = status ? rows.filter((e) => e.status === status) : rows;
  const page = Math.max(1, Number(q.get("page")) || 1),
    size = Math.max(1, Math.min(100, Number(q.get("page_size")) || 20));
  return { start, end, as_of: new Date().toISOString(), items: shown.slice((page - 1) * size, page * size), total: shown.length, page, page_size: size, summary };
}

/* ---------- 给 ED运维任务用：任务里显示的治理名称、挑选关联治理 ---------- */
export function govTitle(id: number): string {
  if (!id) return "";
  seed();
  return recs.find((g) => g.id === id)?.title || "";
}
export function govPickList(q: string): Row[] {
  seed();
  return recs.filter((g) => !q || g.title.includes(q)).map((g) => ({ id: g.id, title: g.title }));
}

export function handleGovernance(path: string, q: URLSearchParams, method: string, d: Row, me: EdMe): unknown {
  seed();
  const get = method === "GET";
  if (path === "ops/work-tasks/block-history" && get) return ok(blockHistory(q));
  if (path === "ops/governance/customers" && get) {
    const s = (q.get("q") || "").trim();
    const rows = customers().filter((c) => !s || c.customer_name.includes(s) || c.owner.includes(s));
    const page = Math.max(1, Number(q.get("page")) || 1),
      size = Math.max(1, Math.min(500, Number(q.get("page_size")) || 50));
    return ok({ items: rows.slice((page - 1) * size, page * size), total: rows.length });
  }
  if (path === "ops/governance" && get) {
    const s = (q.get("q") || "").trim().toLowerCase(),
      owner = (q.get("owner") || "").trim(),
      customer = (q.get("customer") || "").trim();
    let status = q.get("status") || "";
    if (status === "not_started") status = "in_progress";
    const summary = { open: 0, blocked: 0, completed: 0, open_environments: 0, open_customers: 0 };
    const items: Row[] = [];
    const views = recs
      .map((g) => view(g, me))
      .sort((a, b) => Number(a.status === "completed") - Number(b.status === "completed") || Date.parse(a.due_at) - Date.parse(b.due_at) || b.id - a.id);
    for (const v of views) {
      if (s && !`${v.title} ${v.problem}`.toLowerCase().includes(s)) continue;
      if (owner && !hasName(v.owner, owner)) continue;
      if (customer && !v.targets.some((t: Row) => t.customer_name === customer)) continue;
      if (v.status === "completed") summary.completed++;
      else summary.open++;
      if (v.status === "blocked") summary.blocked++;
      summary.open_environments += v.environment_count - v.completed_environments;
      summary.open_customers += v.customer_count - v.completed_customers;
      if ((status === "open" && v.status === "completed") || (status && status !== "open" && v.status !== status)) continue;
      for (const k of ["target_details", "logs", "executions", "source_tasks"]) v[k] = null;
      items.push(v);
    }
    const page = Math.max(1, Number(q.get("page")) || 1),
      size = Math.max(1, Math.min(100, Number(q.get("page_size")) || 20));
    return ok({ items: items.slice((page - 1) * size, page * size), total: items.length, summary });
  }
  if (path === "ops/governance" && method === "POST") {
    const g: Row = { id: ++seq, revision: 1, created_by: me.name, result: "", closed_at: null, closed_by: "", requests: [], logs: [], ...applyInput(d, null) };
    g.logs.push({ at: new Date().toISOString(), operator: me.name, action: "新建治理事项" });
    recs.push(g);
    return ok(view(g, me));
  }

  const m = path.match(/^ops\/governance\/(\d+)(?:\/(environment-options|confirm-environments|assign|completed-task-links|task-links|results|evaluation|complete))?$/);
  if (!m) fail(404, "Not Found");
  const g = findRec(Number(m![1]));
  const action = m![2] || "";
  if (!action && get) return ok(view(g, me));
  if (!action && method === "PUT") {
    if (!canEdit(g, me)) fail(403, "forbidden");
    checkRevision(g, d.revision);
    Object.assign(g, applyInput(d, g));
    reopen(g);
    save(g, me, "编辑治理事项与范围");
    return ok(view(g, me));
  }
  if (action === "environment-options" && get) {
    const t = g.targets.find((x: Row) => x.key === q.get("target_key") && x.kind === "customer") ?? fail(400, "请选择待确认的客户");
    if (!canArrange(g, t, me)) fail(403, "forbidden");
    return ok(
      edEnvironmentsOf(t.customer_name).map((e) => ({
        customer_env_id: t.customer_env_id,
        instance_id: e.instance_id,
        customer_name: t.customer_name,
        environment: e.environment,
        name: e.name,
        owner: t.owner,
        version: e.current_version || "",
        ...(ENV_TYPES.includes(e.environment) ? {} : { unavailable_reason: "此环境类型暂不支持计划任务，请核对类型或说明未纳入原因" }),
      })),
    );
  }
  if (action === "confirm-environments" && method === "POST") {
    const key = `confirm:${d.target_key}:${d.request_key}`;
    if (!d.request_key) fail(400, "请提供确认操作标识");
    if (g.requests.includes(key)) return ok(view(g, me));
    checkRevision(g, d.revision);
    const t = g.targets.find((x: Row) => x.key === d.target_key && x.kind === "customer" && !x.excluded) ?? fail(400, "请选择待确认的客户");
    if (!canArrange(g, t, me)) fail(403, "forbidden");
    const note = String(d.scope_note || "").trim();
    g.requests.push(key);
    if (d.not_applicable) {
      if (!note) fail(400, "客户不适用时请填写原因，并取消环境选择");
      Object.assign(t, { excluded: true, exclusion_reason: note });
      save(g, me, `确认客户不适用：${t.customer_name}；${note}`);
      return ok(view(g, me));
    }
    const items: Row[] = Array.isArray(d.items) ? d.items : [];
    if (!items.length || items.length > 50) fail(400, "请选择1至50个具体环境");
    const envs = edEnvironmentsOf(t.customer_name);
    if (items.length < envs.length && !note) fail(400, "请说明未选择环境不纳入治理的原因");
    const owner = t.owner || g.owner;
    const added: Row[] = [];
    for (const it of items) {
      const e = envs.find((x) => x.instance_id === it.instance_id) ?? fail(400, "环境不存在、已变更或重复，请重新确认");
      const p = it.plan || {};
      if (!p.task_type || p.task_type === "日常任务") fail(400, "请填写有效的执行任务类型，标题不能超过255字节");
      const task = edAddGovTask(
        {
          title: `${t.customer_name} · ${e.name} · ${g.title}`,
          description: `问题：${g.problem}\n治理措施：${g.measure}`,
          task_type: p.task_type,
          type_fields: { ...(p.type_fields || {}), governance_id: String(g.id), governance_instance_id: String(e.instance_id), environment_instance_id: String(e.instance_id) },
          assignee: owner,
          customer_name: t.customer_name,
          environment: e.environment,
          due_at: p.due_at || t.due_at || g.due_at,
          governance_id: g.id,
        },
        me,
      );
      added.push(envTarget({ customer_env_id: t.customer_env_id, customer_name: t.customer_name, owner }, e, { due_at: task.due_at, task_ids: [task.id] }));
    }
    g.targets = [...g.targets.filter((x: Row) => x.key !== t.key), ...added];
    reopen(g);
    save(g, me, `确认 ${t.customer_name} 的 ${added.length} 个具体环境并创建执行计划；${note}`);
    return ok(view(g, me));
  }
  if (action === "assign" && method === "POST") {
    const key = `assign:${d.request_key}`;
    if (!d.request_key) fail(400, "请提供本次安排标识");
    if (g.requests.includes(key)) return ok(view(g, me));
    checkRevision(g, d.revision);
    const items: Row[] = Array.isArray(d.items) ? d.items : [];
    if (!items.length || items.length > 50) fail(400, "一次安排1至50项");
    for (const it of items) {
      const t: Row = g.targets.find((x: Row) => x.key === it.target_key) ?? fail(400, "请选择未安排、未完成且适用的执行项");
      if (t.excluded || t.task_ids.length || t.manual_results.length) fail(400, "请选择未安排、未完成且适用的执行项");
      if (!canArrange(g, t, me)) fail(403, "forbidden");
      const p = it.plan || {};
      const customer = t.kind === "common" ? String(p.customer_name || "").trim() : t.customer_name;
      const environment = t.kind === "environment" ? t.environment : p.environment;
      const assignee = String(p.assignee || t.owner || "").trim();
      if (!String(p.title || "").trim() || !p.task_type || p.task_type === "日常任务" || !customer || !ENV_TYPES.includes(environment) || !assignee) fail(400, "请填写任务标题、类型、客户、环境和负责人");
      const task = edAddGovTask(
        { title: String(p.title).trim(), description: p.description || "", task_type: p.task_type, type_fields: p.type_fields || {}, assignee, customer_name: customer, environment, due_at: p.due_at || t.due_at || g.due_at, governance_id: g.id },
        me,
      );
      Object.assign(t, { owner: assignee, due_at: task.due_at, task_ids: [task.id] });
    }
    g.requests.push(key);
    reopen(g);
    save(g, me, `批量安排 ${items.length} 项执行任务`);
    return ok(view(g, me));
  }
  if (action === "completed-task-links" && method === "POST") {
    const task = edTask(Number(d.task_id)) ?? fail(404, "task not found");
    if (task.status !== "completed" || task.product_type !== "ED平台" || !ENV_TYPES.includes(task.environment)) fail(400, "请选择已完成的ED运维工单");
    const t = linkTarget(g, task, me);
    if (t.task_ids.includes(task.id)) return ok(view(g, me));
    t.task_ids.push(task.id);
    reopen(g);
    save(g, me, `关联已完成工单 #${task.id}（${task.customer_name} · ${task.environment}）`);
    return ok(view(g, me));
  }
  if (action === "task-links" && method === "DELETE") {
    checkRevision(g, d.revision);
    const t: Row = g.targets.find((x: Row) => x.key === d.target_key) ?? fail(400, "执行项不存在");
    if (!canArrange(g, t, me)) fail(403, "forbidden");
    if (!t.task_ids.includes(Number(d.task_id))) fail(400, "任务关联不存在");
    t.task_ids = t.task_ids.filter((id: number) => id !== Number(d.task_id));
    save(g, me, `执行项 ${t.name} 移除任务关联 #${d.task_id}`);
    return ok(view(g, me));
  }
  if (action === "results" && method === "PUT") {
    checkRevision(g, d.revision);
    const t: Row = g.targets.find((x: Row) => x.key === d.target_key) ?? fail(400, "执行项不存在");
    if (t.excluded) fail(400, "不适用项不能登记完成结果");
    if (!canArrange(g, t, me)) fail(403, "forbidden");
    const environment = t.kind === "environment" ? t.environment : String(d.environment || "");
    const hours = Number(d.hours);
    const result = String(d.result || "").trim();
    if (!result || !Number.isFinite(hours) || hours < 0 || (t.kind !== "common" && !ENV_TYPES.includes(environment))) fail(400, "请填写环境类型、完成结果和有效工时");
    t.manual_results = [...t.manual_results.filter((r: Row) => r.environment !== environment), { environment, owner: me.name, hours, result, completed_at: new Date().toISOString() }];
    reopen(g);
    save(g, me, `直接登记完成结果：${t.customer_name} · ${environment}`);
    return ok(view(g, me));
  }
  if (action === "evaluation" && method === "PUT") {
    if (!canEdit(g, me)) fail(403, "forbidden");
    checkRevision(g, d.revision);
    const result = String(d.result || "").trim();
    if (!result) fail(400, "请填写治理结果（最多4000字节）");
    g.result = result;
    save(g, me, "保存治理结果，等待人工确认关闭");
    return ok(view(g, me));
  }
  if (action === "complete" && method === "POST") {
    if (!canEdit(g, me)) fail(403, "forbidden");
    checkRevision(g, d.revision);
    const v = view(g, me);
    if (v.target_details.some((t: Row) => !t.excluded && t.status !== "completed")) fail(400, "还有未完成的客户、环境或成果");
    const result = String(d.result || "").trim();
    if (!result) fail(400, "请填写治理实际效果（最多4000字节）");
    Object.assign(g, { result, closed_at: new Date().toISOString(), closed_by: me.name });
    save(g, me, "人工确认关闭治理");
    return ok(view(g, me));
  }
  return fail(404, "Not Found");
}
