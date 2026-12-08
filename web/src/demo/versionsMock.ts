// 演示模式：版本台账（ED版本管理）。具体环境就是 ED运维任务里选的那几套（edMock），版本目录客户资料也在用；
// 登记变更 / 核实、归档、登记版本照旧系统的规则简化着算，同一个请求标识重复提交不会多一条历史
import { edEnvRows, edTasksWhere, type EdMe } from "./edMock";
import { MockHttpError } from "./httpError";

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
const canManage = (me: EdMe) =>
  me.role.split(",").some((r) => ["super_admin", "ops_admin", "task_center_admin"].includes(r.trim())) || me.org_group.trim() === "运维组";

/** ED版本目录（客户资料的版本下拉也用这份）：编号 1–4 对应演示环境里登记的版本 */
export const edVersionDirectory: Row[] = (
  [
    ["V10.4.0", "V10.4 基础版本；文档标注：spark-3.3.4、hive-3.1.3", true, [], "林涛", -40],
    ["V10.3.0", "V10.3 基础版本；修复调度并发上限问题", true, [], "李四", -95],
    ["V10.2.0", "V10.2 基础版本", true, [], "李四", -150],
    ["V9.4.0", "V9 最后一个维护版本", true, [], "胡耀民", -220],
    ["V8.3.0", "", true, [], "胡耀民", -300],
    ["V8.2.0", "", true, [], "胡耀民", -320],
    ["V7.2.0", "老版本，仅个别客户仍在使用", true, [], "胡耀民", -400],
    ["V7.0.0", "已停止维护，请勿再作为升级目标", false, [], "胡耀民", -420],
    ["V10.2.0-QL01", "青岚科技定制：数据中台 Kerberos 适配", true, [3], "林涛", -25],
  ] as const
).map(([version, notes, enabled, customers, by, days], i) => ({
  id: i + 1,
  version,
  notes,
  enabled,
  customer_ids: [...customers],
  created_by: by,
  created_by_id: 0,
  created_at: at(days, "15:30"),
  updated_at: at(days, "15:30"),
}));
const versionById = (id: number) => edVersionDirectory.find((v) => v.id === id);
const versionByName = (name: string) => edVersionDirectory.find((v) => v.version === name);

let events: Row[] = [];
let eventSeq = 9000;
/** 每套环境的历史：迁移进来的登记值 → 现场核对更正 → 之后的升级、失败、取消、回滚；最后一条更新台账的成功记录就是当前版本 */
function seed() {
  if (events.length) return;
  const envs = edEnvRows();
  const synced = edTasksWhere((t) => t.title.endsWith("测试环境升级到 V10.4.0") && t.status === "completed")[0];
  type Step = [kind: string, result: string, from: string, to: string, days: number | null, operator: string, note: string, task?: number];
  const CHAINS: Record<number, Step[]> = {
    300: [
      ["baseline", "unverified", "", "V10.2.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"],
      ["correction", "success", "V10.2.0", "V10.2.0", -100, "李四", "现场核对 ED 管理页面版本号，确认与登记一致"],
      ["upgrade", "success", "V10.2.0", "V10.3.0", -45, "林涛", "按升级方案完成，冒烟用例通过"],
    ],
    301: [
      ["baseline", "unverified", "", "V10.2.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"],
      ["correction", "success", "V10.2.0", "V10.2.0", -100, "李四", "现场核对确认"],
      ["upgrade", "success", "V10.2.0", "V10.3.0", -60, "林涛", "测试环境先行升级验证"],
      ["upgrade", "success", "V10.3.0", "V10.4.0", -4, "林涛", "已完成ED升级任务填报自动同步；升级完成，冒烟用例全部通过。", synced?.id],
    ],
    302: [
      ["baseline", "unverified", "", "V10.2.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"],
      ["correction", "success", "V10.2.0", "V10.2.0", -90, "林涛", "客户运维截图确认当前版本"],
      ["upgrade", "failed", "V10.2.0", "V10.3.0", -20, "林涛", "升级过程中元数据迁移失败，已回退原版本，待重新排期"],
    ],
    303: [["baseline", "unverified", "", "V10.2.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"]],
    304: [
      ["baseline", "unverified", "", "V10.2.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"],
      ["correction", "success", "V10.2.0", "V10.2.0", -80, "林涛", "现场核对确认"],
      ["upgrade", "success", "V10.2.0", "V10.3.0", -30, "胡耀民", "升级完成，客户验收通过"],
    ],
    305: [
      ["baseline", "unverified", "", "V9.4.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"],
      ["correction", "success", "V9.4.0", "V9.4.0", -110, "胡耀民", "现场核对确认"],
      ["upgrade", "cancelled", "V9.4.0", "V10.2.0", -10, "林涛", "客户临时冻结变更窗口，取消执行"],
    ],
    306: [
      ["baseline", "unverified", "", "V9.4.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"],
      ["correction", "success", "V9.4.0", "V9.4.0", -110, "胡耀民", "现场核对确认"],
      ["upgrade", "success", "V9.4.0", "V10.3.0", -50, "林涛", "跨大版本升级"],
      ["rollback", "success", "V10.3.0", "V10.2.0", -49, "林涛", "升级后调度兼容问题，回滚到 V10.2.0，等修复版本"],
    ],
    307: [["initial", "success", "", "V10.3.0", -70, "胡耀民", "新环境部署完成，初始登记"]],
    308: [
      ["baseline", "unverified", "", "V10.2.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"],
      ["correction", "success", "V10.2.0", "V10.2.0", -95, "胡耀民", "客户运维截图确认当前版本"],
    ],
    309: [["baseline", "unverified", "", "V10.3.0", null, "系统迁移", "迁移旧环境资料中的平台版本，待核实"]],
  };
  for (const env of envs) {
    env.confirmed_at ??= null;
    env.confirmed_by ??= "";
    for (const [kind, result, from, to, days, operator, note, task] of CHAINS[env.instance_id] ?? []) {
      const effective = days === null ? null : at(days, kind === "upgrade" && task ? "17:30" : "21:05");
      const recorded = days === null ? at(-120, "10:00") : new Date(Date.parse(effective!) + 3 * 60_000).toISOString();
      const affects = kind === "baseline" || result === "success";
      events.push({
        id: ++eventSeq,
        request_key: `seed:${eventSeq}`,
        instance_id: env.instance_id,
        customer_id: env.customer_id,
        customer_name: env.customer_name,
        environment: env.environment,
        environment_name: env.name,
        kind,
        result,
        from_version_id: versionByName(from)?.id ?? 0,
        to_version_id: versionByName(to)?.id ?? 0,
        from_version: from,
        to_version: to,
        effective_at: effective,
        recorded_at: recorded,
        operator,
        task_id: task ?? 0,
        note,
        affects_current: affects,
      });
      if (result === "success" && effective) Object.assign(env, { confirmed_at: effective, confirmed_by: operator });
    }
  }
}

const eventTime = (e: Row) => Date.parse(e.effective_at || e.recorded_at);
function page(rows: Row[], q: URLSearchParams) {
  const p = Math.max(1, Number(q.get("page")) || 1),
    size = Math.min(200, Math.max(1, Number(q.get("page_size")) || 20));
  return { items: clone(rows.slice((p - 1) * size, p * size)), total: rows.length };
}
const has = (v: string, q: string | null) => !q?.trim() || v.toLowerCase().includes(q.trim().toLowerCase());

function ledger(q: URLSearchParams) {
  const name = (q.get("customer") || "").trim();
  const instance = Number(q.get("instance_id")) || 0;
  const used = (q.get("historical_version") || "").trim();
  const rows = edEnvRows().filter(
    (e) =>
      (!instance || e.instance_id === instance) &&
      (!name || (q.get("customer_exact") === "1" ? e.customer_name === name : e.customer_name.includes(name))) &&
      (!q.get("environment") || e.environment === q.get("environment")) &&
      has(e.current_version, q.get("version")) &&
      (!used || events.some((x) => x.instance_id === e.instance_id && x.result === "success" && has(x.to_version, used))) &&
      (q.get("include_archived") === "1" || instance > 0 || !e.archived),
  );
  const customerId = name ? (edEnvRows().find((e) => e.customer_name === name)?.customer_id ?? 0) : 0;
  return ok({ ...page(rows, q), customer_id: customerId });
}

function history(q: URLSearchParams) {
  const instance = Number(q.get("instance_id")) || 0;
  const start = q.get("start") || "",
    end = q.get("end") || "";
  const rows = events
    .filter(
      (e) =>
        (!instance || e.instance_id === instance) &&
        has(e.customer_name, q.get("customer")) &&
        (!q.get("version")?.trim() || has(e.from_version, q.get("version")) || has(e.to_version, q.get("version"))) &&
        (!q.get("result") || e.result === q.get("result")) &&
        (!start || (e.effective_at && bjDate(e.effective_at) >= start)) &&
        (!end || (e.effective_at && bjDate(e.effective_at) <= end)),
    )
    .sort((a, b) => eventTime(b) - eventTime(a) || b.id - a.id);
  return ok(page(rows, q));
}

const upgradeTasks = () => edTasksWhere((t) => t.product_type === "ED平台" && t.task_type === "版本升级" && t.status === "completed");
function pending(q: URLSearchParams) {
  const linked = new Set(events.map((e) => e.task_id).filter(Boolean));
  const rows = upgradeTasks()
    .filter((t) => !linked.has(t.id) && has(t.customer_name, q.get("customer")))
    .sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at) || b.id - a.id);
  return ok(page(rows, q));
}

function change(d: Row, me: EdMe) {
  if (!canManage(me)) fail(403, "仅运维组成员或任务管理员可维护ED版本");
  const key = String(d.request_key || "");
  const taskId = Number(d.task_id) || 0;
  let historical = Boolean(d.historical);
  const env = edEnvRows().find((e) => e.instance_id === Number(d.instance_id));
  if (taskId) {
    const task = upgradeTasks().find((t) => t.id === taskId);
    if (!task) fail(400, "仅可核实已完成的ED升级任务");
    if (env && (env.customer_name !== task!.customer_name || env.environment !== task!.environment)) fail(400, "历史任务与所选环境客户或环境类型不一致");
    historical = true;
  }
  const same = events.find((e) => e.request_key === (taskId ? `task:${taskId}` : key));
  if (same) return ok(clone(same));
  if (d.expected_revision === undefined || d.expected_revision === null) fail(400, "缺少环境版本校验值，请刷新后重试");
  if (!["initial", "upgrade", "rollback", "correction"].includes(d.kind)) fail(400, "请选择初始登记、升级、回滚或更正");
  if (!["success", "failed", "cancelled"].includes(d.result)) fail(400, "请选择实际执行结果");
  const note = String(d.note || "").trim();
  if (!note || note.length > 4000) fail(400, "请填写变更依据或说明，最多4000个字符");
  const when = Date.parse(d.effective_at || "");
  if (!Number.isFinite(when) || when > Date.now() + 60_000) fail(400, "请选择有效的实际生效/执行时间，不能晚于当前时间");
  if (!env || env.archived) return fail(404, "客户ED环境不存在或已归档");
  const to = versionById(Number(d.to_version_id));
  if (!to) return fail(400, "请选择已登记的目标版本");
  if (d.result === "success" && !historical && to.customer_ids.length && !to.customer_ids.includes(env.customer_id)) fail(400, "目标版本不适用于当前客户");
  let from = { id: env.current_version_id, version: env.current_version };
  if (historical) {
    const old = versionById(Number(d.from_version_id));
    if (d.kind !== "initial" && !old) fail(400, "补录历史时请选择实际原版本");
    from = { id: old?.id ?? 0, version: old?.version ?? "" };
  }
  if (!historical && d.kind === "initial" && env.current_version) fail(400, "环境已有登记值，请使用更正确认并填写依据");
  if (d.result === "success" && !historical && d.kind === "upgrade" && !env.confirmed) fail(400, "请先核实环境当前版本");
  if (d.result === "success" && !historical && d.kind === "upgrade" && !to.enabled) fail(400, "目标版本已停用");
  if (d.kind === "upgrade" && from.version === to.version) fail(400, "升级前后版本相同，请核对");
  const affects = !historical && d.result === "success";
  if (affects && env.confirmed_at && when < Date.parse(env.confirmed_at)) fail(400, "该时间早于当前版本确认时间，请使用历史补录");
  if (Number(d.expected_revision) !== env.revision) fail(409, "客户ED环境版本已更新，请点击“刷新环境”核对当前版本后重试");
  const event = {
    id: ++eventSeq,
    request_key: taskId ? `task:${taskId}` : key,
    instance_id: env.instance_id,
    customer_id: env.customer_id,
    customer_name: env.customer_name,
    environment: env.environment,
    environment_name: env.name,
    kind: d.kind,
    result: d.result,
    from_version_id: from.id,
    to_version_id: to.id,
    from_version: from.version,
    to_version: to.version,
    effective_at: new Date(when).toISOString(),
    recorded_at: new Date().toISOString(),
    operator: me.name,
    task_id: taskId,
    note,
    affects_current: affects,
  };
  events.push(event);
  if (affects)
    Object.assign(env, {
      current_version_id: to.id,
      current_version: to.version,
      confirmed: true,
      confirmed_at: event.effective_at,
      confirmed_by: me.name,
      revision: env.revision + 1,
    });
  return ok(clone(event));
}

/** 版本台账的接口；客户资料里别的环境（编号不在演示台账里）的历史交回客户资料的演示数据处理，返回 undefined */
export function handleVersions(path: string, q: URLSearchParams, method: string, d: Row, me: EdMe): unknown {
  seed();
  const get = method === "GET";
  if (path === "ops/ed-versions" && get) return ok({ items: clone(edVersionDirectory) });
  if (path === "ops/ed-versions/environments" && get) return ledger(q);
  if (path === "ops/ed-versions/history" && get) {
    const instance = Number(q.get("instance_id")) || 0;
    return instance && !edEnvRows().some((e) => e.instance_id === instance) ? undefined : history(q);
  }
  if (path === "ops/ed-versions/pending" && get) return pending(q);
  if (path === "ops/ed-versions/changes" && method === "POST") return change(d, me);
  const archive = path.match(/^ops\/ed-versions\/environments\/(\d+)\/archive$/);
  if (archive && method === "PUT") {
    if (!canManage(me)) fail(403, "仅运维组成员或任务管理员可维护ED版本");
    const env = edEnvRows().find((e) => e.instance_id === Number(archive[1]));
    if (!env) return fail(404, "客户ED环境不存在或已归档");
    if (typeof d.archived !== "boolean" || d.expected_revision === undefined) fail(400, "请提交环境校验值和归档状态");
    if (Number(d.expected_revision) !== env.revision) fail(409, "任务已被其他操作更新，请刷新后重试");
    Object.assign(env, { archived: d.archived, revision: env.revision + 1 });
    return ok({ saved: true });
  }
  if (path === "ops/ed-versions" && method === "POST") {
    if (!canManage(me)) fail(403, "仅运维组成员或任务管理员可维护ED版本");
    const version = String(d.version || "").trim();
    if (!version || version.length > 128) fail(400, "请填写版本号");
    if (versionByName(version)) fail(409, "该版本号已登记，请勿重复登记");
    const now = new Date().toISOString();
    const row = {
      id: Math.max(...edVersionDirectory.map((v) => v.id)) + 1,
      version,
      notes: String(d.notes || "").trim(),
      enabled: true,
      customer_ids: Array.isArray(d.customer_ids) ? d.customer_ids.map(Number) : [],
      created_by: me.name,
      created_by_id: me.id,
      created_at: now,
      updated_at: now,
    };
    edVersionDirectory.push(row);
    return ok(clone(row));
  }
  const edit = path.match(/^ops\/ed-versions\/(\d+)$/);
  if (edit && method === "PUT") {
    if (!canManage(me)) fail(403, "仅运维组成员或任务管理员可维护ED版本");
    const row = versionById(Number(edit[1]));
    if (!row) return fail(404, "版本不存在");
    Object.assign(row, {
      notes: String(d.notes || "").trim(),
      enabled: Boolean(d.enabled),
      customer_ids: Array.isArray(d.customer_ids) ? d.customer_ids.map(Number) : [],
      updated_at: new Date().toISOString(),
    });
    return ok(clone(row));
  }
  return fail(404, "Not Found");
}
