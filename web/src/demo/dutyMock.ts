// 演示模式：值班排班的虚构数据。规则照旧系统：技术支持班 08:30 到次日 08:30、运维班按自然日、电话值班按月。
import { MockHttpError } from "./httpError";

type Row = Record<string, any>;
export type DutyUser = { id: number; name: string; org_group: string };

const BJ = 8 * 3600_000;
const todayBJ = () => new Date(Date.now() + BJ).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
const now = () => new Date().toISOString();
const ok = (data: unknown) => ({ data, error: null });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fail = (status: number, msg: string): never => {
  throw new MockHttpError(status, msg);
};

let users: DutyUser[] = [];
let shifts: Row[] = [];
let leaves: Row[] = [];
let phones: Row[] = [];
let swaps: Row[] = [];
let seq = 1000;
let token = "";

const nameOf = (id: number) => users.find((u) => u.id === id)?.name ?? "";
const groupIds = (g: string) => users.filter((u) => u.org_group === g).map((u) => u.id);
const onLeave = (id: number, day: string) => leaves.some((l) => l.user_id === id && l.start_date <= day && l.end_date >= day);

function seed(list: DutyUser[], meId: number) {
  if (users.length) return;
  users = list;
  const today = todayBJ();
  const sup = groupIds("技术支持组");
  const ops = groupIds("运维组");
  const t = today.slice(0, 7);
  const y = Number(t.slice(0, 4));
  for (let i = -45, n = 0; i <= 60; i++, n++) {
    const day = addDays(today, i);
    const mk = (type: string, id: number) =>
      shifts.push({ id: ++seq, date: day, shift_type: type, engineer_id: id, engineer: nameOf(id), note: "", updated_at: now(), updated_by: "李四" });
    mk("support", sup[n % sup.length]);
    if (ops.length) mk("ops", ops[Math.floor(n / 7) % ops.length]);
  }
  const leave = (id: number, from: number, to: number, type: string, note = "") =>
    leaves.push({ id: ++seq, user_id: id, user_name: nameOf(id), start_date: addDays(today, from), end_date: addDays(today, to), type, note });
  leave(sup[1], 5, 6, "annual", "回老家");
  leave(sup[2], -3, -3, "sick");
  if (ops[0]) leave(ops[0], 12, 12, "personal", "上午办事");
  for (const yy of [y, y + 1])
    for (let m = 1; m <= 12; m++) {
      const ym = `${yy}-${String(m).padStart(2, "0")}`;
      if (ym > `${y + 1}-03`) break;
      const id = sup[(m + yy) % sup.length];
      phones.push({ year_month: ym, engineer_id: id, engineer: nameOf(id), note: "" });
    }
  // 换班：一条别人找我（等我回复），一条我找别人（等对方），一条已经换过的
  const me = meId;
  const firstOf = (id: number, from: number) => shifts.find((s) => s.engineer_id === id && s.shift_type === "support" && s.date >= addDays(today, from));
  const swap = (a: Row | undefined, b: Row | undefined, status: string, ago: number) => {
    if (!a || !b) return;
    swaps.push({
      id: ++seq, shift_id: a.id, target_shift_id: b.id, requester_id: a.engineer_id, target_user_id: b.engineer_id, status,
      created_at: new Date(Date.now() - ago * 3600_000).toISOString(), updated_at: new Date(Date.now() - ago * 1800_000).toISOString(),
      shift_date: a.date, shift_type: a.shift_type, target_shift_date: b.date, target_shift_type: b.shift_type,
      requester_name: nameOf(a.engineer_id), target_user_name: nameOf(b.engineer_id),
    });
  };
  swap(firstOf(sup[2], 3), firstOf(me, 3), "pending", 2);
  swap(firstOf(me, 9), firstOf(sup[3], 9), "pending", 5);
  const past = shifts.find((s) => s.engineer_id === sup[4] && s.date >= addDays(today, -20));
  const pastMine = shifts.find((s) => s.engineer_id === me && s.date >= addDays(today, -20));
  swap(pastMine, past, "approved", 400);
}

function saveLeave(d: Row, me: DutyUser) {
  if (!d.start_date || !d.end_date) fail(400, "missing start/end");
  if (d.start_date > d.end_date) fail(400, "start_date must be <= end_date");
  const uid = Number(d.user_id) || me.id;
  if (!users.some((u) => u.id === uid)) fail(400, "invalid user_id");
  const row = { user_id: uid, user_name: nameOf(uid), start_date: d.start_date, end_date: d.end_date, type: d.type || "other", note: d.note ?? "" };
  if (d.id) {
    const l = leaves.find((x) => x.id === d.id) ?? fail(404, "leave not found");
    Object.assign(l, row);
    return ok(clone(l));
  }
  const l = { id: ++seq, ...row };
  leaves.push(l);
  return ok(clone(l));
}

function deleteLeave(id: number) {
  leaves = leaves.filter((l) => l.id !== id);
  return ok("ok");
}

function autoSchedule(d: Row, dry: boolean) {
  if (!dry && d.preview_token !== token) fail(409, "预览已过期，请重新预览后再确认");
  const members = groupIds(String(d.org_group || "")).filter((id) => !(d.exclude_user_ids ?? []).includes(id));
  const order: number[] = d.ordered_user_ids?.length ? d.ordered_user_ids : members;
  if (!order.length) fail(400, "没有可排班的人");
  const skip = new Set<string>(d.exclude_dates ?? []);
  const plan: Row[] = [];
  let k = d.ordered_user_ids?.length ? 0 : Number(d.seed ?? 0) % order.length;
  const count = new Map<number, number>();
  for (let day = d.start; day <= d.end; day = addDays(day, 1)) {
    const cur = shifts.find((s) => s.date === day && s.shift_type === d.shift_type);
    const base = { date: day, shift_type: d.shift_type, prev_engineer_id: cur?.engineer_id, prev_engineer: cur?.engineer };
    if (skip.has(day)) {
      plan.push({ ...base, action: cur && !d.fill_empty_only ? "clear" : "skip_excluded", reason: "不排的日期" });
      continue;
    }
    if (cur && d.fill_empty_only) {
      plan.push({ ...base, action: "keep_existing", engineer_id: cur.engineer_id, engineer: cur.engineer });
      continue;
    }
    let pick = 0;
    for (let i = 0; i < order.length && !pick; i++) {
      const id = order[(k + i) % order.length];
      if (!onLeave(id, day)) {
        pick = id;
        k = (k + i + 1) % order.length;
      }
    }
    if (!pick) plan.push({ ...base, action: "unavailable", reason: "能排的人这天都请假" });
    else {
      plan.push({ ...base, action: "assign", engineer_id: pick, engineer: nameOf(pick), reason: isWeekend(day) ? "周末" : "" });
      count.set(pick, (count.get(pick) ?? 0) + 1);
    }
  }
  const assigned = plan.filter((p) => p.action === "assign").length;
  const summary = {
    total_days: plan.length,
    assigned,
    skipped: plan.filter((p) => p.action === "skip_excluded" || p.action === "keep_existing").length,
    unfilled: plan.filter((p) => p.action === "unavailable").length,
    warnings: plan.filter((p) => p.action === "unavailable").map((p) => `${p.date} 没人能排`),
  };
  if (dry) {
    token = Math.random().toString(16).slice(2).padEnd(16, "0");
    const since = addDays(todayBJ(), -28);
    const history_stats = members.map((id) => {
      const mine = shifts.filter((s) => s.engineer_id === id && s.shift_type === d.shift_type && s.date >= since && s.date < todayBJ());
      return { user_id: id, name: nameOf(id), duties: mine.length, weekend: mine.filter((s) => isWeekend(s.date)).length };
    });
    return ok({ seed: Number(d.seed ?? 0), preview_token: token, summary, plan, history_stats });
  }
  for (const p of plan) {
    const i = shifts.findIndex((s) => s.date === p.date && s.shift_type === p.shift_type);
    if (p.action === "assign") {
      const row = { date: p.date, shift_type: p.shift_type, engineer_id: p.engineer_id, engineer: p.engineer, note: "", updated_at: now(), updated_by: "自动排班" };
      if (i >= 0) Object.assign(shifts[i], row);
      else shifts.push({ id: ++seq, ...row });
    } else if (p.action === "clear" && i >= 0) shifts.splice(i, 1);
  }
  token = "";
  return ok(summary);
}

export function handleDuty(path: string, query: URLSearchParams, method: string, d: Row, list: DutyUser[], me: DutyUser): unknown {
  seed(list, me.id);
  const isGet = method === "GET";
  if (path === "duty/range-view" && isGet) {
    const start = query.get("start") ?? "";
    const end = query.get("end") ?? "";
    return ok({
      shifts: clone(shifts.filter((s) => s.date >= start && s.date <= end)),
      leaves: clone(leaves.filter((l) => l.end_date >= start && l.start_date <= end)),
      phone_duty: clone(phones.filter((p) => p.year_month >= start.slice(0, 7) && p.year_month <= end.slice(0, 7))),
    });
  }
  if (path === "duty/me" && isGet) {
    const from = query.get("start") ?? addDays(todayBJ(), -1);
    const to = query.get("end") ?? "9999-12-31";
    return ok(clone(shifts.filter((s) => s.engineer_id === me.id && s.date >= from && s.date <= to).sort((a, b) => a.date.localeCompare(b.date))));
  }
  if (path === "duty/phone/list" && isGet) {
    const from = query.get("year_from") ?? "";
    const to = query.get("year_to") ?? "";
    return ok(clone(phones.filter((p) => p.year_month.slice(0, 4) >= from && p.year_month.slice(0, 4) <= to)));
  }
  if (path === "duty/phone/batch" && method === "PUT") {
    const items: Row[] = d.items ?? [];
    if (!items.length) fail(400, "items required");
    for (const it of items) {
      phones = phones.filter((p) => p.year_month !== it.year_month);
      if (it.engineer_id) phones.push({ year_month: it.year_month, engineer_id: it.engineer_id, engineer: nameOf(it.engineer_id), note: it.note ?? "" });
    }
    return ok("ok");
  }
  if ((path === "duty/leave" || path === "admin/duty/leave") && method === "POST") return saveLeave(d, me);
  const lm = path.match(/^(?:admin\/)?duty\/leave\/(\d+)$/);
  if (lm && method === "DELETE") return deleteLeave(Number(lm[1]));
  if (path === "duty/swap/me" && isGet) return ok(clone(swaps.filter((s) => s.requester_id === me.id || s.target_user_id === me.id)));
  if (path === "admin/duty/swap/pending" && isGet) return ok(clone(swaps.filter((s) => s.status === "pending")));
  if (path === "duty/swap" && method === "POST") {
    const a = shifts.find((s) => s.id === d.shift_id) ?? fail(400, "invalid duty swap request: 班次不存在");
    const b = shifts.find((s) => s.id === d.target_shift_id) ?? fail(400, "invalid duty swap request: 对方的班不存在");
    if (swaps.some((s) => s.status === "pending" && [s.shift_id, s.target_shift_id].some((id) => id === a.id || id === b.id)))
      fail(500, "服务内部错误，请稍后重试");
    const row = {
      id: ++seq, shift_id: a.id, target_shift_id: b.id, requester_id: me.id, target_user_id: b.engineer_id, status: "pending",
      created_at: now(), updated_at: now(), shift_date: a.date, shift_type: a.shift_type, target_shift_date: b.date,
      target_shift_type: b.shift_type, requester_name: me.name, target_user_name: b.engineer,
    };
    swaps.push(row);
    return ok(clone(row));
  }
  const sm = path.match(/^duty\/swap\/(\d+)\/(accept|reject|cancel)$/);
  if (sm && method === "POST") {
    const s = swaps.find((x) => x.id === Number(sm[1])) ?? fail(404, "request not found");
    if (s.status !== "pending") fail(400, "request is not pending");
    s.status = sm[2] === "accept" ? "approved" : sm[2] === "reject" ? "rejected" : "cancelled";
    s.updated_at = now();
    if (sm[2] === "accept") {
      const a = shifts.find((x) => x.id === s.shift_id);
      const b = shifts.find((x) => x.id === s.target_shift_id);
      if (a && b) {
        [a.engineer_id, b.engineer_id] = [b.engineer_id, a.engineer_id];
        [a.engineer, b.engineer] = [b.engineer, a.engineer];
        a.note = b.note = "换班";
      }
    }
    return ok("ok");
  }
  if (path === "admin/duty/shift" && method === "POST") {
    const i = shifts.findIndex((s) => s.date === d.date && s.shift_type === d.shift_type);
    if (!d.engineer_id) {
      if (i >= 0) shifts.splice(i, 1);
      return ok(null);
    }
    const row = { date: d.date, shift_type: d.shift_type, engineer_id: d.engineer_id, engineer: nameOf(d.engineer_id), note: d.note ?? "", updated_at: now(), updated_by: me.name };
    if (i >= 0) Object.assign(shifts[i], row);
    else shifts.push({ id: ++seq, ...row });
    return ok(clone(shifts.find((s) => s.date === d.date && s.shift_type === d.shift_type)));
  }
  const dm = path.match(/^admin\/duty\/shift\/(\d+)$/);
  if (dm && method === "DELETE") {
    shifts = shifts.filter((s) => s.id !== Number(dm[1]));
    return ok("ok");
  }
  if (path === "admin/duty/auto-schedule" && method === "POST") return autoSchedule(d, query.get("dry_run") === "1");
  if (path === "admin/duty/template") fail(400, "演示里不能下载模板，接上旧系统后会下载旧系统现成的 Excel 模板");
  if (path === "admin/duty/import") fail(400, "演示里不导入文件；接上旧系统后会逐行校验，有一行不对就一行都不导");
  throw new MockHttpError(404, "Not Found");
}
