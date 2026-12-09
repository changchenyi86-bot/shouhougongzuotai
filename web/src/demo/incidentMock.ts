// 演示模式：故障与投诉（故障登记、客户投诉、跟进与方案）的虚构数据。登记、编辑、保存总结、建跟进任务、关联已有任务照旧系统的规则简化着算。
import { MockHttpError } from "./httpError";
import { edAddRetroTask, edLinkRetroTask, edRetroTasks, type EdMe } from "./edMock";

type Row = Record<string, any>;
const BJ = 8 * 3600_000;
const ok = (data: unknown) => ({ data, error: null });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fail = (status: number, msg: string): never => {
  throw new MockHttpError(status, msg);
};
/** 北京时间今天往后 n 天的 hh:mm */
const at = (days: number, hm: string) => {
  const d = new Date(Date.now() + BJ);
  d.setUTCDate(d.getUTCDate() + days);
  return new Date(`${d.toISOString().slice(0, 10)}T${hm}:00+08:00`).toISOString();
};
const bjDate = (iso: string) => new Date(Date.parse(iso) + BJ).toISOString().slice(0, 10);
const PEOPLE = ["李四", "姜瑜", "宋奔", "唐已杰", "陆宣任", "胡耀民", "林涛"];
const personId = (name: string) => PEOPLE.indexOf(name) + 1;
const isAdmin = (me: EdMe) => me.role.split(",").some((r) => ["super_admin", "ops_admin"].includes(r.trim()));
const DOC = "https://docs.popo.netease.com/lingxi/";

/* ---------- 种子：故障、投诉、跟进记录 ---------- */

type Seed = Row & { id: number; record_kind: "incident" | "complaint"; days: number; hm: string; reporter: string };
const SEEDS: Seed[] = [
  {
    id: 34,
    record_kind: "complaint",
    days: 0,
    hm: "10:05",
    reporter: "姜瑜",
    title: "客户反馈工单回复太慢",
    customer_name: "示例云杉物流",
    env_type: "生产环境",
    severity: "P2",
    status: "new",
    owner: "姜瑜",
    description: "客户数据组负责人在群里反馈：昨天提的两个查询报错问题到今天还没人回复，影响月底对账。",
    details: { channel: "企业微信群", customer_demand: "今天内给出处理结论，并说明以后多久能响应。" },
  },
  {
    id: 33,
    record_kind: "incident",
    days: 0,
    hm: "09:20",
    reporter: "李四",
    title: "Spark 作业提交失败，提示队列资源不足",
    customer_name: "示例青岚科技",
    env_type: "生产环境",
    severity: "P2",
    status: "new",
    owner: "胡耀民",
    description: "早上 9 点后新提交的 Spark 作业全部卡在 ACCEPTED，YARN 显示 default 队列资源用满。",
    details: { impact: "研发部门的夜间补数任务和白天的临时查询都提交不上去。" },
  },
  {
    id: 32,
    record_kind: "complaint",
    days: -2,
    hm: "08:30",
    reporter: "李四",
    title: "调度宕机影响早班报表，客户要求说明",
    customer_name: "示例山川零售",
    env_type: "生产环境",
    severity: "P1",
    status: "in_progress",
    owner: "李四",
    description: "客户运营负责人电话投诉：早班销售日报晚了 40 分钟，门店早会没有数据。",
    details: { channel: "电话", customer_demand: "给出故障原因说明，并承诺整改完成的时间。", related_incident_id: 31, handling_result: "已电话说明临时恢复情况，原因说明文档整理中。" },
  },
  {
    id: 31,
    record_kind: "incident",
    days: -2,
    hm: "07:10",
    reporter: "林涛",
    title: "调度服务宕机 40 分钟",
    customer_name: "示例山川零售",
    env_type: "生产环境",
    severity: "P1",
    status: "resolved",
    owner: "林涛",
    resolved: [-2, "07:50"],
    report_url: `${DOC}scheduler-down-1207`,
    description: "",
    details: { impact: "早班 120 个调度任务延迟，销售日报晚出 40 分钟。", handling_result: "调度主节点线程池耗尽，重启主节点并调大线程池后恢复。" },
  },
  {
    id: 30,
    record_kind: "complaint",
    days: -8,
    hm: "15:40",
    reporter: "姜瑜",
    title: "升级窗口通知太晚",
    customer_name: "示例青岚科技",
    env_type: "生产环境",
    severity: "P3",
    status: "resolved",
    owner: "姜瑜",
    resolved: [-6, "11:00"],
    description: "客户反馈升级前一天才收到通知，来不及安排业务停跑。",
    details: { channel: "邮件", customer_demand: "以后升级至少提前三天通知。", handling_result: "已和客户对齐升级通知流程，以后提前三个工作日发通知并电话确认。" },
  },
  {
    id: 29,
    record_kind: "incident",
    days: -1,
    hm: "14:30",
    reporter: "胡耀民",
    title: "HBase 读写大面积超时",
    customer_name: "示例星河制造",
    env_type: "测试环境",
    severity: "P2",
    status: "in_progress",
    owner: "胡耀民",
    description: "测试环境 HBase 读写超时，RegionServer 日志里有大量 ZooKeeper 会话超时。",
    details: { impact: "测试环境的回归测试暂停。" },
  },
  {
    id: 27,
    record_kind: "incident",
    days: -6,
    hm: "20:15",
    reporter: "林涛",
    title: "Kafka 消费积压导致实时大屏延迟",
    customer_name: "示例远帆能源",
    env_type: "生产环境",
    severity: "P2",
    status: "resolved",
    owner: "林涛",
    resolved: [-6, "21:40"],
    report_url: `${DOC}kafka-lag-1203`,
    details: { impact: "集团实时大屏数据延迟约 1 小时。", handling_result: "扩容消费者并调整分区后积压消化完毕。" },
  },
  {
    id: 25,
    record_kind: "incident",
    days: -12,
    hm: "10:00",
    reporter: "唐已杰",
    title: "Hive 元数据库连接数打满",
    customer_name: "示例青岚科技",
    env_type: "生产环境",
    severity: "P3",
    status: "resolved",
    owner: "唐已杰",
    resolved: [-12, "10:45"],
    report_url: `${DOC}hive-metastore-1127`,
    details: { impact: "约 40 分钟内 Hive 查询报连接失败。", handling_result: "清理泄漏连接并调大连接池上限。" },
  },
  {
    id: 21,
    record_kind: "incident",
    days: -15,
    hm: "16:20",
    reporter: "宋奔",
    title: "数据同步任务偶发重复写入",
    customer_name: "示例云杉物流",
    env_type: "生产环境",
    severity: "P2",
    status: "resolved",
    owner: "宋奔",
    resolved: [-15, "18:00"],
    report_url: `${DOC}sync-duplicate-1124`,
    details: { impact: "两张订单表出现少量重复数据，已人工去重。", handling_result: "临时改为先删后写，根因还在排查。" },
  },
];
/** 跟进记录：编号、对应故障、跟进方式、下一步、负责人、跟进日期、跟进任务（done 为已完成） */
const RETROS: [number, number, "none" | "action" | "investigate", string, string, number | null, ("open" | "done")[]][] = [
  [7, 31, "action", "调度主节点加线程池监控，并配置主备自动切换", "林涛", 3, ["open"]],
  [6, 21, "investigate", "继续排查原因，排查步骤与结论见文档", "宋奔", 5, []],
  [5, 27, "action", "消费者数量按分区数配置，并加积压告警", "林涛", -1, ["done"]],
  [4, 25, "none", "", "唐已杰", null, []],
];

let records: Row[] = [];
let retros: Row[] = [];
let seq = 40;
let retroSeq = 10;

function seed() {
  if (records.length) return;
  for (const s of SEEDS) {
    const { days, hm, reporter, resolved, ...rest } = s;
    const when = at(days, hm);
    records.push({
      description: "",
      report_url: "",
      remark: "",
      incident_type: "",
      ...clone(rest),
      details: { impact: "", channel: "", customer_demand: "", handling_result: "", related_incident_id: 0, ...clone(rest.details || {}) },
      product_type: "ED平台",
      assignee: rest.owner,
      reporter_id: personId(reporter),
      reporter_name: reporter,
      incident_time: when,
      resolved_at: resolved ? at(resolved[0], resolved[1]) : null,
      is_reviewed: false,
      created_at: when,
      updated_at: resolved ? at(resolved[0], resolved[1]) : when,
    });
  }
  for (const [id, incidentId, mode, next, owner, due, tasks] of RETROS) {
    const inc = records.find((r) => r.id === incidentId)!;
    const rt: Row = {
      id,
      revision: 2,
      source: "incident",
      biz_id: incidentId,
      product_type: "ED平台",
      title: inc.title,
      customer_name: inc.customer_name,
      severity: inc.severity,
      root_cause: "",
      improvement: next,
      follow_up_owner: owner,
      status: "open",
      due_date: due === null ? null : at(due, "23:59"),
      closed_at: mode === "none" ? inc.resolved_at : null,
      created_by: inc.reporter_name,
      created_at: inc.created_at,
      workflow: {
        document_url: inc.report_url,
        follow_up_mode: mode,
        solution_kind: mode === "investigate" ? "investigation" : "resolution",
        review_status: mode === "investigate" ? "draft" : "completed",
        environment: inc.env_type,
      },
    };
    retros.push(rt);
    const by: EdMe = { id: personId(inc.reporter_name), name: inc.reporter_name, role: "normal_user", org_group: "运维组" };
    for (const t of tasks) edAddRetroTask(rt, by, inc.env_type, t === "done");
  }
}

/* ---------- 视图 ---------- */

const resolvedOf = (r: Row) => Boolean(r.resolved_at) || ["resolved", "closed"].includes(r.status);
const statusOf = (r: Row) => (resolvedOf(r) ? "resolved" : r.status === "in_progress" ? "in_progress" : "new");
const canEditRecord = (r: Row, me: EdMe) => isAdmin(me) || r.reporter_id === me.id || [r.owner, r.assignee].includes(me.name);
const retroOfIncident = (id: number) => retros.filter((x) => x.source === "incident" && x.biz_id === id).sort((a, b) => a.id - b.id)[0];

function progress(rt: Row) {
  const inc = records.find((r) => r.id === rt.biz_id && rt.source === "incident");
  const tasks = edRetroTasks(rt.id);
  const total = tasks.length;
  const done = tasks.filter((t) => t.status === "completed").length;
  let action = total ? (done === total ? "pending_validation" : "in_progress") : "pending";
  if (rt.workflow.follow_up_mode === "none" && rt.workflow.document_url && done === total) action = "closed";
  return {
    review_status: rt.workflow.review_status === "completed" ? "completed" : "draft",
    action_status: action,
    completed_count: done,
    total_count: total,
    tasks,
    governances: [],
    source_incident: inc ? clone(inc) : undefined,
    warning: rt.source === "incident" && !inc ? "来源故障已不可用，请核实关联" : undefined,
  };
}
function retroView(rt: Row, me: EdMe): Row {
  const inc = records.find((r) => r.id === rt.biz_id);
  const can = isAdmin(me) || rt.follow_up_owner === me.name || rt.created_by === me.name || Boolean(inc && canEditRecord(inc, me));
  return { ...clone(rt), progress: progress(rt), can_edit: can };
}
function recordView(r: Row) {
  const out = clone(r);
  if (r.record_kind === "incident") {
    const rt = retroOfIncident(r.id);
    const p = rt ? progress(rt) : null;
    out.review = rt
      ? { document_url: rt.workflow.document_url, retrospective_id: rt.id, review_status: p!.review_status, action_status: p!.action_status, completed_count: p!.completed_count, total_count: p!.total_count }
      : { document_url: "", retrospective_id: 0, review_status: "not_started", action_status: "pending", completed_count: 0, total_count: 0 };
  }
  return out;
}
function draftOf(inc: Row, me: EdMe): Row {
  const rt = {
    id: 0,
    revision: 0,
    source: "incident",
    biz_id: inc.id,
    product_type: "ED平台",
    title: inc.title,
    customer_name: inc.customer_name,
    severity: inc.severity,
    root_cause: "",
    improvement: "",
    follow_up_owner: inc.owner || inc.assignee || "",
    status: "open",
    due_date: null,
    closed_at: null,
    created_by: "",
    workflow: { document_url: "", review_status: "draft", environment: inc.env_type },
  };
  return { ...rt, progress: { review_status: "not_started", action_status: "pending", completed_count: 0, total_count: 0, tasks: [], governances: [], source_incident: clone(inc) }, can_edit: canEditRecord(inc, me) };
}

/* ---------- 列表筛选 ---------- */

function filtered(q: URLSearchParams) {
  const has = (k: string) => (q.get(k) || "").trim();
  const like = (v: unknown, s: string) => String(v ?? "").toLowerCase().includes(s.toLowerCase());
  return records
    .filter((r) => !has("record_kind") || r.record_kind === has("record_kind"))
    .filter((r) => !has("q") || [r.title, r.description, r.customer_name, r.owner, r.details?.impact, r.details?.handling_result].some((v) => like(v, has("q"))))
    .filter((r) => !has("customer_name") || like(r.customer_name, has("customer_name")))
    .filter((r) => !has("env_type") || r.env_type === has("env_type"))
    .filter((r) => !has("status") || statusOf(r) === has("status"))
    .filter((r) => !has("start") || bjDate(r.incident_time) >= has("start"))
    .filter((r) => !has("end") || bjDate(r.incident_time) <= has("end"))
    .sort((a, b) => Date.parse(b.incident_time) - Date.parse(a.incident_time));
}
function page<T>(rows: T[], q: URLSearchParams) {
  const p = Math.max(1, Number(q.get("page")) || 1);
  const size = Math.min(100, Math.max(1, Number(q.get("page_size")) || 20));
  return rows.slice((p - 1) * size, p * size);
}

/* ---------- 登记、编辑 ---------- */

function validate(d: Row, kind: string) {
  if (!String(d.title || "").trim()) fail(400, "请填写标题");
  if (!String(d.customer_name || "").trim()) fail(400, "请选择客户和产品");
  if (kind === "incident" && !d.env_type) fail(400, "请选择故障环境");
  if (!d.incident_time || Date.parse(d.incident_time) > Date.now()) fail(400, "请填写有效发生时间");
  if (!String(d.owner || "").trim()) fail(400, "请填写负责人");
  if (kind === "complaint" && !String(d.details?.customer_demand || "").trim()) fail(400, "请填写客户诉求");
  if (d.report_url && !/^https?:\/\//i.test(String(d.report_url))) fail(400, "报告或材料链接请使用 http 或 https 地址");
  if (kind === "complaint" && d.details?.related_incident_id) {
    const inc = records.find((r) => r.id === d.details.related_incident_id && r.record_kind === "incident");
    if (!inc || inc.customer_name !== String(d.customer_name).trim()) fail(400, "关联故障需为同一客户的故障记录");
  }
}
function apply(r: Row, d: Row) {
  const status = ["new", "in_progress", "resolved"].includes(d.status) ? d.status : "new";
  Object.assign(r, {
    title: String(d.title).trim(),
    description: String(d.description || "").trim(),
    customer_name: String(d.customer_name).trim(),
    env_type: d.env_type || "",
    incident_time: d.incident_time,
    incident_type: d.incident_type || "",
    severity: ["P1", "P2", "P3"].includes(d.severity) ? d.severity : "P3",
    status,
    owner: String(d.owner).trim(),
    assignee: String(d.owner).trim(),
    resolved_at: status === "resolved" ? d.resolved_at || r.resolved_at || new Date().toISOString() : null,
    report_url: String(d.report_url || "").trim(),
    remark: String(d.remark || "").trim(),
    details: { impact: "", channel: "", customer_demand: "", handling_result: "", related_incident_id: 0, ...clone(d.details || {}) },
    updated_at: new Date().toISOString(),
  });
}

/* ---------- 跟进总结 ---------- */

function saveSummary(d: Row, me: EdMe) {
  let rt: Row | undefined;
  if (Number(d.id) > 0) rt = retros.find((x) => x.id === Number(d.id)) ?? fail(404, "跟进记录不存在");
  else {
    const inc = records.find((r) => r.id === Number(d.incident_id) && r.record_kind === "incident") ?? fail(404, "故障记录不存在");
    if (retroOfIncident(inc.id)) fail(409, "记录已被其他人更新，请刷新后重试");
    rt = draftOf(inc, me);
  }
  const view = Number(d.id) > 0 ? retroView(rt!, me) : (rt as Row);
  if (!view.can_edit) fail(403, "无权编辑该记录");
  if (Number(d.revision) !== Number(rt!.revision)) fail(409, "记录已被其他人更新，请刷新后重试");
  const mode = String(d.follow_up_mode || "");
  if (!["none", "action", "investigate"].includes(mode)) fail(400, "请选择后续安排");
  const url = String(d.document_url || "").trim();
  try {
    const u = new URL(url);
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) throw new Error();
  } catch {
    fail(400, "请填写有效的 POPO 或其他文档链接（http/https）");
  }
  if (!["resolution", "investigation"].includes(d.solution_kind)) fail(400, "请选择方案类型");
  const p = view.progress;
  if (mode === "none") {
    if (d.create_task) fail(400, "无需跟进时不能创建任务");
    if (p.source_incident && !resolvedOf(p.source_incident)) fail(400, "故障尚未恢复，请先更新处理结果");
    if (p.total_count !== p.completed_count) fail(400, "仍有未完成或不可用的执行记录，请先处理");
  } else if (!String(d.owner || "").trim()) fail(400, "请选择跟进负责人");
  let next = String(d.next_step || "").trim();
  if (mode !== "none" && !next) next = mode === "investigate" ? "继续排查原因，排查步骤与结论见文档" : "落实文档中的改进措施，确认影响范围与处理效果";
  const saved: Row = Number(d.id) > 0 ? rt! : { ...rt, id: ++retroSeq, created_by: me.name, created_at: new Date().toISOString() };
  delete saved.progress;
  delete saved.can_edit;
  saved.workflow = { ...saved.workflow, document_url: url, follow_up_mode: mode, solution_kind: d.solution_kind, review_status: mode === "investigate" ? "draft" : "completed" };
  if (mode === "none") {
    if (!p.total_count) saved.improvement = "";
    if (!saved.follow_up_owner) saved.follow_up_owner = me.name;
    saved.closed_at = new Date().toISOString();
  } else Object.assign(saved, { improvement: next, follow_up_owner: String(d.owner).trim(), due_date: d.due_date || null, closed_at: null });
  saved.revision = Number(saved.revision) + 1;
  if (!(Number(d.id) > 0)) retros.push(saved);
  if (d.create_task && !progress(saved).total_count) edAddRetroTask(saved, me, saved.workflow.environment);
  return ok({ record: retroView(saved, me) });
}

/* ---------- 平台缺陷、公共信息「关联已有记录」的来源 ---------- */

function sourceOf(kind: string, r: Row): Row {
  if (kind === "incident")
    return { suggested_category: "solution", suggested_status: "evolving", kind, id: r.id, title: r.title, customer: r.customer_name, environment: r.env_type, version: "", document_url: r.report_url, url: `/ops/work-tasks?tab=incidents&incident_id=${r.id}` };
  const p = progress(r);
  return {
    suggested_category: r.workflow.solution_kind === "investigation" ? "investigation" : "solution",
    suggested_status: r.workflow.follow_up_mode === "none" && p.review_status === "completed" ? "published" : "evolving",
    kind,
    id: r.id,
    title: r.title,
    customer: r.customer_name,
    environment: r.workflow.environment || "",
    version: "",
    document_url: r.workflow.document_url || "",
    url: `/ops/work-tasks?tab=incidents&record=retro&retro_id=${r.id}`,
  };
}
/** 挑选列表（最多 20 条）：故障只给故障登记里的故障，跟进记录给全部 */
/** 目标看板（dashboardMock）：ED 故障和跟进记录（带上进度） */
export function incidentDashboardSources(): { incidents: Row[]; retros: Row[] } {
  seed();
  return {
    incidents: clone(records.filter((r) => r.record_kind === "incident")).map((r) => ({ ...r, resolved: resolvedOf(r) })),
    retros: retros.map((rt) => ({ ...clone(rt), progress: progress(rt) })),
  };
}

export function incidentBoardSources(kind: string, q: string): Row[] {
  seed();
  const s = q.trim();
  const rows = kind === "incident" ? records.filter((r) => r.record_kind === "incident") : kind === "review" ? [...retros].sort((a, b) => b.id - a.id) : [];
  return rows
    .filter((r) => !s || r.title.includes(s) || r.customer_name.includes(s))
    .slice(0, 20)
    .map((r) => sourceOf(kind, r));
}
/** 按编号找来源（打开某条来源记录、带着来源登记用） */
export function incidentBoardSource(kind: string, id: number): Row | undefined {
  seed();
  const r = kind === "incident" ? records.find((x) => x.id === id && x.record_kind === "incident") : kind === "review" ? retros.find((x) => x.id === id) : undefined;
  return r && sourceOf(kind, r);
}

/* ---------- 接口 ---------- */

export function handleIncidents(path: string, q: URLSearchParams, method: string, d: Row, me: EdMe): unknown {
  seed();
  const get = method === "GET";
  if (path === "ops/ed-incidents" && get) {
    const rows = filtered(q);
    return ok({ items: page(rows, q).map(recordView), total: rows.length });
  }
  if (path === "ops/ed-incidents/metrics" && get) {
    const rows = filtered(q);
    const n = (s: string) => rows.filter((r) => statusOf(r) === s).length;
    return ok({ total: rows.length, new_count: n("new"), in_progress: n("in_progress"), resolved: n("resolved") });
  }
  if (path === "ops/ed-incidents" && method === "POST") {
    const kind = d.record_kind === "complaint" ? "complaint" : "incident";
    validate(d, kind);
    const now = new Date().toISOString();
    const r: Row = { id: ++seq, record_kind: kind, product_type: "ED平台", reporter_id: me.id, reporter_name: me.name, is_reviewed: false, created_at: now };
    apply(r, d);
    records.push(r);
    return ok(recordView(r));
  }
  let m = path.match(/^ops\/ed-incidents\/(\d+)$/);
  if (m) {
    const r = records.find((x) => x.id === Number(m![1])) ?? fail(404, "记录不存在");
    if (get) return ok(recordView(r));
    if (method === "PUT") {
      if (!canEditRecord(r, me)) fail(403, "无权编辑该记录");
      const kind = d.record_kind || r.record_kind;
      if (kind !== r.record_kind) fail(400, "记录类型不能修改");
      validate(d, kind);
      apply(r, d);
      return ok(recordView(r));
    }
  }
  if (path === "ops/ed-retrospectives" && get) {
    const view = q.get("view") || "pending";
    const s = (q.get("q") || "").trim().toLowerCase();
    const rows = [...retros]
      .sort((a, b) => b.id - a.id)
      .map((rt) => retroView(rt, me))
      .filter((rt) => !(view === "pending" && rt.progress.action_status === "closed"))
      .filter((rt) => !(view === "closed" && rt.progress.action_status !== "closed"))
      .filter((rt) => !(view === "solutions" && !String(rt.workflow.document_url || "").trim()))
      .filter((rt) => !s || [rt.title, rt.customer_name, rt.root_cause, rt.improvement].join(" ").toLowerCase().includes(s));
    return ok({ items: page(rows, q), total: rows.length });
  }
  m = path.match(/^ops\/ed-retrospectives\/incident\/(\d+)$/);
  if (m && get) {
    const inc = records.find((x) => x.id === Number(m![1]) && x.record_kind === "incident") ?? fail(404, "跟进记录不存在");
    const rt = retroOfIncident(inc.id);
    return ok(rt ? retroView(rt, me) : draftOf(inc, me));
  }
  m = path.match(/^ops\/ed-retrospectives\/(\d+)$/);
  if (m && get) return ok(retroView(retros.find((x) => x.id === Number(m![1])) ?? fail(404, "跟进记录不存在"), me));
  if (path === "ops/ed-retrospectives/summary" && method === "POST") return saveSummary(d, me);
  m = path.match(/^ops\/ed-retrospectives\/(\d+)\/task$/);
  if (m && method === "POST") {
    const rt = retros.find((x) => x.id === Number(m![1])) ?? fail(404, "跟进记录不存在");
    if (!retroView(rt, me).can_edit) fail(403, "无权编辑该记录");
    if (Number(d.revision) !== Number(rt.revision)) fail(409, "记录已被其他人更新，请刷新后重试");
    edLinkRetroTask(Number(d.task_id), rt, rt.workflow.environment || "");
    rt.revision += 1;
    return ok(retroView(rt, me));
  }
  return fail(404, "Not Found");
}
