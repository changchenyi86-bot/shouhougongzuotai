// 运营看板 · 智能客服：统计口径从原运营看板（help-analysis 旧版）原样搬来，不要改口径。
// 每个问答节点计一次提问；if_user=0 为外部；反馈 1 正、0 负、-1/空 未反馈；DAU/WAU/MAU 为近 1/7/30 天。

export type Team = "bi" | "platform";
export type Audience = "internal" | "external";
export type Feedback = "positive" | "negative" | "none";
export type Entry = {
  id: string;
  date: string;
  time: string;
  team: Team;
  audience: Audience;
  entityId: string;
  name: string;
  feedback: Feedback;
  question: string;
  answer: string;
  comment: string;
  sessionId?: string;
};
export type Filters = { start: string; end: string; team: Team | "all"; audience: Audience | "all" };

export const teamNames: Record<Team, string> = { bi: "BI 支持", platform: "中台支持" };
export const audienceNames: Record<Audience, string> = { internal: "内部使用", external: "外部使用" };
export const feedbackNames: Record<Feedback, string> = { positive: "正面反馈", negative: "负面反馈", none: "未反馈" };

export type SnapshotMeta = {
  sourceType?: string;
  sourceName: string;
  sourceLatestSync?: string;
  kind: string;
  syncedAt: string;
  firstQuestion: string;
  latestQuestion: string;
  periodEnd: string;
  queriedUntilExclusive: string;
  totalQuestions: number;
  answerCount: number;
  answersPath: string;
};
export type Snapshot = { metadata: SnapshotMeta; entries: Entry[] };

export type SyncStatus = {
  configured?: boolean;
  available?: boolean;
  automaticOnly?: boolean;
  busy?: boolean;
  state?: string;
  message?: string;
  schedule?: string;
  syncedAt?: string;
  lastCheckedAt?: string;
  autoCheckState?: string;
};

export function addDays(date: string, days: number) {
  return new Date(Date.parse(date + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}
export function beijingDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function lastSevenCompleteDays(today: string) {
  return { start: addDays(today, -7), end: addDays(today, -1) };
}
export function dayRange(start: string, end: string) {
  const days: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    days.push(d);
    if (days.length > 370) break;
  }
  return days;
}
export function filterEntries(entries: Entry[], f: Filters) {
  return entries.filter(
    (r) => r.date >= f.start && r.date <= f.end && (f.team === "all" || r.team === f.team) && (f.audience === "all" || r.audience === f.audience),
  );
}
export function summarize(rows: Entry[]) {
  const positive = rows.filter((r) => r.feedback === "positive").length;
  const negative = rows.filter((r) => r.feedback === "negative").length;
  const reviewed = positive + negative;
  return {
    total: rows.length,
    internal: rows.filter((r) => r.audience === "internal").length,
    external: rows.filter((r) => r.audience === "external").length,
    people: new Set(rows.filter((r) => r.audience === "internal").map((r) => r.entityId)).size,
    customers: new Set(rows.filter((r) => r.audience === "external").map((r) => r.entityId)).size,
    positive,
    negative,
    none: rows.length - reviewed,
    reviewed,
    feedbackRate: rows.length ? reviewed / rows.length : null,
    positiveRate: reviewed ? positive / reviewed : null,
  };
}
export type Summary = ReturnType<typeof summarize>;

export function previousFilters(f: Filters): Filters {
  const days = dayRange(f.start, f.end).length;
  return { ...f, start: addDays(f.start, -days), end: addDays(f.start, -1) };
}
/** 上期同等时长：若本期截到同步当天，上期末日也只算到同一时刻。 */
export function comparisonEntries(entries: Entry[], f: Filters, syncedAt: string, queriedUntilExclusive?: string) {
  const before = previousFilters(f);
  const rows = filterEntries(entries, before);
  const boundary = queriedUntilExclusive || syncedAt;
  if (f.end !== boundary.slice(0, 10)) return rows;
  const cutoff = boundary.slice(11, 19);
  return rows.filter((r) => r.date < before.end || (queriedUntilExclusive ? r.time < cutoff : r.time <= cutoff));
}
export function changeLabel(current: number, previous: number, comparable = true) {
  if (!comparable) return "对比数据不足";
  if (!previous) return current ? "新增" : "持平";
  const v = ((current - previous) / previous) * 100;
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
}
export type Group = { id: string; name: string; team: Team; audience: Audience; count: number; days: Set<string>; negative: number; previous: number };
export function groupRows(rows: Entry[], previous: Entry[]) {
  const map = new Map<string, Group>();
  rows.forEach((r) => {
    const key = r.team + ":" + r.entityId;
    const item = map.get(key) || { id: r.entityId, name: r.name, team: r.team, audience: r.audience, count: 0, days: new Set<string>(), negative: 0, previous: 0 };
    item.count++;
    item.days.add(r.date);
    if (r.feedback === "negative") item.negative++;
    map.set(key, item);
  });
  previous.forEach((r) => {
    const item = map.get(r.team + ":" + r.entityId);
    if (item) item.previous++;
  });
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh"));
}

export type Grain = "day" | "week" | "month";
function period(date: string, grain: Grain) {
  if (grain === "day") return { start: date, end: date };
  if (grain === "week") {
    const offset = (new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7;
    const start = addDays(date, -offset);
    return { start, end: addDays(start, 6) };
  }
  const [year, month] = date.split("-").map(Number);
  return { start: date.slice(0, 7) + "-01", end: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
}
export type Bucket = {
  date: string;
  label: string;
  start: string;
  end: string;
  partial: boolean;
  tooltipLabel: string;
  total: number;
  biInternal: number;
  biExternal: number;
  platformInternal: number;
  platformExternal: number;
};
export function questionTrendRows(entries: Entry[], f: Filters, grain: Grain) {
  const buckets = new Map<string, Bucket>();
  for (let cursor = f.start; cursor <= f.end; ) {
    const p = period(cursor, grain);
    const start = p.start < f.start ? f.start : p.start;
    const end = p.end > f.end ? f.end : p.end;
    const partial = start !== p.start || end !== p.end;
    const label = grain === "month" ? p.start.slice(0, 7).replace("-", "/") : p.start.slice(5).replace("-", "/") + (grain === "week" ? "周" : "");
    const tooltipLabel =
      grain === "day" ? start : `${grain === "week" ? "自然周" : "自然月"} ${p.start} — ${p.end}${partial ? `\n实际统计 ${start} — ${end}（部分周期）` : ""}`;
    buckets.set(p.start, { date: p.start, label: label + (partial ? "*" : ""), start, end, partial, tooltipLabel, total: 0, biInternal: 0, biExternal: 0, platformInternal: 0, platformExternal: 0 });
    cursor = addDays(p.end, 1);
  }
  for (const row of filterEntries(entries, f)) {
    const bucket = buckets.get(period(row.date, grain).start)!;
    bucket.total++;
    if (row.team === "bi") {
      if (row.audience === "internal") bucket.biInternal++;
      else bucket.biExternal++;
    } else if (row.audience === "internal") bucket.platformInternal++;
    else bucket.platformExternal++;
  }
  return [...buckets.values()];
}
export function activityPeriodRows(entries: Entry[], f: Filters, grain: Grain) {
  return questionTrendRows(entries, f, grain).map((bucket) => {
    const stats = summarize(filterEntries(entries, { ...f, start: bucket.start, end: bucket.end }));
    return { ...bucket, internal: stats.people, external: stats.customers };
  });
}
export function activityAt(entries: Entry[], f: Filters, days: 1 | 7 | 30, date = f.end) {
  const start = addDays(date, 1 - days);
  const stats = summarize(filterEntries(entries, { ...f, start, end: date }));
  return { date, start, internal: stats.people, external: stats.customers, questions: stats.total };
}

// ---- 技术支持 · 负责客户活跃排名（按任务表当前归属） ----
export type Assignment = { team: Team; owner: string; customer: string };
export type AssignmentSnapshot = { queriedAt: string; assignments: Assignment[]; invalidRows: number };
export type OwnerCustomer = { name: string; questions: number; latest: string };
export type OwnerRank = { team: Team; owner: string; customers: OwnerCustomer[]; active: number; questions: number; coverage: number };
export function rankAssignments(data: AssignmentSnapshot, entries: Entry[], filters: Filters) {
  const clients = new Map<string, Set<string>>();
  for (const a of data.assignments) {
    if (filters.team !== "all" && a.team !== filters.team) continue;
    const name = a.customer.trim();
    const owner = a.owner.trim();
    if (!name || !owner) continue;
    const key = `${a.team}\0${owner}`;
    if (!clients.has(key)) clients.set(key, new Set());
    clients.get(key)!.add(name);
  }
  const questionMap = new Map<string, { ids: Set<string>; latest: string }>();
  let externalQuestions = 0;
  let unmatchedQuestions = 0;
  const teamStats = { bi: { external: 0, unmatched: 0 }, platform: { external: 0, unmatched: 0 } };
  const eligible = new Set(data.assignments.map((a) => `${a.team}\0${a.customer.trim()}`));
  for (const row of entries) {
    if (row.audience !== "external" || filters.audience === "internal" || (filters.team !== "all" && row.team !== filters.team) || row.date < filters.start || row.date > filters.end)
      continue;
    externalQuestions++;
    teamStats[row.team].external++;
    const key = `${row.team}\0${row.name.trim()}`;
    if (!eligible.has(key)) {
      unmatchedQuestions++;
      teamStats[row.team].unmatched++;
    }
    const v = questionMap.get(key) || { ids: new Set<string>(), latest: "" };
    v.ids.add(row.id);
    const time = `${row.date} ${row.time}`;
    if (time > v.latest) v.latest = time;
    questionMap.set(key, v);
  }
  const ranks: OwnerRank[] = [];
  for (const [key, names] of clients) {
    const [team, owner] = key.split("\0") as [Team, string];
    const customers = [...names]
      .map((name) => {
        const v = questionMap.get(`${team}\0${name}`);
        return { name, questions: v?.ids.size || 0, latest: v?.latest || "" };
      })
      .sort((a, b) => b.questions - a.questions || a.name.localeCompare(b.name, "zh-CN"));
    const active = customers.filter((x) => x.questions > 0).length;
    ranks.push({ team, owner, customers, active, questions: customers.reduce((n, x) => n + x.questions, 0), coverage: active / customers.length });
  }
  ranks.sort((a, b) => b.questions - a.questions || b.active - a.active || a.owner.localeCompare(b.owner, "zh-CN"));
  return { ranks, externalQuestions, unmatchedQuestions, teamStats };
}

// ---- 问题和回答文字：源表把换行存成字面 \n，显示前还原（代码里的转义保持不变） ----
const breaks = (text: string) => text.replace(/(?<!\\)\\r\\n|(?<!\\)\\[nr]/g, "\n");
const pathPattern = String.raw`\b[A-Za-z]:\\[A-Za-z_][A-Za-z0-9_.-]+(?:\\(?!n(?:\\n|$)|r(?:\\n|$))[^\s\x22\x27\x60<>\\]+)*`;
function outside(text: string, pattern: RegExp, transform: (part: string) => string, protectedPart: (m: RegExpMatchArray) => string = (m) => m[0]) {
  let result = "";
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    result += transform(text.slice(at, match.index)) + protectedPart(match);
    at = match.index! + match[0].length;
  }
  return result + transform(text.slice(at));
}
function codeBreaks(text: string) {
  const quoted = new RegExp(String.raw`"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|` + pathPattern, "g");
  return outside(text, quoted, (part) => breaks(part).replace(/(?<=\s)\\\\n(?=\s|[A-Za-z-])/g, "\\\n"));
}
export function readableMarkdown(text: string) {
  if (/[\r\n]/.test(text) || !/(?<!\\)\\[nr]/.test(text)) return text;
  const tokens = new RegExp(String.raw`(\x60{3,}|~{3,})([\s\S]*?)\1|(\x60+)([^\r\n]*?)\3|` + pathPattern, "g");
  return outside(text, tokens, breaks, (match) => (match[1] ? match[1] + codeBreaks(match[2]) + match[1] : match[0]));
}
export function questionPreview(text: string) {
  return readableMarkdown(text).replace(/\s+/g, " ").trim();
}
type MdNode = { type: string; value?: string; children?: MdNode[] };
/** 把回答里的 <br> 当换行，其他 HTML 一律不渲染 */
export function remarkSafeBreaks() {
  return function transform(node: MdNode) {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type === "html" && /^<br\s*\/?\s*>$/i.test(child.value || "")) return [{ type: "break" }];
      transform(child);
      return [child];
    });
  };
}
