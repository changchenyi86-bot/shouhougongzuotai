// 演示模式：运维团队分析（ops/work-task-stats/*）。从演示的 ED 任务现算，口径照旧系统简化着来：
// 完成量和工时按完成日期，多人任务工时均分；在办、阻塞、逾期看当前；个人逾期率按截止日期加 3 天观察期
import { MockHttpError } from "./httpError";
import { edCustomers, edOwners, edTasksWhere } from "./edMock";

type Row = Record<string, any>;
const BJ = 8 * 3600_000;
const DAY = 86400_000;
const ok = (data: unknown) => ({ data, error: null });
const bjDate = (iso: string) => new Date(Date.parse(iso) + BJ).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const round = (n: number) => Math.round(n * 10) / 10;
const namesOf = (t: Row) =>
  String(t.assignee || "")
    .split(/[、,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
const done = (t: Row) => t.status === "completed";
const doneDay = (t: Row) => (t.completed_at ? bjDate(t.completed_at) : "");
/** 填报记录按填写的完成日期算新增 */
const createdDay = (t: Row) => (t.source === "daily_report" && t.completed_at ? bjDate(t.completed_at) : bjDate(t.created_at));
const within = (d: string, start: string, end: string) => Boolean(d) && (!start || d >= start) && (!end || d <= end);
const isOverdue = (t: Row, now: number) => Boolean(t.due_at) && !done(t) && t.status !== "blocked" && Date.parse(t.due_at) < now;
const PRIORITY_ORDER: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

/** 演示里的请假：宋奔前几天请了一天，姜瑜上上周请了两天（都落在工作日） */
function leaveDays(today: string): Record<string, string[]> {
  const workday = (back: number) => {
    let d = addDays(today, -back);
    while (weekday(d) % 6 === 0) d = addDays(d, -1);
    return d;
  };
  return { 宋奔: [workday(2)], 姜瑜: [workday(10), addDays(workday(10), -1)].filter((d) => weekday(d) % 6 !== 0) };
}

/* ---------- 高频问题规则（同旧系统） ---------- */
const ISSUE_TYPES = new Set(["问题排查", "故障处理", "漏洞修复", "故障排查", "问题处理", "故障修复", "故障", "问题"]);
const ISSUES: { name: string; keywords: string[]; excludes?: string[] }[] = [
  { name: "资源容量", keywords: ["磁盘", "容量", "空间不足", "内存", "disk", "capacity", "oom", "oomkilled", "out of memory"] },
  { name: "性能/查询", keywords: ["慢查询", "查询慢", "性能", "超时", "延迟", "slow query", "timeout", "latency"] },
  { name: "服务稳定性", keywords: ["宕机", "崩溃", "重启", "启动失败", "服务异常", "不可用", "crash", "restart", "unavailable"], excludes: ["例行重启", "计划重启", "定期重启", "定时重启"] },
  { name: "网络连接", keywords: ["网络", "连接失败", "连接断开", "断连", "dns", "network", "connection refused"] },
  { name: "权限认证", keywords: ["权限", "认证", "登录失败", "鉴权", "permission", "authentication", "unauthorized"] },
  { name: "安全漏洞", keywords: ["漏洞", "安全漏洞", "安全扫描", "安全风险", "安全问题", "安全事件", "安全加固", "攻击", "cve", "vulnerability", "security"] },
  { name: "数据同步/导入", keywords: ["同步", "导入", "数据丢失", "数据不一致", "sync", "import", "replication"], excludes: ["同步给", "同步客户", "同步进展", "同步进度", "同步信息", "同步结论", "已同步至", "已同步到"] },
];
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function issueHit(text: string, rule: (typeof ISSUES)[number]) {
  for (const p of rule.excludes || []) text = text.split(p).join(" ");
  return rule.keywords.some((k) => (/[a-z]/.test(k) ? new RegExp(`(^|[^a-z0-9])${escape(k)}(s|es|ed|d|ing)?($|[^a-z0-9])`).test(text) : text.includes(k)));
}

/* ---------- 周期 ---------- */
type Period = { date: string; from: string; to: string };
function periods(first: string, last: string, grain: "day" | "week" | "month"): Period[] {
  const out: Period[] = [];
  let cur = first;
  if (grain === "week") cur = addDays(first, -((weekday(first) + 6) % 7));
  if (grain === "month") cur = `${first.slice(0, 7)}-01`;
  while (cur <= last) {
    let next: string;
    if (grain === "day") next = addDays(cur, 1);
    else if (grain === "week") next = addDays(cur, 7);
    else {
      const [y, m] = cur.split("-").map(Number);
      next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
    }
    out.push({ date: grain === "month" ? cur.slice(0, 7) : cur, from: cur, to: addDays(next, -1) });
    cur = next;
  }
  return out;
}
const autoGrain = (first: string, last: string) => {
  const span = (Date.parse(last) - Date.parse(first)) / DAY + 1;
  return span <= 14 ? "day" : span <= 180 ? "week" : "month";
};

function memberRows(tasks: Row[], start: string, end: string) {
  const map = new Map<string, { name: string; actual_hours: number; completed_count: number }>();
  for (const t of tasks) {
    if (!done(t) || !within(doneDay(t), start, end)) continue;
    const ns = namesOf(t);
    for (const n of ns.length ? ns : ["未指派"]) {
      const m = map.get(n) || { name: n, actual_hours: 0, completed_count: 0 };
      m.actual_hours = round(m.actual_hours + t.actual_hours / Math.max(1, ns.length));
      m.completed_count++;
      map.set(n, m);
    }
  }
  return [...map.values()];
}

function trendPoints(tasks: Row[], first: string, last: string, grain: "day" | "week" | "month", today: string) {
  return periods(first, last, grain).map((p) => {
    const from = p.from < first ? first : p.from,
      to = p.to > last ? last : p.to;
    const finished = tasks.filter((t) => done(t) && within(doneDay(t), from, to));
    return {
      date: p.date,
      created_count: tasks.filter((t) => within(createdDay(t), from, to)).length,
      completed_count: finished.length,
      actual_hours: round(finished.reduce((s, t) => s + (t.actual_hours || 0), 0)),
      members: memberRows(finished, from, to),
      future: from > today,
      partial: from <= today && p.to >= today,
      period_start: from,
      period_end: to,
      clipped: from !== p.from || to !== p.to,
    };
  });
}

function resolveRange(tasks: Row[], start: string, end: string, today: string): [string, string] {
  const first = start || [...tasks.map((t) => createdDay(t)), ...tasks.map(doneDay)].filter(Boolean).sort()[0] || today;
  return [first, end || today];
}

function capacityOf(start: string, end: string, today: string) {
  const last = end && end < today ? end : today;
  let days = 0;
  for (let d = start; d <= last; d = addDays(d, 1)) if (weekday(d) % 6 !== 0) days++;
  return { start, end: last, as_of: new Date().toISOString(), standard_daily_hours: 8, work_days: days, calendar_complete: true, note: "按工作日计算，已扣除工作日请假" };
}

/** 个人逾期：截止日期在期间内、过了 3 天观察期的常规任务（填报记录、阻塞中的不算） */
function overdueSets(tasks: Row[], member: string, start: string, end: string, now: number) {
  const mine = tasks.filter((t) => t.source !== "daily_report" && t.due_at && namesOf(t).includes(member) && within(bjDate(t.due_at), start, end) && t.status !== "blocked");
  const ends = (t: Row) => Date.parse(t.due_at) + 3 * DAY;
  const due = mine.filter((t) => ends(t) <= now);
  const overdue = due.filter((t) => !done(t));
  const observing = mine.filter((t) => ends(t) > now && !done(t));
  return { due, overdue, observing };
}
function personalOverdue(tasks: Row[], member: string, start: string, end: string, now: number) {
  const s = overdueSets(tasks, member, start, end, now);
  return {
    as_of: new Date(now).toISOString(),
    due_count: s.due.length,
    overdue_open_count: s.overdue.length,
    completed_count: s.due.filter(done).length,
    observing_open_count: s.observing.length,
    rate: s.due.length ? round((s.overdue.length / s.due.length) * 100) : null,
  };
}

function loads(tasks: Row[], start: string, end: string, today: string, now: number) {
  const members = new Map<string, Row>();
  const customers = new Map<string, Row>();
  const blank = (name: string) => ({ name, open_count: 0, completed_count: 0, actual_hours: 0, blocked_count: 0, overdue_count: 0 });
  const at = (m: Map<string, Row>, n: string) => (m.has(n) ? m.get(n)! : m.set(n, blank(n)).get(n)!);
  for (const n of Object.keys(edOwners())) at(members, n);
  for (const t of tasks) {
    const finished = done(t);
    if (finished && !within(doneDay(t), start, end)) continue;
    const ns = namesOf(t);
    const rows = [at(customers, t.customer_name || "未关联客户"), ...(ns.length ? ns : ["未指派"]).map((n) => at(members, n))];
    rows.forEach((r, i) => {
      if (finished) {
        r.completed_count++;
        r.actual_hours = round(r.actual_hours + (i === 0 ? t.actual_hours : t.actual_hours / Math.max(1, ns.length)));
      } else {
        r.open_count++;
        if (t.status === "blocked") r.blocked_count++;
        if (isOverdue(t, now)) r.overdue_count++;
      }
    });
  }
  const cap = capacityOf(start, end, today);
  const leave = leaveDays(today);
  for (const m of members.values()) {
    if (m.name === "未指派") continue;
    const leaveHours = (leave[m.name] || []).filter((d) => within(d, start, cap.end) && weekday(d) % 6 !== 0).length * 8;
    const available = cap.work_days * 8 - leaveHours;
    Object.assign(m, {
      leave_hours: leaveHours,
      available_hours: available,
      utilization: available > 0 ? round((m.actual_hours / available) * 100) : null,
      capacity_status: "ok",
      personal_overdue: personalOverdue(tasks, m.name, start, end, now),
    });
  }
  return { members: [...members.values()], customers: [...customers.values()], capacity: cap };
}

function distribution(rows: Row[], key: (t: Row) => string) {
  const map = new Map<string, Row>();
  for (const t of rows) {
    const n = key(t);
    const r = map.get(n) || { name: n, completed_count: 0, actual_hours: 0 };
    r.completed_count++;
    r.actual_hours = round(r.actual_hours + (t.actual_hours || 0));
    map.set(n, r);
  }
  return [...map.values()];
}

function analytics(q: URLSearchParams) {
  const product = q.get("product_type") || "ED平台";
  const start = q.get("start") || "",
    end = q.get("end") || "";
  const now = Date.now(),
    today = bjDate(new Date(now).toISOString());
  const tasks = edTasksWhere((t) => (t.product_type || "ED平台") === product);
  const [first, last] = resolveRange(tasks, start, end, today);
  const span = (Date.parse(last) - Date.parse(first)) / DAY + 1;
  const bucket = span <= 62 ? "day" : "month";
  const finished = tasks.filter((t) => done(t) && within(doneDay(t), start, end));
  const open = tasks.filter((t) => !done(t));
  const { members, customers, capacity } = loads(tasks, start, end, today, now);
  const grain = autoGrain(first, last);

  const issues = ISSUES.map((rule) => {
    const hits = finished.filter((t) => ISSUE_TYPES.has(t.task_type) && issueHit(`${t.title}\n${t.description}\n${t.outcome_note}`.toLowerCase(), rule));
    return {
      name: rule.name,
      keywords: rule.keywords,
      excludes: rule.excludes || [],
      count: hits.length,
      actual_hours: round(hits.reduce((s, t) => s + (t.actual_hours || 0), 0)),
      customer_count: new Set(hits.map((t) => t.customer_name)).size,
      samples: hits.slice(0, 5),
    };
  });

  const closing = last < today ? last : today;
  const openAt = (d: string) => tasks.filter((t) => createdDay(t) <= d && (!done(t) || (doneDay(t) && doneDay(t) > d))).length;
  const opening = tasks.filter((t) => createdDay(t) < first && (!done(t) || (doneDay(t) && doneDay(t) >= first))).length;
  const closingOpen = openAt(closing);
  const dueSoonEnd = addDays(today, 6);
  const dueSoon = open.filter((t) => t.due_at && within(bjDate(t.due_at), today, dueSoonEnd));
  const withDue = finished.filter((t) => t.due_at);
  const ownership = edOwners();
  const ids = Object.fromEntries(edCustomers());
  const owned = new Set(Object.values(ownership).flat());

  return {
    start,
    end,
    trend_bucket: bucket,
    summary: {
      created_count: tasks.filter((t) => within(createdDay(t), start, end)).length,
      completed_count: finished.length,
      actual_hours: round(finished.reduce((s, t) => s + (t.actual_hours || 0), 0)),
      open_count: open.length,
      pending_count: open.filter((t) => t.status === "published").length,
      in_progress_count: open.filter((t) => t.status === "in_progress").length,
      blocked_count: open.filter((t) => t.status === "blocked").length,
      overdue_count: open.filter((t) => isOverdue(t, now)).length,
      due_soon_count: dueSoon.length,
      on_time_count: withDue.filter((t) => Date.parse(t.completed_at) <= Date.parse(t.due_at)).length,
      on_time_total: withDue.length,
      zero_hours_count: finished.filter((t) => !t.actual_hours).length,
      missing_completion_count: tasks.filter((t) => done(t) && !t.completed_at).length,
    },
    trend: trendPoints(tasks, first, last, bucket, today).map(({ period_start, period_end, clipped, ...p }) => (bucket === "month" ? { ...p, period_start, period_end } : p)),
    effort_trend: { grain, start: first, end: last, as_of: new Date(now).toISOString(), points: trendPoints(tasks, first, last, grain, today) },
    flow: {
      as_of: new Date(now).toISOString(),
      created_count: tasks.filter((t) => within(createdDay(t), first, closing)).length,
      completed_count: finished.length,
      opening_open: opening,
      closing_open: closingOpen,
      change: closingOpen - opening,
      unknown_completion_count: 0,
      trend: periods(first, last, bucket).map((p) => {
        const to = p.to > last ? last : p.to,
          from = p.from < first ? first : p.from;
        return {
          date: p.date,
          created_count: tasks.filter((t) => within(createdDay(t), from, to)).length,
          completed_count: tasks.filter((t) => done(t) && within(doneDay(t), from, to)).length,
          open_count: openAt(to < today ? to : today),
          future: from > today,
          partial: from <= today && p.to >= today,
        };
      }),
    },
    capacity,
    members,
    customers,
    types: distribution(finished, (t) => t.task_type || "未分类"),
    products: distribution(finished, (t) => t.product_type || "未设置产品"),
    environments: distribution(finished, (t) => t.environment || "未设置环境"),
    frequent_issues: issues,
    blocked_tasks: open
      .filter((t) => t.status === "blocked")
      .map((t) => ({ ...t, blocked_hours: round((now - Date.parse(t.blocked_at || t.updated_at)) / 3600_000) }))
      .sort((a, b) => b.blocked_hours - a.blocked_hours)
      .slice(0, 20),
    overdue_tasks: open
      .filter((t) => isOverdue(t, now))
      .map((t) => ({ ...t, overdue_hours: round((now - Date.parse(t.due_at)) / 3600_000) }))
      .sort((a, b) => b.overdue_hours - a.overdue_hours)
      .slice(0, 20),
    due_soon_tasks: dueSoon,
    high_hours_tasks: finished
      .filter((t) => t.actual_hours > 0)
      .sort((a, b) => b.actual_hours - a.actual_hours || b.id - a.id)
      .slice(0, 5),
    open_tasks: [...open].sort((a, b) => (a.due_at ? Date.parse(a.due_at) : Infinity) - (b.due_at ? Date.parse(b.due_at) : Infinity) || a.id - b.id).slice(0, 200),
    improvements: tasks.filter((t) => (t.management?.improvement_sources || []).length || t.management?.improvement_measure).sort((a, b) => b.id - a.id),
    coordination_tasks: open
      .filter((t) => t.status === "blocked" || t.management?.coordination)
      .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9) || a.id - b.id),
    customer_ownership: {
      as_of: new Date(now).toISOString(),
      available: true,
      note: "",
      total_customers: owned.size,
      assigned_members: Object.values(ownership).filter((c) => c.length).length,
      members: Object.entries(ownership)
        .map(([name, list]) => ({ name, customer_count: list.length, customers: list.map((c) => ({ customer_id: ids[c] || 0, customer_name: c })) }))
        .sort((a, b) => b.customer_count - a.customer_count || a.name.localeCompare(b.name, "zh-CN")),
    },
  };
}

export function handleTeamStats(path: string, q: URLSearchParams, method: string): unknown {
  if (method !== "GET") throw new MockHttpError(404, "Not Found");
  const now = Date.now(),
    today = bjDate(new Date(now).toISOString());
  const tasks = () => edTasksWhere((t) => (t.product_type || "ED平台") === "ED平台");
  if (path === "ops/work-task-stats/analytics") return ok(analytics(q));
  if (path === "ops/work-task-stats/effort-trend") {
    const all = tasks();
    const [first, last] = resolveRange(all, q.get("start") || "", q.get("end") || "", today);
    const g = q.get("grain");
    const grain = g === "day" || g === "week" || g === "month" ? g : autoGrain(first, last);
    return ok({ grain, start: first, end: last, as_of: new Date(now).toISOString(), points: trendPoints(all, first, last, grain, today) });
  }
  if (path === "ops/work-task-stats/member-load") {
    const all = tasks();
    const [first] = resolveRange(all, q.get("start") || "", q.get("end") || "", today);
    const { members, capacity } = loads(all, q.get("start") || first, q.get("end") || "", today, now);
    return ok({ members, capacity });
  }
  if (path === "ops/work-task-stats/member-overdue-tasks") {
    const member = q.get("member") || "",
      start = q.get("start") || "",
      end = q.get("end") || "";
    const metric = q.get("metric") === "due" || q.get("metric") === "observing" ? q.get("metric")! : "overdue";
    const all = tasks();
    const sets = overdueSets(all, member, start, end, now);
    const list = (metric === "due" ? sets.due : metric === "observing" ? sets.observing : sets.overdue).sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
    const page = Math.max(1, Number(q.get("page")) || 1),
      size = Math.max(1, Number(q.get("page_size")) || 20);
    return ok({
      member,
      metric,
      start,
      end,
      stats: personalOverdue(all, member, start, end, now),
      items: list.slice((page - 1) * size, page * size).map((t) => ({
        ...t,
        observation_ends_at: new Date(Date.parse(t.due_at) + 3 * DAY).toISOString(),
        overdue_days: done(t) ? null : Math.floor((now - Date.parse(t.due_at)) / DAY),
      })),
      total: list.length,
      page,
      page_size: size,
    });
  }
  throw new MockHttpError(404, "Not Found");
}
