// 演示模式：运维目标看板。用演示里的 ED 任务、故障、跟进记录、版本台账现算，口径照旧系统（ed-operations-v2）简化着来；
// 授权和维保是这里虚构的几条
import { edEnvironments, edTasksWhere } from "./edMock";
import { incidentDashboardSources } from "./incidentMock";
import { MockHttpError } from "./httpError";

type Row = Record<string, any>;
type Rec = Row & { id: string; kind: string };
const BJ = 8 * 3600_000;
const DAY = 86400_000;
const ok = (data: unknown) => ({ data, error: null });
const fail = (status: number, msg: string): never => {
  throw new MockHttpError(status, msg);
};
const bjDate = (t: number) => new Date(t + BJ).toISOString().slice(0, 10);
const dayStart = (d: string) => Date.parse(`${d}T00:00:00+08:00`);
const ms = (iso?: string | null) => (iso ? Date.parse(iso) : NaN);
const iso = (t: number) => new Date(t).toISOString();

const ENV_CODES: [string, string][] = [
  ["PROD", "生产环境"],
  ["TEST", "测试环境"],
  ["DR", "灾备环境"],
  ["SIM", "仿真环境"],
  ["DEV", "开发环境"],
  ["PRE", "预发环境"],
  ["UAT", "验收环境"],
  ["STRESS", "压测环境"],
  ["TRIAL", "试用环境"],
  ["POC", "POC环境"],
  ["DEMO", "演示环境"],
  ["INTERNAL", "内部环境"],
  ["OTHER", "其他环境"],
];
const envCode = (v: string) => ENV_CODES.find(([k, label]) => k === (v || "").trim().toUpperCase() || label === (v || "").trim())?.[0] ?? "";

/** 虚构的授权：按具体环境编号；没写的是没登记 */
const LICENSES: Record<number, { number: string; starts: number; expires: number; confirmed: boolean }> = {
  300: { number: "LIC-XH-PROD-2026", starts: -200, expires: 165, confirmed: true },
  301: { number: "LIC-XH-TEST-2026", starts: -200, expires: 165, confirmed: true },
  302: { number: "LIC-QL-RD-2025", starts: -345, expires: 20, confirmed: true },
  304: { number: "LIC-QL-TEST-2026", starts: -90, expires: 275, confirmed: true },
  305: { number: "LIC-YF-PROD-2025", starts: -380, expires: -15, confirmed: true },
  306: { number: "", starts: -60, expires: 305, confirmed: true },
  307: { number: "LIC-SC-PROD-2026", starts: -30, expires: 335, confirmed: true },
  309: { number: "LIC-CG-PROD-2026", starts: -120, expires: 245, confirmed: true },
};
/** 任务发布中心里数开平台维保中的客户 */
const MAINTAINED = new Set(["示例星河制造", "示例青岚科技", "示例远帆能源", "示例山川零售", "示例海岳汽车"]);

type Filter = { start: string; end: string; customer: string; environment: string };
function readFilter(q: URLSearchParams): Filter {
  const today = bjDate(Date.now());
  const end = q.get("end") || today;
  const start = q.get("start") || bjDate(dayStart(today) - 29 * DAY);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) fail(400, "日期格式无效");
  if (end > today || dayStart(end) - dayStart(start) > 365 * DAY) fail(400, "请选择不超过今天的期间，最长 366 天");
  const environment = (q.get("environment") || "").trim();
  if (environment && !ENV_CODES.some(([k]) => k === environment)) fail(400, "环境类型无效");
  return { start, end, customer: (q.get("customer") || "").trim(), environment };
}

function report(f: Filter) {
  const now = Date.now();
  const from = dayStart(f.start),
    before = dayStart(f.end) + DAY;
  const within = (t: number) => t >= from && t < before && t <= now;
  const matches = (customer: string, environment: string) => (!f.customer || customer === f.customer) && (!f.environment || envCode(environment) === f.environment);
  const customers = new Set<string>();
  const add = (c: string) => c && customers.add(c.trim());
  const trend: Row[] = [];
  for (let d = from; d < before; d += DAY) trend.push({ date: bjDate(d), incidents: 0, completed: 0, due: 0, normal_completed: 0, partial: bjDate(d) === bjDate(now) });
  const point = (t: number) => trend.find((p) => p.date === bjDate(t));
  const details: Record<string, Rec[]> = {};
  const addDetail = (key: string, r: Rec) => (details[key] = [...(details[key] || []), { ...r }]);
  const risks: Rec[] = [];
  /** 记下状态和下一步，放进待跟进（之后的明细里也是这个状态，同旧系统） */
  const follow = (row: Rec, status: string, next_step: string) => {
    Object.assign(row, { status, next_step });
    risks.push({ ...row });
  };
  const metrics: Row[] = [];
  const metric = (key: string, domain: string, label: string, source: string, scope: string, definition: string, n: number, d: number, unknown: number) =>
    metrics.push({
      key,
      domain,
      label,
      source,
      scope,
      definition,
      numerator: n,
      denominator: d,
      unverified: unknown,
      actual: d ? (n * 100) / d : null,
      state: d === 0 ? "empty" : unknown > 0 ? "pending" : "ready",
    });
  const notices: string[] = [];

  /* 故障 */
  const { incidents, retros } = incidentDashboardSources();
  let incTotal = 0,
    recovered = 0,
    incUnknown = 0;
  for (const inc of incidents) {
    add(inc.customer_name);
    if (!matches(inc.customer_name, inc.env_type)) continue;
    const row: Rec = {
      id: `incident:${inc.id}`,
      kind: "incident",
      priority: inc.severity,
      title: inc.title,
      customer: inc.customer_name,
      environment: inc.env_type,
      owner: inc.owner,
      status: inc.resolved ? "已恢复" : "未恢复",
      basis_at: inc.incident_time,
      completed_at: inc.resolved_at || undefined,
      href: `/ops/work-tasks?tab=incidents&incident_id=${inc.id}`,
    };
    if (!inc.resolved) risks.push({ ...row, next_step: "跟进恢复进度并记录恢复结果" });
    const t = ms(inc.incident_time);
    if (Number.isNaN(t)) {
      incUnknown++;
      continue;
    }
    if (within(t)) {
      incTotal++;
      if (inc.resolved) recovered++;
      addDetail("incident_recovery", row);
      point(t)!.incidents++;
    }
  }
  metric("incident_recovery", "incidents", "期内故障当前恢复率", "incidents", "period", "期间内发生且已登记的 ED 故障中，目前标记恢复的占比；不代表平台可用性。缺失发生时间另列待核实。", recovered, incTotal, incUnknown);

  /* 交付：ED 流转任务（不含日常填报） */
  let due = 0,
    normal = 0,
    completed = 0,
    complaints = 0,
    missingTimes = 0,
    missingDue = 0;
  for (const task of edTasksWhere((t) => (t.product_type || "ED平台") === "ED平台" && (t.source || "ops") === "ops")) {
    add(task.customer_name);
    if (!matches(task.customer_name, task.environment)) continue;
    const deadline = task.due_at || task.original_due_at || null;
    const dl = ms(deadline);
    const row: Rec = {
      id: `task:${task.id}`,
      kind: "task",
      priority: task.priority,
      title: task.title,
      customer: task.customer_name,
      environment: task.environment,
      owner: task.assignee,
      status: "未完成",
      due_at: task.due_at || undefined,
      completed_at: task.completed_at || undefined,
      basis_at: deadline || undefined,
      href: `/ops/work-tasks?task_id=${task.id}`,
    };
    if (task.status === "completed") {
      row.status = "已完成";
      const c = ms(task.completed_at);
      if (!Number.isNaN(c) && within(c)) point(c)!.completed++;
    } else if (task.status === "blocked") {
      if (!deadline) missingDue++;
      follow(row, "阻塞中", "协调阻塞事项");
    } else if (!deadline) {
      missingDue++;
      follow(row, "未设截止日期", "补充任务截止日期");
    } else if (dl < now) {
      row.completed_at = undefined;
      follow(row, now <= dl + 3 * DAY ? "宽限期内待完成" : "逾期未完成", "核实阻塞原因并更新下一步");
    }
    if (!deadline || !within(dl)) continue;
    due++;
    row.due_at = deadline;
    point(dl)!.due++;
    const [isNormal, note] = normalDelivery(task, dl);
    row.assessment_note = note;
    if (task.status === "completed") {
      completed++;
      if (!task.completed_at) missingTimes++;
      if (isNormal) {
        normal++;
        point(dl)!.normal_completed++;
        row.status = "正常完成";
      } else {
        complaints++;
        row.status = "已完成 · 存在客户投诉";
      }
    } else row.completed_at = undefined;
    addDetail("delivery_normal", row);
    addDetail("delivery_completion", row);
  }
  metric(
    "delivery_normal",
    "delivery",
    "正常交付完成率",
    "tasks",
    "period",
    "当前截止日期落在期间且已经到期的 ED 流转任务中，已完成且未明确标记客户投诉的占比。改期后按新截止日期判断，截止后 3 天内完成或其他未登记投诉的已完成事项均按正常完成。未完成事项继续待跟进；投诉以该任务的显式标记为准，不按客户名称推断。原始期限及改期原因保留追溯；排除日常填报及已删除任务。",
    normal,
    due,
    0,
  );
  metric("delivery_completion", "delivery", "到期任务当前完成率", "tasks", "period", "同一当前截止日期到期队列中，标记已完成的占比，包含明确登记客户投诉的完成事项。未完成事项不计为完成。", completed, due, 0);
  notices.push(`本期到期任务：正常完成 ${normal}、已完成但存在客户投诉 ${complaints}、未完成待跟进 ${due - completed}。${missingTimes} 项已完成记录缺少完成时间，仍按登记状态统计；当前另有 ${missingDue} 项流转任务未设截止日期。`);

  /* 复盘与整改 */
  let reviewTotal = 0,
    reviewed = 0,
    actionDue = 0,
    actionClosed = 0,
    actionUnknown = 0,
    actionUnspecified = 0,
    actionUndated = 0;
  for (const rt of retros) {
    if (rt.source === "change") continue;
    add(rt.customer_name);
    const env = rt.workflow?.environment || rt.progress?.source_incident?.env_type || "";
    if (!matches(rt.customer_name, env)) continue;
    const p = rt.progress || { review_status: "draft", action_status: "pending", total_count: 0 };
    const row: Rec = {
      id: `review:${rt.id}`,
      kind: "review",
      priority: rt.severity,
      title: rt.title,
      customer: rt.customer_name,
      environment: env,
      owner: rt.follow_up_owner,
      due_at: rt.due_date || undefined,
      status: p.review_status === "completed" ? "复盘结论已确认" : "复盘待完善",
      basis_at: rt.created_at,
      completed_at: rt.workflow?.reviewed_at || undefined,
      href: `/ops/work-tasks?tab=incidents&record=retro&retro_id=${rt.id}`,
    };
    if (within(ms(rt.created_at))) {
      reviewTotal++;
      if (p.review_status === "completed") reviewed++;
      addDetail("review_completion", row);
    }
    row.basis_at = rt.due_date || undefined;
    const improvement = String(rt.improvement || "").trim();
    const noAction = p.review_status === "completed" && !p.total_count && !improvement && String(rt.workflow?.no_action_reason || "").trim() !== "";
    if (noAction) {
      if (p.action_status !== "closed") risks.push({ ...row, status: "无需整改结论待验证", next_step: "核实无需整改的依据并完成验证" });
      continue;
    }
    if (!improvement && !p.total_count) {
      actionUnspecified++;
      actionUnknown++;
      risks.push({ ...row, status: "复盘结论待完善", next_step: "补充根因与结论，明确是否需要整改" });
      continue;
    }
    if (!rt.due_date) {
      actionUndated++;
      actionUnknown++;
    }
    const dd = ms(rt.due_date);
    if (p.action_status === "closed") {
      row.status = "已验证闭环";
      row.completed_at = rt.workflow?.verified_at || undefined;
    } else if (p.action_status === "pending_validation") follow(row, "执行完成待验证", "验证整改效果后确认闭环");
    else if (!rt.due_date) follow(row, "整改未设期限", "明确整改期限和验收方式");
    else if (dd < now) follow(row, "整改逾期", "跟进整改执行及效果验证");
    if (rt.due_date && within(dd)) {
      actionDue++;
      if (p.action_status === "closed") actionClosed++;
      addDetail("remediation_closed", row);
    }
  }
  metric("review_completion", "improvement", "已登记复盘结论完成率", "reviews", "period", "本期新登记的 ED 复盘中，结论已按工作流确认的占比；不能反推所有应复盘故障的覆盖率。", reviewed, reviewTotal, 0);
  metric(
    "remediation_closed",
    "improvement",
    "到期整改验证闭环率",
    "reviews",
    "period",
    "具有明确整改措施或关联执行记录、期限在本期且已到期的 ED 复盘中，通过工作流验证闭环的占比；结论尚未明确、缺少期限或已确认无需整改的记录不进入分母，分别跟进。",
    actionClosed,
    actionDue,
    actionUnknown,
  );
  if (actionUndated) notices.push(`另有 ${actionUndated} 项已明确的整改未设置期限，未进入到期整改分母。`);
  if (actionUnspecified) notices.push(`另有 ${actionUnspecified} 项复盘尚未明确整改结论，先完善复盘，不预判为整改失败或闭环。`);

  /* 环境版本与授权 */
  let envTotal = 0,
    licTotal = 0,
    versionCount = 0,
    licCount = 0,
    licUnknown = 0;
  for (const env of edEnvironments()) {
    if (env.archived) continue;
    add(env.customer_name);
    if (!matches(env.customer_name, env.environment)) continue;
    envTotal++;
    const href = `/customers/envs?${new URLSearchParams({ customer_name: env.customer_name, environment_type: envCode(env.environment), product_type: "数开平台" })}`;
    const row: Rec = {
      id: `environment:${env.instance_id}`,
      kind: "environment",
      priority: "",
      title: env.name,
      customer: env.customer_name,
      environment: env.environment,
      owner: env.owner,
      status: "版本待核实",
      basis_at: env.confirmed ? iso(now - (20 + (env.instance_id % 7)) * DAY) : undefined,
      href,
    };
    if (env.confirmed && env.current_version) {
      versionCount++;
      row.status = "版本已确认";
    } else risks.push({ ...row, next_step: "核对实际版本并确认环境台账" });
    addDetail("version_coverage", row);
    if (!MAINTAINED.has(env.customer_name)) continue;
    licTotal++;
    const lic = LICENSES[env.instance_id];
    const lr: Rec = { ...row, kind: "license", id: `license:${env.instance_id}`, status: "授权未登记", next_step: "关联并确认环境授权", basis_at: undefined };
    if (lic) {
      const starts = now + lic.starts * DAY,
        expires = now + lic.expires * DAY;
      lr.basis_at = iso(starts + 2 * DAY);
      lr.due_at = iso(expires);
      if (!lic.number || !lic.confirmed) {
        lr.status = "授权信息待完善";
        licUnknown++;
      } else {
        licCount++;
        if (expires < now) [lr.status, lr.next_step] = ["授权已过期", "核实环境是否在用，确认续期或归档"];
        else if (expires - now <= 30 * DAY) [lr.status, lr.next_step] = ["授权30天内到期", "核实使用状态，提前确认续期计划"];
        else lr.status = "授权信息完整";
      }
    }
    if (lr.status !== "授权信息完整") risks.push(lr);
    addDetail("license_coverage", lr);
  }
  metric(
    "license_coverage",
    "environment",
    "授权信息完整率",
    "licenses",
    "current",
    "仅统计任务发布中心客户服务任务显示数开平台维保中的客户，在其未归档、已登记的 ED 具体环境中，已确认授权归属且授权编号、起止时间完整的占比。维保已结束、未关联服务及仅 BI 在维保的客户不计入。信息完整不代表授权当前有效；过期及临期单独提示。",
    licCount,
    licTotal,
    licUnknown,
  );
  metric("version_coverage", "environment", "版本确认覆盖率", "environments", "current", "截至当前未归档、已登记的 ED 具体环境中，版本有值且已经确认的占比；未建立具体环境档案的客户不在此分母内。", versionCount, envTotal, 0);

  const rank = (v: string) => ({ P1: 0, P2: 1, P3: 2 })[v as "P1"] ?? 3;
  risks.sort((a, b) => rank(a.priority) - rank(b.priority) || (a.due_at && b.due_at ? ms(a.due_at) - ms(b.due_at) : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  notices.push(
    "故障按实际发生日期、交付按当前截止日期及任务投诉标记、复盘结论按登记日期统计；风险与环境台账均为当前状态。趋势按当前记录的事件时间归属，历史补录会修正对应日期，不拼接旧综合分。",
    "目标值尚未配置，不推定达标或未达标；版本覆盖率统计已登记且未归档的具体环境；授权完整率仅统计维保中的数开平台客户环境，二者分母分别展示。",
  );
  const ready = { state: "ready" };
  return {
    version: "ed-operations-v2",
    product: "ED平台",
    timezone: "Asia/Shanghai",
    start: f.start,
    end: f.end,
    as_of: iso(now),
    customers: [...customers].sort(),
    sources: { tasks: ready, incidents: ready, reviews: ready, environments: ready, maintenance: ready, licenses: ready },
    metrics,
    risks,
    trend,
    notices,
    details,
  };
}

function normalDelivery(task: Row, due: number): [boolean, string] {
  if (task.status !== "completed") return [false, "尚未完成，继续跟进"];
  if (task.management?.customer_complaint) return [false, `该任务已明确登记客户投诉：${task.management.complaint_note || ""}`];
  const done = ms(task.completed_at);
  if (Number.isNaN(done)) return [true, "已登记完成且未标记客户投诉；完成时间待补充"];
  if (done <= due) return task.original_due_at && ms(task.original_due_at) !== due ? [true, "按调整后的截止时间完成"] : [true, "在截止时间内完成"];
  if (done <= due + 3 * DAY) return [true, "在截止时间后 3 天宽限期内完成"];
  return [true, "已完成且未标记客户投诉，按正常交付统计"];
}

export function handleDashboard(path: string, q: URLSearchParams, method: string): unknown {
  if (method !== "GET") fail(405, "不支持的操作");
  const { details, ...data } = report(readFilter(q));
  if (path === "ops/ed-dashboard") return ok(data);
  if (path === "ops/ed-dashboard/details") {
    const metric = data.metrics.find((m) => m.key === q.get("metric"));
    if (!metric) fail(400, "指标无效");
    const page = Number(q.get("page") || 1),
      size = Number(q.get("page_size") || 20);
    if (!Number.isInteger(page) || page < 1 || ![20, 50].includes(size)) fail(400, "分页参数无效");
    const rows = details[metric!.key] || [];
    return ok({ items: rows.slice((page - 1) * size, page * size), total: rows.length, page, page_size: size, metric, as_of: data.as_of });
  }
  return fail(404, "接口不存在");
}
