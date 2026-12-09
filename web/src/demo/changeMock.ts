// 演示模式：BI 运维任务的虚构数据。权限、校验、版本台账照旧系统的规则算。
import { MockHttpError } from "./httpError";
import { identity, progressOf, scheduleTime, versionText, type Change, type Inventory } from "../portal/changes/api";

type Row = Record<string, any>;
type Me = { name: string; role: string };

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
const plus = (iso: string, hours: number) => new Date(Date.parse(iso) + hours * 3600_000).toISOString();

type Seed = [
  customer: string,
  env: string,
  line: string,
  cur: string,
  target: string,
  progress: string,
  status: string,
  day: number,
  hm: string,
  hours: number,
  executors: string[],
  risk: string,
  script: string,
  extra?: Row,
];
const SEEDS: Seed[] = [
  ["示例星河制造", "生产环境", "经营", "6.12.0", "6.14.2", "已完成", "completed", -20, "20:00", 3, ["林涛"], "low", "否", { confirmed_version: "6.14.2", version_confirmed_by: "林涛", version_confirmation_note: "登录环境查看版本页，确认为 6.14.2。" }],
  ["示例星河制造", "测试环境", "经营", "6.14.2", "6.15.0", "已完成", "completed", -6, "19:00", 2, ["林涛", "唐已杰"], "low", "否"],
  ["示例星河制造", "生产环境", "经营", "6.14.2", "6.15.0", "准备中", "scheduled", 2, "21:00", 3, ["林涛"], "medium", "是", { change_background: "测试环境已验证 6.15.0，客户确认本周升级生产。", attention_items: "月初报表刷新期间不要升级。" }],
  ["示例青岚科技", "生产环境", "研发", "6.10.3", "6.14.2", "执行中", "in_progress", 0, "19:30", 4, ["胡耀民"], "high", "是", { risk_control: "先在测试环境演练；升级前全量备份元数据库，保留回滚包。", time_note: "客户确认的维护窗口" }],
  ["示例青岚科技", "测试环境", "研发", "6.10.3", "6.14.2", "已完成", "completed", -3, "15:00", 2, ["胡耀民"], "low", "是"],
  ["示例远帆能源", "生产环境", "集团", "6.13.1", "6.14.2", "暂停", "paused", -1, "22:00", 3, ["唐已杰"], "medium", "否", { change_background: "客户机房网络割接，暂停等客户通知。" }],
  ["示例远帆能源", "测试环境", "集团", "6.13.1", "6.14.2", "已完成", "waiting_verify", -4, "14:00", 2, ["唐已杰"], "low", "否"],
  ["示例山川零售", "生产环境", "", "6.11.0", "6.12.5", "回滚", "rolled_back", -9, "21:00", 3, ["林涛", "李四"], "high", "是", { risk_control: "保留旧版本镜像，升级失败 30 分钟内回滚。", remark: "升级后部分报表导出失败，已回滚到 6.11.0。" }],
  ["示例山川零售", "生产环境", "", "6.11.0", "6.12.6", "准备中", "scheduled", 5, "21:00", 3, ["林涛"], "medium", "是", { change_background: "6.12.6 修复了导出问题，重新安排升级。" }],
  ["示例海岳汽车", "灾备环境", "", "6.12.0", "6.14.2", "待验证", "waiting_verify", -2, "10:00", 2, ["宋奔"], "low", "否"],
  ["示例晨光医药-测试环境", "", "", "当前版本", "6.14.2", "已完成", "completed", -12, "16:00", 2, ["陆宣任"], "low", "否"],
  ["示例云岭农业", "生产环境", "", "6.9.8", "6.14.2", "准备中", "scheduled", 0, "22:00", 4, ["姜瑜", "林涛"], "medium", "是", { time_note: "跨夜窗口，凌晨两点前完成" }],
  ["示例锦程供应链", "测试环境", "", "6.14.0", "6.15.0", "准备中", "scheduled", 9, "15:00", 2, ["姜瑜"], "low", "否"],
  ["示例白露数据", "生产环境", "", "6.13.0", "6.14.2", "已完成", "completed", -30, "20:00", 3, ["宋奔"], "low", "否"],
  ["示例松石电子", "生产环境", "", "6.12.0", "6.14.0", "执行中", "in_progress", 1, "20:00", 3, ["胡耀民", "林涛"], "medium", "否"],
  ["示例银杏食品", "生产环境", "", "6.14.0", "6.14.2", "准备中", "scheduled", 14, "21:00", 2, ["唐已杰"], "low", "否"],
];

let records: Row[] = [];
let seq = 200;
function seed() {
  if (records.length) return;
  records = SEEDS.map(([customer, env, line, cur, target, progress, status, day, hm, hours, executors, risk, script, extra], i) => {
    const start = at(day, hm);
    const done = ["completed", "rolled_back", "waiting_verify"].includes(status);
    const created = new Date(Math.min(Date.parse(plus(start, -24 * 5)), Date.now() - (i + 1) * 3600_000)).toISOString();
    const r: Row = {
      id: 101 + i,
      change_id: `BIC-2026${String(1101 + i)}`,
      title: `${customer} 有数BI变更`,
      product_type: "有数BI",
      change_type: "release",
      risk_level: risk,
      current_version: cur,
      target_version: target,
      progress,
      status,
      script_upgrade: script,
      attention_items: "",
      change_background: "",
      issue: "",
      risk_assessment: risk === "high" ? "涉及元数据库结构变更，影响全部报表。" : "影响范围可控。",
      risk_points: "",
      risk_control: "",
      remark: "",
      background: "",
      detail: `有数BI 从 ${cur} 升级到 ${target}。`,
      impact_scope: "BI 报表访问",
      customer_id: 0,
      customer_name: customer,
      system_name: "有数BI",
      applicant_name: executors[0],
      apply_time: created,
      plan_start_time: start,
      plan_end_time: plus(start, hours),
      time_note: "",
      executors,
      execute_steps: "1. 备份元数据库\n2. 停服务并替换安装包\n3. 执行升级脚本\n4. 启动并检查版本页",
      rollback_condition: "升级后核心报表不可用且 30 分钟内无法修复",
      rollback_plan: "恢复元数据库备份，切回旧版本安装包",
      verify_method: "抽查核心报表、导出和权限",
      actual_start_time: done ? start : null,
      actual_end_time: done ? plus(start, hours) : null,
      verify_result: status === "completed" ? "核心报表、导出正常" : "",
      created_at: created,
      updated_at: done ? plus(start, hours) : created,
      revision: 1,
      environment: env,
      business_line: line,
      environment_instance_id: 0,
      environment_name: "",
      confirmed_version: "",
      version_confirmed_at: null,
      version_confirmed_by: "",
      version_confirmation_note: "",
      progress_logs: [] as Row[],
      ...extra,
    };
    if (r.confirmed_version) r.version_confirmed_at = plus(start, hours + 1);
    if (done || progress === "执行中" || progress === "暂停")
      r.progress_logs.push({ at: plus(start, done ? hours : 0.5), operator: executors[0], from_progress: "准备中", to_progress: progress, note: r.remark || (done ? "按计划完成。" : "") });
    return r;
  });
}

const ADMIN = new Set(["super_admin", "ops_admin"]);
const canUpdate = (r: Row, me: Me) => ADMIN.has(me.role) || r.applicant_name === me.name || (r.executors || []).includes(me.name);
const view = (r: Row, me: Me) => ({ ...clone(r), can_update: canUpdate(r, me) });
const day = (iso?: string | null) => (iso ? scheduleTime(iso).slice(0, 10) : "");
const inRange = (iso: string | null | undefined, from: string | null, to: string | null) => (!from || day(iso) >= from) && (!to || (!!iso && day(iso) <= to));

function list(q: URLSearchParams, me: Me) {
  const kw = (q.get("keyword") || "").trim().toLowerCase();
  let rows = records.filter((r) => {
    if (kw && ![r.customer_name, r.change_id, r.title, r.current_version, r.target_version, r.remark].join(" ").toLowerCase().includes(kw)) return false;
    if (q.get("progress") && r.progress !== q.get("progress")) return false;
    if (q.get("scope") === "mine" && !(r.executors || []).includes(me.name) && r.applicant_name !== me.name) return false;
    if (q.get("executor") && !(r.executors || []).some((n: string) => n.includes(q.get("executor")!))) return false;
    if (q.get("environment") && r.environment !== q.get("environment") && r.environment_name !== q.get("environment")) return false;
    if (q.get("risk_level") && r.risk_level !== q.get("risk_level")) return false;
    if (q.get("script_upgrade") && r.script_upgrade !== q.get("script_upgrade")) return false;
    if (q.get("active_only") && ["已完成", "回滚"].includes(r.progress)) return false;
    if (q.get("needs_review") && (r.confirmed_version || r.status === "completed")) return false;
    if (q.get("issue_only") && !r.change_background) return false;
    if (!inRange(r.created_at, q.get("created_start"), q.get("created_end"))) return false;
    if (!inRange(r.plan_start_time, q.get("plan_start"), q.get("plan_end"))) return false;
    if (!inRange(r.actual_end_time, q.get("actual_start"), q.get("actual_end"))) return false;
    return true;
  });
  const by = q.get("sort_by") || "updated_at",
    asc = q.get("sort_order") === "asc";
  rows = rows.sort((a, b) => String(a[by] || "").localeCompare(String(b[by] || "")) * (asc ? 1 : -1) || b.id - a.id);
  const page = Number(q.get("page")) || 1,
    size = Number(q.get("page_size")) || 20;
  return { items: rows.slice((page - 1) * size, page * size).map((r) => view(r, me)), total: rows.length };
}

const CHECK_FIELDS = ["title", "customer_name", "environment", "system_name", "current_version", "target_version", "progress", "plan_start_time", "plan_end_time", "executors", "risk_level", "detail", "remark", "attention_items", "change_background", "script_upgrade", "time_note"];
const text = (v: unknown) => (Array.isArray(v) ? v.join("、") : v == null ? "" : String(v));
function save(r: Row, d: Row, me: Me, action: string) {
  if (Number(d.revision) !== r.revision) fail(409, "记录已被其他人修改，请重新载入最新记录");
  const changed: Row = {};
  for (const k of CHECK_FIELDS)
    if (k in d && text(d[k]) !== text(r[k])) {
      changed[k] = { before: text(r[k]), after: text(d[k]) };
    }
  for (const k of Object.keys(d)) if (k !== "revision" && k !== "clear_fields" && k !== "note" && k in r) r[k] = d[k];
  if (d.issue !== undefined) r.change_background = d.issue;
  for (const k of d.clear_fields || []) r[k] = "";
  const from = r.progress_logs.length ? r.progress_logs[r.progress_logs.length - 1].to_progress : "准备中";
  r.progress_logs.push({ at: new Date().toISOString(), operator: me.name, action: action === "edit" ? "edit" : undefined, from_progress: from, to_progress: r.progress, changed_fields: changed, note: d.note || "" });
  if (r.progress === "已完成") {
    r.status = "completed";
    r.actual_end_time ||= new Date().toISOString();
  }
  if (r.progress === "回滚") r.status = "rolled_back";
  if (changed.current_version || changed.target_version || changed.environment || changed.progress) {
    r.confirmed_version = "";
    r.version_confirmed_at = null;
  }
  r.revision++;
  r.updated_at = new Date().toISOString();
  return view(r, me);
}

function buildInventory(rows: Row[], asOf: string): Inventory[] {
  const groups = new Map<string, Change[]>();
  for (const r of rows as Change[]) {
    const id = identity(r);
    const k = JSON.stringify([id.customer, id.environment, r.product_type, r.system_name || "", r.business_line || ""]);
    groups.set(k, [...(groups.get(k) || []), r]);
  }
  const cutoff = scheduleTime(asOf);
  return [...groups.entries()]
    .map(([key, history]) => {
      history.sort((a, b) => scheduleTime(b.plan_start_time).localeCompare(scheduleTime(a.plan_start_time)) || b.id - a.id);
      const cands = history
        .flatMap((r) => {
          if (r.status === "canceled") return [];
          if (r.confirmed_version && r.version_confirmed_at) return [{ r, date: r.version_confirmed_at, version: versionText(r.confirmed_version), basis: "人工核实" }];
          const done = progressOf(r) === "已完成" && r.status !== "rolled_back";
          const date = done ? r.actual_end_time || r.plan_start_time : r.apply_time;
          if (scheduleTime(date) > cutoff) return [];
          const version = versionText(done ? r.target_version : r.current_version);
          let basis = done ? (r.status === "completed" ? "已完成记录" : "完成待核实") : "变更前登记";
          if (r.status === "rolled_back") basis = "回滚待核实";
          if (version === "待核实") basis = "版本待核实";
          return [{ r, date, version, basis }];
        })
        .sort((a, b) => scheduleTime(b.date).localeCompare(scheduleTime(a.date)));
      const best = cands[0];
      const evidence = best?.r || history[0];
      const id = identity(evidence);
      return {
        ...id,
        key,
        product: evidence.product_type || "未填写",
        system: evidence.system_name || "未填写",
        version: best?.version || "待核实",
        basis: best?.basis || "版本待核实",
        evidence,
        date: best ? scheduleTime(best.date) : "",
        history,
        upcoming: history.filter((r) => scheduleTime(r.plan_end_time) >= cutoff && !["已完成", "回滚"].includes(progressOf(r))),
        needsReview: !["已完成记录", "人工核实"].includes(best?.basis || "") || id.environment === "未标注",
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.customer.localeCompare(b.customer, "zh-CN"));
}

export function handleChanges(path: string, query: URLSearchParams, method: string, d: Row, me: Me): unknown {
  seed();
  if (path === "ops/change-schedule" && method === "GET") {
    const all = records.map((r) => view(r, me)) as Change[];
    const now = new Date().toISOString();
    return ok({ metadata: { source: "ops_changes", syncedAt: now, timezone: "Asia/Shanghai", total: all.length }, records: all, inventory: buildInventory(all, now) });
  }
  if (path === "ops/changes" && method === "GET") return ok(list(query, me));
  if (path === "ops/changes" && method === "POST") {
    if (me.role === "readonly") fail(403, "forbidden");
    const id = ++seq;
    const r: Row = {
      ...d,
      id,
      change_id: `BIC-2026${1200 + id}`,
      status: d.progress === "已完成" ? "completed" : "scheduled",
      applicant_name: me.name,
      apply_time: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      revision: 1,
      change_background: d.issue || "",
      remark: d.background || "",
      progress_logs: [],
    };
    records.unshift(r);
    return ok(view(r, me));
  }
  const m = path.match(/^ops\/changes\/(\d+)(?:\/(progress|version-confirmation))?$/);
  const r = m && records.find((x) => x.id === Number(m[1]));
  if (!m) fail(404, "Not Found");
  if (!r) return fail(404, "变更记录不存在");
  if (!m[2] && method === "GET") return ok(view(r, me));
  if (!m[2] && method === "PUT") {
    if (!ADMIN.has(me.role)) fail(403, "forbidden");
    return ok(save(r, d, me, "edit"));
  }
  if (!canUpdate(r, me)) fail(403, "仅创建人、执行人或运维管理员可更新");
  if (m[2] === "progress" && method === "POST") return ok(save(r, d, me, "progress"));
  if (m[2] === "version-confirmation" && method === "POST") {
    if (Number(d.revision) !== r.revision) fail(409, "记录已被其他人修改，请重新载入最新记录");
    Object.assign(r, { confirmed_version: d.version, version_confirmation_note: d.note, version_confirmed_by: me.name, version_confirmed_at: new Date().toISOString() });
    r.progress_logs.push({ at: new Date().toISOString(), operator: me.name, action: "version_confirmation", note: `核实版本：${d.version}。${d.note}` });
    r.revision++;
    return ok(view(r, me));
  }
  return fail(404, "Not Found");
}
