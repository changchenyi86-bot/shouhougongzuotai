import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cachedOpsSnapshot, fetchOpsAnswers, fetchOpsAssignments, fetchOpsSnapshot, fetchOpsSync, startOpsSync } from "../api";
import LineChart, { type Series } from "./LineChart";
import {
  activityAt,
  activityPeriodRows,
  addDays,
  audienceNames,
  beijingDate,
  changeLabel,
  comparisonEntries,
  feedbackNames,
  filterEntries,
  groupRows,
  lastSevenCompleteDays,
  previousFilters,
  questionPreview,
  questionTrendRows,
  rankAssignments,
  readableMarkdown,
  remarkSafeBreaks,
  summarize,
  teamNames,
  type Audience,
  type AssignmentSnapshot,
  type Entry,
  type Feedback,
  type Filters,
  type Grain,
  type Snapshot,
  type SyncStatus,
  type Team,
} from "./data";

const n = (v: number) => v.toLocaleString("zh-CN");
const pct = (v: number | null, empty = "—") => (v === null ? empty : `${(v * 100).toFixed(1)}%`);
const slash = (d: string) => d.replace(/-/g, "/");
const TEAMS: Team[] = ["bi", "platform"];

type Period = "completeWeek" | "day" | "week" | "month" | "previous" | "all" | "custom";
const PERIODS: [Period, string][] = [
  ["completeWeek", "近 7 天（不含今天）"],
  ["day", "最近 1 天"],
  ["week", "近 7 天"],
  ["month", "近 30 天"],
  ["previous", "前 7 天"],
  ["all", "全部日期"],
  ["custom", "自定义"],
];

function Select<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <label className="ops-field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>{l}</option>
        ))}
      </select>
    </label>
  );
}

function Seg<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div className="ops-seg" role="group" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} className={value === v ? "on" : ""} aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

function Card({ title, sub, right, children, className = "" }: { title: string; sub?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`ops-card ${className}`}>
      <div className="ops-card-head">
        <div>
          <h3>{title}</h3>
          {sub && <p>{sub}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

// ---------- 数据更新 ----------
function SyncBar({ syncedAt, onUpdated, onStatus }: { syncedAt: string; onUpdated: () => void; onStatus: (s: SyncStatus | null) => void }) {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const version = useRef(syncedAt);
  const cb = useRef({ onUpdated, onStatus });
  version.current = syncedAt;
  cb.current = { onUpdated, onStatus };

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let delay = 30_000;
      try {
        const s = await fetchOpsSync();
        if (stopped) return;
        setStatus(s);
        cb.current.onStatus(s);
        if (s.busy) delay = 2_000;
        if (s.state === "succeeded" && s.syncedAt && s.syncedAt !== version.current) cb.current.onUpdated();
      } catch {
        if (!stopped) {
          setStatus({ available: false, message: "更新服务暂时不可用，请稍后重试。" });
          cb.current.onStatus(null);
        }
      }
      if (!stopped) timer = setTimeout(poll, delay);
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [starting]);

  const refresh = async () => {
    setStarting(true);
    setError("");
    try {
      const s = await startOpsSync();
      setStatus((x) => ({ ...x, ...s, busy: true }));
    } catch (e) {
      setError((e as Error).message || "更新没能启动，请重试。");
    } finally {
      setStarting(false);
    }
  };
  const busy = starting || !!status?.busy;
  const failed = !!error || status?.state === "failed";
  return (
    <div className="ops-sync">
      <div className="ops-sync-row">
        <span className="ops-schedule">{status?.schedule || "每 10 分钟检查一次，源表有新数据自动更新"}</span>
        {status && !status.automaticOnly && (
          <button className="refresh-btn" onClick={refresh} disabled={busy || !status.available}>
            {busy ? "正在更新…" : "立即更新"}
          </button>
        )}
      </div>
      <span className={`ops-sync-msg ${failed ? "error" : ""}`} role={failed ? "alert" : "status"}>
        {error || status?.message || "正在检查更新服务…"}
      </span>
    </div>
  );
}

// ---------- 指标卡 ----------
function Tile({ label, value, unit, sub, bi, platform, hero }: { label: string; value: string; unit?: string; sub: React.ReactNode; bi: string; platform: string; hero?: boolean }) {
  return (
    <div className={`tile ops-tile ${hero ? "hero" : ""}`}>
      <span className="tile-label">{label}</span>
      <b className="tile-value">{value}{unit && <small>{unit}</small>}</b>
      <span className="tile-sub">{sub}</span>
      <div className="ops-split-teams">
        <span>BI<b>{bi}</b></span>
        <span>中台<b>{platform}</b></span>
      </div>
    </div>
  );
}

// ---------- 使用趋势 ----------
const QUESTION_SERIES: Series[] = [
  { key: "biInternal", label: "BI · 内部", color: "var(--ops-1)" },
  { key: "biExternal", label: "BI · 外部", color: "var(--ops-2)" },
  { key: "platformInternal", label: "中台 · 内部", color: "var(--ops-3)" },
  { key: "platformExternal", label: "中台 · 外部", color: "var(--ops-4)" },
];
const ACTIVE_SERIES: Series[] = [
  { key: "internal", label: "内部使用名称", color: "var(--ops-1)" },
  { key: "external", label: "外部客户", color: "var(--ops-3)" },
];
const GRAINS: { value: Grain; label: string; detail: string }[] = [
  { value: "day", label: "每日", detail: "按天统计" },
  { value: "week", label: "每周", detail: "自然周 · 周一至周日" },
  { value: "month", label: "每月", detail: "自然月 · 每月 1 日至月末" },
];
const WINDOWS = [
  { days: 1, label: "日活", code: "DAU", detail: "当天" },
  { days: 7, label: "周活", code: "WAU", detail: "近 7 天" },
  { days: 30, label: "月活", code: "MAU", detail: "近 30 天" },
] as const;

function Trends({ entries, filters, coverageStart }: { entries: Entry[]; filters: Filters; coverageStart: string }) {
  const [mode, setMode] = useState<"questions" | "active">("questions");
  const [grain, setGrain] = useState<Grain>("day");
  const [hidden, setHidden] = useState<string[]>([]);
  const active = mode === "active";
  const g = GRAINS.find((x) => x.value === grain)!;
  const questions = useMemo(() => questionTrendRows(entries, filters, grain), [entries, filters, grain]);
  const data = useMemo(() => (active ? activityPeriodRows(entries, filters, grain) : questions), [active, entries, filters, grain, questions]);
  const series = active ? ACTIVE_SERIES.filter((s) => filters.audience === "all" || s.key === filters.audience) : QUESTION_SERIES;
  const shown = series.filter((s) => !hidden.includes(s.key));
  return (
    <Card
      title="使用趋势"
      sub={`${g.detail} · ${active ? "周期内按名称去重" : "单位：次"}`}
      className="ops-trend"
      right={
        <Seg label="趋势指标" value={mode} onChange={(v) => { setMode(v); setHidden([]); }} options={[["questions", "提问次数"], ["active", "活跃度"]]} />
      }
    >
      <div className="ops-row-between">
        <Seg label="统计粒度" value={grain} onChange={setGrain} options={GRAINS.map((x) => [x.value, x.label] as [Grain, string])} />
        <span className="ops-minor">{active ? "每个周期内只计一次" : <>本期合计 <b>{n(questions.reduce((t, b) => t + b.total, 0))}</b> 次</>}</span>
      </div>
      {active && (
        <div className="ops-activity">
          {WINDOWS.map((w) => {
            const a = activityAt(entries, filters, w.days);
            const complete = a.start >= coverageStart;
            return (
              <div key={w.days} className="ops-activity-card">
                <span className="ops-activity-label">{w.label}<small>{w.code} · {w.detail}</small></span>
                <span className="ops-activity-values">
                  {filters.audience !== "external" && <span><b>{complete ? a.internal : "—"}</b><small>内部名称</small></span>}
                  {filters.audience !== "internal" && <span><b>{complete ? a.external : "—"}</b><small>外部客户</small></span>}
                </span>
                <span className="ops-activity-dates">{complete ? `${a.start.slice(5).replace("-", "/")} — ${a.date.slice(5).replace("-", "/")}` : "该窗口历史数据不足"}</span>
              </div>
            );
          })}
        </div>
      )}
      <div className="ops-legend">
        {series.map((s) => (
          <button key={s.key} className={hidden.includes(s.key) ? "muted" : ""} aria-pressed={!hidden.includes(s.key)}
            onClick={() => setHidden((v) => (v.includes(s.key) ? v.filter((x) => x !== s.key) : [...v, s.key]))}>
            <i style={{ background: s.color }} />{s.label}
          </button>
        ))}
      </div>
      <LineChart data={data} series={shown} ariaLabel={`${g.label}${active ? "活跃度" : "提问次数"}趋势，${filters.start} 至 ${filters.end}`} />
      <p className="ops-foot">
        {g.detail}，只统计所选日期范围。{active ? "同一名称在同一周期只计一次，周活、月活不是日活相加。" : "提问次数按问答节点去重，点图例可隐藏曲线。"}
        {grain !== "day" && "带 * 的周期不完整，鼠标移上去看实际统计日期。"}末日只含已同步的数据。
      </p>
    </Card>
  );
}

function Composition({ rows }: { rows: Entry[] }) {
  const s = summarize(rows);
  return (
    <Card title="使用构成" sub="支持团队 × 使用来源" className="ops-composition">
      <div className="ops-big"><b>{pct(s.total ? s.external / s.total : null)}</b><span>外部提问占比</span></div>
      <ul className="legend">
        <li><i className="ops-fill-in" />内部使用</li>
        <li><i className="ops-fill-ex" />外部使用</li>
      </ul>
      {TEAMS.map((team) => {
        const t = summarize(rows.filter((r) => r.team === team));
        return (
          <div className="ops-comp-row" key={team}>
            <div className="ops-row-between"><span>{teamNames[team]}</span><b>{n(t.total)}<small> 次</small></b></div>
            <div className="split ops-split" aria-label={`${teamNames[team]}内部 ${t.internal} 次，外部 ${t.external} 次`}>
              {t.internal > 0 && <span className="seg ops-fill-in" style={{ width: `${(t.internal / t.total) * 100}%` }} />}
              {t.external > 0 && <span className="seg ops-fill-ex" style={{ width: `${(t.external / t.total) * 100}%` }} />}
            </div>
            <div className="ops-row-between ops-minor"><span>内部 {n(t.internal)}</span><span>外部 {n(t.external)}</span></div>
          </div>
        );
      })}
      <p className="ops-foot">内部 {n(s.internal)} 次 · 外部 {n(s.external)} 次</p>
    </Card>
  );
}

// ---------- 技术支持 · 负责客户活跃排名 ----------
type Sort = "questions" | "coverage" | "active" | "customers";
function SupportRanking({ entries, filters }: { entries: Entry[]; filters: Filters }) {
  const [data, setData] = useState<AssignmentSnapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("questions");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    fetchOpsAssignments()
      .then((v) => {
        if (!Array.isArray(v.assignments) || !v.queriedAt) throw new Error("任务数据格式不完整。");
        if (live) setData(v);
      })
      .catch((e: Error) => live && setError(e.message || "任务数据暂时不可用"))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [attempt]);
  const result = useMemo(() => (data ? rankAssignments(data, entries, filters) : null), [data, entries, filters]);
  const ordered = useMemo(
    () =>
      [...(result?.ranks || [])].sort((a, b) =>
        sort === "coverage" ? b.coverage - a.coverage || b.questions - a.questions
        : sort === "active" ? b.active - a.active || b.questions - a.questions
        : sort === "customers" ? b.customers.length - a.customers.length || b.questions - a.questions
        : b.questions - a.questions || b.active - a.active,
      ),
    [result, sort],
  );
  const retry = <button className="link inline" onClick={() => setAttempt((x) => x + 1)}>重试</button>;
  return (
    <Card
      title="技术支持 · 负责客户活跃排名"
      sub={`统计 ${filters.start} 至 ${filters.end} 的外部提问，按任务表当前的客户归属`}
      right={data && filters.audience !== "internal" ? <Select label="排序" value={sort} onChange={setSort} options={[["questions", "客户提问次数"], ["coverage", "活跃覆盖率"], ["active", "活跃客户数"], ["customers", "负责客户数"]]} /> : undefined}
    >
      {loading && !data ? <p className="empty">正在读取技术支持任务…</p>
      : error && !data ? <p className="error" role="alert">{error} {retry}</p>
      : result && data ? (
        <>
          {error && <p className="ops-note error" role="alert">{error}，先显示上次读到的归属。 {retry}</p>}
          <p className="ops-note">
            任务读取于 {data.queriedAt.slice(0, 16).replace("T", " ")} · 按技术支持和客户去重，不含内部值班、订阅合集、SAAS 运营群和 DEMO。当前归属不代表历史归属。
            {data.invalidRows > 0 && `另有 ${data.invalidRows} 条任务信息不全没算进来。`}
          </p>
          {filters.audience === "internal" ? (
            <p className="empty">现在选的是「内部使用」，这个排名只看外部客户提问，切换使用来源后再看。</p>
          ) : (
            TEAMS.filter((t) => filters.team === "all" || filters.team === t).map((team) => {
              const list = ordered.filter((o) => o.team === team);
              return (
                <div className="ops-team-block" key={team}>
                  <div className="ops-team-head">
                    <span className={`ops-team-mark ${team}`}>{team === "bi" ? "BI" : "中"}</span>
                    <b>{teamNames[team]}</b>
                    <span className="ops-minor">{list.length} 位技术支持 · 外部提问 {n(result.teamStats[team].external)} 次，其中 {n(result.teamStats[team].unmatched)} 次没对上当前任务</span>
                  </div>
                  {list.length ? (
                    <div className="stats-table-wrap">
                      <table className="stats-table ops-table">
                        <thead>
                          <tr><th>技术支持</th><th className="num">负责客户</th><th className="num">活跃客户</th><th className="num">活跃覆盖率</th><th className="num">客户提问</th><th /></tr>
                        </thead>
                        <tbody>
                          {list.map((o, i) => {
                            const key = o.team + ":" + o.owner;
                            const open = expanded === key;
                            return [
                              <tr key={key}>
                                <td><span className={`ops-pos ${i < 3 ? "top" : ""}`}>{String(i + 1).padStart(2, "0")}</span><b>{o.owner}</b></td>
                                <td className="num">{o.customers.length} 家</td>
                                <td className="num">{o.active} 家</td>
                                <td className="num">{(o.coverage * 100).toFixed(1)}%</td>
                                <td className="num"><b>{n(o.questions)}</b> 次</td>
                                <td className="num"><button className="link inline" aria-expanded={open} onClick={() => setExpanded(open ? null : key)}>{open ? "收起" : "看客户"}</button></td>
                              </tr>,
                              open && (
                                <tr key={key + "-d"} className="ops-sub-row">
                                  <td colSpan={6}>
                                    <div className="ops-customer-list">
                                      {o.customers.map((c) => (
                                        <div key={c.name}><span>{c.name}</span><small>{c.questions ? `${c.questions} 次 · 最近 ${c.latest}` : "本期没有对上的提问"}</small></div>
                                      ))}
                                    </div>
                                  </td>
                                </tr>
                              ),
                            ];
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : <p className="empty">这个团队没有可用的技术支持任务。</p>}
                </div>
              );
            })
          )}
          <p className="ops-foot">
            活跃客户：所选时间内在对应团队至少有一次对上的外部提问；覆盖率 = 活跃客户 ÷ 当前负责客户。名称按任务表和客服数据精确匹配，本期 {n(result.externalQuestions)} 次外部提问里有 {n(result.unmatchedQuestions)} 次没对上，可能是别名、没建任务或归属变了，不能据此认定客户不活跃。多人共同负责时分别计入，合计不能相加。
          </p>
        </>
      ) : null}
    </Card>
  );
}

// ---------- 问答排行 ----------
type Selection = { title: string; description: string; rows: Entry[] };
function RankPanel({ audience, rows, previous, comparable, filters, onSelect }: { audience: Audience; rows: Entry[]; previous: Entry[]; comparable: boolean; filters: Filters; onSelect: (s: Selection) => void }) {
  const source = rows.filter((r) => r.audience === audience);
  const before = previous.filter((r) => r.audience === audience);
  const groups = groupRows(source, before);
  const internal = audience === "internal";
  const [expanded, setExpanded] = useState<Team[]>([]);
  const unit = internal ? "个名称" : "家";
  return (
    <Card
      title={internal ? "内部团队问答情况" : "外部客户问答情况"}
      sub={`${internal ? "按使用名称（同名合并）" : "按客户名称"} · 默认前 5，点名称看问答`}
      right={<span className="ops-minor">{new Set(source.map((r) => r.entityId)).size} {unit}</span>}
    >
      {!source.length ? (
        <p className="empty">当前筛选下没有{internal ? "内部使用者" : "外部客户"}提问，可以调整使用来源或日期范围。</p>
      ) : (
        TEAMS.filter((t) => filters.team === "all" || filters.team === t).map((team) => {
          const items = groups.filter((g) => g.team === team);
          const teamRows = source.filter((r) => r.team === team);
          const total = teamRows.length;
          const open = expanded.includes(team);
          const visible = open ? items : items.slice(0, 5);
          return (
            <div className="ops-team-block" key={team}>
              <div className="ops-team-head">
                <span className={`ops-team-mark ${team}`}>{team === "bi" ? "BI" : "中"}</span>
                <b>{teamNames[team]}</b>
                <span className="ops-minor">{items.length} {unit} · {n(total)} 次</span>
              </div>
              {items.length ? (
                <div className="stats-table-wrap">
                  <table className="stats-table ops-table">
                    <thead><tr><th>{internal ? "使用名称" : "客户"}</th><th className="num">提问 / 占比</th><th className="num">活跃天数</th><th className="num">较上期</th></tr></thead>
                    <tbody>
                      {visible.map((item, i) => (
                        <tr key={item.id}>
                          <td>
                            <button className="ops-entity" onClick={() => onSelect({ title: item.name, description: `${teamNames[team]} · ${audienceNames[audience]} · ${filters.start} 至 ${filters.end}`, rows: teamRows.filter((r) => r.entityId === item.id) })}>
                              <span className={`ops-pos ${i < 3 ? "top" : ""}`}>{String(i + 1).padStart(2, "0")}</span>{item.name}
                            </button>
                          </td>
                          <td className="num"><b>{n(item.count)}</b><small>{((item.count / total) * 100).toFixed(1)}%</small></td>
                          <td className="num">{item.days.size}<small>天</small></td>
                          <td className={`num ${comparable ? (item.count >= item.previous ? "ops-up" : "ops-down") : ""}`}>{changeLabel(item.count, item.previous, comparable)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="empty">这个团队没有匹配的提问</p>}
              {items.length > 5 && (
                <div className="ops-row-between ops-minor ops-expand">
                  <span>显示 {visible.length} / {items.length} {unit}</span>
                  <button className="link inline" onClick={() => setExpanded((c) => (open ? c.filter((t) => t !== team) : [...c, team]))}>{open ? "收起为前 5" : `展开全部 ${items.length} ${unit}`}</button>
                </div>
              )}
            </div>
          );
        })
      )}
    </Card>
  );
}

// ---------- 用户反馈 ----------
function FeedbackTag({ value }: { value: Feedback }) {
  return <span className={`ops-fb ${value}`}>{feedbackNames[value]}</span>;
}
function FeedbackPanel({ rows, filters, onSelect }: { rows: Entry[]; filters: Filters; onSelect: (s: Selection) => void }) {
  const [tab, setTab] = useState<Feedback | "all">("negative");
  const s = summarize(rows);
  const list = rows.filter((r) => tab === "all" || r.feedback === tab).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  const label = tab === "all" ? "全部问答" : feedbackNames[tab];
  const scope = `${filters.start} 至 ${filters.end} · ${filters.team === "all" ? "全部团队" : teamNames[filters.team]} · ${filters.audience === "all" ? "内部与外部" : audienceNames[filters.audience]}`;
  const groups = TEAMS.flatMap((team) => (["internal", "external"] as Audience[]).map((audience) => ({ team, audience }))).filter(
    (g) => (filters.team === "all" || filters.team === g.team) && (filters.audience === "all" || filters.audience === g.audience),
  );
  return (
    <Card title="用户反馈" sub="先看参与，再看评价 · 负反馈能追到具体问答" right={<span className="ops-minor">以提问记录上的反馈为准</span>}>
      <div className="ops-fb-overview">
        <div><span className="tile-label">反馈参与率</span><b>{pct(s.feedbackRate)}</b><small>{n(s.reviewed)} / {n(s.total)} 次提问有评价</small></div>
        <div><span className="tile-label">有效评价好评率</span><b className="ops-good">{pct(s.positiveRate, "暂无评价")}</b><small>{s.positive} 正面 / {s.reviewed} 有效评价</small></div>
        <div className="ops-fb-dist">
          <div className="split ops-split">
            {(["positive", "negative", "none"] as Feedback[]).map((t) => s[t] > 0 && <span key={t} className={`seg ops-fb-${t}`} style={{ width: `${(s[t] / s.total) * 100}%` }} />)}
          </div>
          <ul className="legend">
            {(["positive", "negative", "none"] as Feedback[]).map((t) => <li key={t}><i className={`ops-fb-${t}`} />{feedbackNames[t]} <b>{n(s[t])}</b></li>)}
          </ul>
        </div>
      </div>
      <div className="stats-table-wrap">
        <table className="stats-table ops-table">
          <thead><tr><th>团队 / 来源</th><th className="num">提问</th><th className="num">正面</th><th className="num">负面</th><th className="num">未反馈</th><th className="num">参与率</th><th className="num">好评率</th></tr></thead>
          <tbody>
            {groups.map(({ team, audience }) => {
              const g = summarize(rows.filter((r) => r.team === team && r.audience === audience));
              return (
                <tr key={team + audience}>
                  <td><span className={`ops-team-mark sm ${team}`}>{team === "bi" ? "BI" : "中"}</span>{teamNames[team]} · {audienceNames[audience]}</td>
                  <td className="num">{n(g.total)}</td>
                  <td className="num">{g.positive}</td>
                  <td className="num ops-down">{g.negative}</td>
                  <td className="num">{g.none}</td>
                  <td className="num">{pct(g.feedbackRate)}</td>
                  <td className="num">{pct(g.positiveRate, "暂无")}<small>n={g.reviewed}</small></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="ops-row-between">
        <Seg label="反馈类型" value={tab} onChange={setTab} options={[["negative", `负反馈 ${s.negative}`], ["positive", `正反馈 ${s.positive}`], ["none", `未反馈 ${s.none}`], ["all", `全部 ${s.total}`]]} />
        <button className="link inline" disabled={!list.length} onClick={() => onSelect({ title: label + "明细", description: scope, rows: list })}>查看全部 {list.length} 条 ›</button>
      </div>
      {list.length ? (
        <div className="stats-table-wrap">
          <table className="stats-table ops-table ops-fb-list">
            <thead><tr><th>时间</th><th>使用者 / 客户</th><th>团队</th><th>问题</th><th>反馈</th><th /></tr></thead>
            <tbody>
              {list.slice(0, 5).map((r) => (
                <tr key={r.id}>
                  <td className="ops-time">{r.date.slice(5)}<small>{r.time.slice(0, 5)}</small></td>
                  <td>{r.name}<small>{audienceNames[r.audience]}</small></td>
                  <td>{teamNames[r.team]}</td>
                  <td className="ops-q"><span>{questionPreview(r.question)}</span></td>
                  <td><FeedbackTag value={r.feedback} /></td>
                  <td className="num"><button className="link inline" onClick={() => onSelect({ title: "问答详情", description: `${r.name} · ${teamNames[r.team]} · ${audienceNames[r.audience]}`, rows: [r] })}>看问答</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="empty">当前筛选下没有{label}，可以换个反馈类型看看。</p>}
      <p className="ops-foot">口径：1 = 正反馈，0 = 负反馈，-1 或空 = 未反馈。未反馈不计入好评率；评价样本少时不宜代表整体回答质量。</p>
    </Card>
  );
}

// ---------- 问答详情抽屉 ----------
const answerCache = new Map<string, Promise<Record<string, { text: string; truncated: boolean }>>>();
function loadAnswers(version: string, date: string) {
  const key = version + "|" + date;
  let p = answerCache.get(key);
  if (!p) {
    p = fetchOpsAnswers(date).catch((e) => {
      answerCache.delete(key);
      throw e;
    });
    answerCache.set(key, p);
  }
  return p;
}
function SafeMarkdown({ text }: { text: string }) {
  return (
    <div className="ops-md">
      <Markdown
        remarkPlugins={[remarkGfm, remarkSafeBreaks]}
        skipHtml
        components={{
          a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
          img: ({ alt }) => <span className="empty">[图片{alt ? `：${alt}` : ""}]</span>,
        }}
      >
        {readableMarkdown(text)}
      </Markdown>
    </div>
  );
}
function Answer({ id, date, version }: { id: string; date: string; version: string }) {
  const [answers, setAnswers] = useState<Record<string, { text: string; truncated: boolean }> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    loadAnswers(version, date).then((a) => live && setAnswers(a)).catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [version, date, attempt]);
  if (failed) return <p className="error">回答暂时没能加载。 <button className="link inline" onClick={() => setAttempt((x) => x + 1)}>重试</button></p>;
  if (!answers) return <p className="empty">正在读取客服回答…</p>;
  const a = answers[id];
  if (!a) return <p className="empty">这次数据里没找到这条提问的最终回答，不能据此判断有没有解决。</p>;
  return (
    <>
      <SafeMarkdown text={a.text} />
      {a.truncated && <p className="empty">回答较长，这里只显示前 60,000 字。</p>}
    </>
  );
}
function QuestionDrawer({ selection, version, onClose }: { selection: Selection | null; version: string; onClose: () => void }) {
  const [limit, setLimit] = useState(12);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    setLimit(12);
    setOpen(selection?.rows.length === 1 ? selection.rows[0].id : null);
  }, [selection]);
  useEffect(() => {
    if (!selection) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, onClose]);
  if (!selection) return null;
  const sorted = [...selection.rows].sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  const s = summarize(sorted);
  return (
    <div className="ops-drawer-mask" onClick={onClose}>
      <aside className="ops-drawer" role="dialog" aria-label={selection.title} onClick={(e) => e.stopPropagation()}>
        <div className="ops-drawer-head">
          <div>
            <h3>{selection.title}</h3>
            <p>{selection.description}</p>
          </div>
          <button className="link" aria-label="关闭" onClick={onClose}>✕</button>
        </div>
        <div className="ops-drawer-sum">
          <span><b>{n(s.total)}</b> 次提问</span><span><b>{s.positive}</b> 正面</span><span><b>{s.negative}</b> 负面</span><span><b>{s.none}</b> 未反馈</span>
        </div>
        <div className="ops-drawer-body">
          {sorted.slice(0, limit).map((r) => {
            const on = open === r.id;
            return (
              <div key={r.id} className={`ops-qa ${on ? "on" : ""}`}>
                <button className="ops-qa-head" aria-expanded={on} onClick={() => setOpen(on ? null : r.id)}>
                  <span className="ops-row-between ops-minor"><span>{r.date} {r.time}</span><FeedbackTag value={r.feedback} /></span>
                  <b>{questionPreview(r.question)}</b>
                  <span className="ops-minor">{r.name} · {teamNames[r.team]} · {audienceNames[r.audience]}</span>
                </button>
                {on && (
                  <div className="ops-qa-body">
                    {(r.question.length > 100 || /\\n|[\r\n]/.test(r.question)) && (
                      <div className="ops-qa-block"><span>完整问题</span><SafeMarkdown text={r.question} /></div>
                    )}
                    <div className="ops-qa-block"><span>客服回答</span><Answer id={r.id} date={r.date} version={version} /></div>
                    {r.feedback !== "none" && (
                      <div className={`ops-qa-block ops-comment ${r.feedback}`}><span>用户反馈</span><p>{r.comment || "没有填写反馈文字"}</p></div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {sorted.length > limit && (
            <button className="refresh-btn ops-more" onClick={() => setLimit((v) => v + 12)}>再显示 {Math.min(12, sorted.length - limit)} 条 · 还有 {sorted.length - limit} 条</button>
          )}
          {!sorted.length && <p className="empty">没有匹配的问答</p>}
        </div>
      </aside>
    </div>
  );
}

// ---------- 主体 ----------
function Dashboard({ snapshot, onUpdated }: { snapshot: Snapshot; onUpdated: () => void }) {
  const meta = snapshot.metadata;
  const ALL = snapshot.entries;
  const START = meta.firstQuestion.slice(0, 10);
  const END = meta.periodEnd;
  const [today, setToday] = useState(() => beijingDate());
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const defaults: Filters = { ...lastSevenCompleteDays(today), team: "all", audience: "all" };
  const [filters, setFilters] = useState<Filters>(defaults);
  const [period, setPeriod] = useState<Period>("completeWeek");
  const [selection, setSelection] = useState<Selection | null>(null);
  const closeDrawer = useCallback(() => setSelection(null), []);

  useEffect(() => {
    const t = setInterval(() => setToday(beijingDate()), 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (period === "custom") return;
    const week = lastSevenCompleteDays(today);
    const start = period === "completeWeek" ? week.start : period === "day" ? END : period === "month" ? addDays(END, -29) : period === "all" ? START : period === "previous" ? addDays(END, -13) : addDays(END, -6);
    const end = period === "completeWeek" ? week.end : period === "previous" ? addDays(END, -7) : END;
    setFilters((f) => (f.start === start && f.end === end ? f : { ...f, start, end }));
  }, [END, START, period, today]);

  const rows = useMemo(() => filterEntries(ALL, filters), [ALL, filters]);
  const previous = useMemo(() => comparisonEntries(ALL, filters, meta.syncedAt, meta.queriedUntilExclusive), [ALL, filters, meta.syncedAt, meta.queriedUntilExclusive]);
  const comparable = previousFilters(filters).start >= START;
  // 指标卡：总计、BI、中台并排，不受团队筛选影响；日期和使用来源筛选生效
  const ov = useMemo(() => {
    const f: Filters = { ...filters, team: "all" };
    const cur = filterEntries(ALL, f);
    const cum = filterEntries(ALL, { ...f, start: START });
    return {
      now: summarize(cur),
      before: summarize(comparisonEntries(ALL, f, meta.syncedAt, meta.queriedUntilExclusive)),
      cum: summarize(cum),
      team: Object.fromEntries(TEAMS.map((t) => [t, { now: summarize(cur.filter((r) => r.team === t)), cum: summarize(cum.filter((r) => r.team === t)) }])) as Record<Team, { now: ReturnType<typeof summarize>; cum: ReturnType<typeof summarize> }>,
    };
  }, [ALL, filters, START, meta.syncedAt, meta.queriedUntilExclusive]);

  const invalid = filters.start > filters.end;
  const checkedToday = sync?.autoCheckState === "unchanged" && !sync.busy && sync.state === "succeeded" && sync.syncedAt === meta.syncedAt && (sync.lastCheckedAt?.slice(0, 10) || "") >= today;
  const outside = filters.start < START || (period === "completeWeek" ? meta.queriedUntilExclusive.slice(0, 10) < today && !checkedToday : filters.end > END);
  const set = (k: keyof Filters, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const noExt = filters.audience === "internal";
  const noInt = filters.audience === "external";
  const down = ov.now.total < ov.before.total;

  return (
    <div className="page-panel stats ops">
      <div className="ops-status">
        <div className="ops-status-text">
          <b>智能客服 · 数据快照</b>
          <span>已核对 {n(meta.totalQuestions)} 次提问，最新提问 {meta.latestQuestion}</span>
          <small>同步于 {meta.syncedAt.slice(0, 16).replace("T", " ")}{meta.sourceType === "mysql" && meta.sourceLatestSync && ` · 源表最近入库 ${meta.sourceLatestSync.slice(0, 16)}`} · 北京时间</small>
        </div>
        <SyncBar syncedAt={meta.syncedAt} onUpdated={onUpdated} onStatus={setSync} />
      </div>

      <div className="ops-filters">
        <Select label="日期范围" value={period} onChange={setPeriod} options={PERIODS} />
        <Select label="支持团队" value={filters.team} onChange={(v) => set("team", v)} options={[["all", "全部团队"], ["bi", "BI 支持"], ["platform", "中台支持"]]} />
        <Select label="使用来源" value={filters.audience} onChange={(v) => set("audience", v)} options={[["all", "内部与外部"], ["internal", "内部使用"], ["external", "外部使用"]]} />
        {period === "custom" && (
          <>
            <label className="ops-field"><span>开始</span><input type="date" min={START} max={END} value={filters.start} onChange={(e) => e.target.value && set("start", e.target.value)} /></label>
            <label className="ops-field"><span>结束</span><input type="date" min={START} max={END} value={filters.end} onChange={(e) => e.target.value && set("end", e.target.value)} /></label>
          </>
        )}
        <span className="ops-range">{slash(filters.start)} — {slash(filters.end)}</span>
        <button className="link" onClick={() => { setFilters(defaults); setPeriod("completeWeek"); }}>重置</button>
      </div>

      {invalid || outside ? (
        <p className="ops-alert" role="alert">
          {invalid ? "结束日期不能早于开始日期，请调整日期范围。"
            : period === "completeWeek" ? `当前快照还没完整覆盖所选的 7 天（最新提问日 ${END}），请点「立即更新」或换个日期范围。`
            : `数据覆盖 ${START} 至 ${END}，请选这个范围内的日期。`}
        </p>
      ) : (
        <>
          <div className="tiles">
            <Tile hero label="本期提问" value={n(ov.now.total)} unit=" 次"
              sub={<><span className={down ? "ops-down" : "ops-up"}>{down ? "↓" : "↑"} {changeLabel(ov.now.total, ov.before.total, comparable)}</span> 较上期同等时长</>}
              bi={`${n(ov.team.bi.now.total)} 次`} platform={`${n(ov.team.platform.now.total)} 次`} />
            <Tile label="累计提问" value={n(ov.cum.total)} unit=" 次" sub={`${slash(START)} 至 ${slash(filters.end)}`}
              bi={`${n(ov.team.bi.cum.total)} 次`} platform={`${n(ov.team.platform.cum.total)} 次`} />
            <Tile label="活跃内部使用者" value={noInt ? "—" : n(ov.now.people)} unit={noInt ? "" : " 个名称"}
              sub={noInt ? "当前筛选不含内部使用" : `${n(ov.now.internal)} 次提问 · 按使用名称去重`}
              bi={noInt ? "—" : `${n(ov.team.bi.now.people)} 个`} platform={noInt ? "—" : `${n(ov.team.platform.now.people)} 个`} />
            <Tile label="活跃外部客户" value={noExt ? "—" : n(ov.now.customers)} unit={noExt ? "" : " 家"}
              sub={noExt ? "当前筛选不含外部使用" : `${n(ov.now.external)} 次提问 · 按客户名称去重`}
              bi={noExt ? "—" : `${n(ov.team.bi.now.customers)} 家`} platform={noExt ? "—" : `${n(ov.team.platform.now.customers)} 家`} />
          </div>
          <div className="ops-grid-2">
            <Trends entries={ALL} filters={filters} coverageStart={START} />
            <Composition rows={rows} />
          </div>
          <SupportRanking entries={ALL} filters={filters} />
          <div className="ops-grid-even">
            <RankPanel audience="internal" {...{ rows, previous, comparable, filters }} onSelect={setSelection} />
            <RankPanel audience="external" {...{ rows, previous, comparable, filters }} onSelect={setSelection} />
          </div>
          <FeedbackPanel rows={rows} filters={filters} onSelect={setSelection} />
          <p className="ops-foot ops-page-foot">按问答节点去重 · 北京时间 · 数据来自智能客服问答明细，只读同步</p>
        </>
      )}
      <QuestionDrawer selection={selection} version={meta.syncedAt} onClose={closeDrawer} />
    </div>
  );
}

/** 运营看板 · 智能客服（原 help-analysis 看板搬进来）。只有管理员能看。 */
const complete = (d: Snapshot | null): d is Snapshot =>
  !!d && d.metadata?.kind === "verified_snapshot" && Array.isArray(d.entries) && d.entries.length === d.metadata.totalQuestions;

export default function OpsDashboard() {
  // 这次打开工作台看过的看板数据先直接显示（12-07 每次切到看板都要重新下载、解析 6.7MB，等一两秒）
  const [snapshot, setSnapshot] = useState<Snapshot | null>(() => {
    const d = cachedOpsSnapshot();
    return complete(d) ? d : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    fetchOpsSnapshot()
      .then((d) => {
        if (!complete(d)) throw new Error("数据不完整");
        if (live) {
          setSnapshot(d);
          setError(null);
        }
      })
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [attempt]);
  const reload = useCallback(() => setAttempt((v) => v + 1), []);
  if (snapshot)
    return (
      <>
        <Dashboard snapshot={snapshot} onUpdated={reload} />
        {error && <div className="toast">新数据没能加载，先显示上次的数据。<button className="link inline" onClick={reload}>重新加载</button></div>}
      </>
    );
  return (
    <div className="page-panel">
      {error ? (
        <p className="error pad">看板数据暂时没能加载：{error} <button className="link inline" onClick={reload}>重新加载</button></p>
      ) : (
        <p className="empty pad">正在读取已核验的看板数据…</p>
      )}
    </div>
  );
}
