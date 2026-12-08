// 人员投入：上面「人员登记工时」图（按天 / 周 / 月，柱状对比 / 趋势对比，点日期选周期），
// 下面「人员投入与登记工时饱和度」表（整个期间或所选周期），照旧系统 WorkTaskMemberTrendChart + WorkTaskMemberEffortPanel
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { WorkTask } from "../api";
import { MemberChart, type TipLine } from "./charts";
import { MemberOverdueDialog, PeriodPicker } from "./TeamDialogs";
import {
  GRAIN_LABEL,
  allocateColors,
  fallbackEffortTrend,
  fetchEffortTrend,
  fetchMemberLoad,
  fmtHours,
  loadConflicts,
  memberAxisMax,
  memberColor,
  periodLabel,
  trendMemberNames,
  type AnalyticsLoad,
  type Drilldown,
  type EffortTrend,
  type Grain,
  type MemberOverdueView,
  type TrendMember,
  type TrendPoint,
  type WorkTaskCapacity,
} from "./api";

export type PersonnelOverview = {
  members: AnalyticsLoad[];
  actualHours: number;
  completedCount: number;
  capacity?: WorkTaskCapacity;
  start: string;
  end: string;
  onDrilldown: (t: Drilldown) => void;
  onOpenTask: (t: WorkTask) => void;
};

export function MemberTrend({
  points,
  monthly,
  range,
  effortTrend,
  overview,
}: {
  points: TrendPoint[];
  monthly: boolean;
  range: string;
  effortTrend?: EffortTrend;
  overview: PersonnelOverview;
}) {
  const automatic = useMemo(() => effortTrend || fallbackEffortTrend(points, monthly), [effortTrend, points, monthly]);
  const [grain, setGrain] = useState<"auto" | Grain>("auto");
  const [mode, setMode] = useState<"composition" | "compare">("composition");
  const [remote, setRemote] = useState<{ key: string; data: EffortTrend | null; error: string }>({ key: "", data: null, error: "" });
  const requestKey = `${automatic.start}:${automatic.end}:${grain}`;
  const stamp = effortTrend?.as_of;
  useEffect(() => {
    if (grain === "auto") return;
    let stop = false;
    setRemote((old) => ({ key: requestKey, data: old.key === requestKey ? old.data : null, error: "" }));
    fetchEffortTrend(automatic.start, automatic.end, grain)
      .then((d) => !stop && setRemote({ key: requestKey, data: d, error: "" }))
      .catch((e: Error) => !stop && setRemote((old) => ({ ...old, key: requestKey, error: e.message || "趋势加载失败" })));
    return () => {
      stop = true;
    };
  }, [requestKey, stamp, grain, automatic.start, automatic.end]);
  const trend = grain === "auto" ? automatic : remote.key === requestKey ? remote.data : null;
  const error = grain !== "auto" && remote.key === requestKey ? remote.error : "";
  const scope = `${overview.start}:${overview.end}:${trend?.start}:${trend?.end}:${trend?.grain}`;
  const memberScope = `${automatic.start}:${automatic.end}`;
  const [hidden, setHidden] = useState<{ scope: string; names: string[] }>({ scope: "", names: [] });
  const hiddenNames = hidden.scope === memberScope ? hidden.names : [];
  const [selected, setSelected] = useState<{ scope: string; date: string } | null>(null);
  useEffect(() => {
    setSelected(null);
    setGrain("auto");
  }, [automatic.start, automatic.end, overview.start, overview.end]);
  const personnel = useRef<HTMLDivElement>(null);

  const past = useMemo(() => (trend?.points || []).filter((p) => !p.future), [trend]);
  const names = useMemo(() => trendMemberNames(past), [past]);
  allocateColors(names);
  const missingBreakdown = past.some((p) => p.actual_hours > 0 && !p.members?.length);
  const hasData = past.some((p) => p.actual_hours || p.completed_count);
  const axisMax = trend ? memberAxisMax(trend.points) : 1;
  const lastPast = [...(trend?.points || [])].reverse().find((p) => !p.future) || trend?.points[0];
  const period = (selected?.scope === scope ? trend?.points.find((p) => p.date === selected.date) : undefined) || lastPast;
  const periodIndex = period && trend ? trend.points.findIndex((p) => p.date === period.date) : -1;
  const unit = trend?.grain === "day" ? "天" : trend?.grain === "week" ? "周" : "月";
  const selectIndex = (i: number) => {
    const p = trend?.points[i];
    if (p) setSelected({ scope, date: p.date });
  };
  const chosen = selected?.scope === scope ? trend?.points.find((p) => p.date === selected.date) : undefined;
  const chosenFrom = chosen?.period_start || chosen?.date || "",
    chosenTo = chosen?.period_end || chosen?.date || "";
  const grainText = trend ? `${GRAIN_LABEL[trend.grain]}统计` : "加载中";
  const shown = names.filter((n) => !hiddenNames.includes(n));
  const values = (name: string) => past.map((p) => (p.actual_hours > 0 && !p.members?.length ? null : p.members?.find((m) => m.name === name)?.actual_hours || 0));
  const toggle = (name: string) => {
    const next = hiddenNames.includes(name) ? hiddenNames.filter((n) => n !== name) : [...hiddenNames, name];
    if (next.length < names.length) setHidden({ scope: memberScope, names: next });
  };
  const tip = (i: number): { title: string; lines: TipLine[]; extra?: string[] } => {
    const p = past[i];
    return {
      title: `${p.period_start || p.date} 至 ${p.period_end || p.date}`,
      lines: shown
        .map((n) => ({ n, v: p.members?.find((m) => m.name === n)?.actual_hours || 0 }))
        .filter((x) => mode === "compare" || x.v > 0)
        .map((x) => ({ color: memberColor(x.n), label: x.n, value: `${fmtHours(x.v)} 小时` })),
      extra: [`团队登记合计：${fmtHours(p.actual_hours)} 小时`, `完成任务：${p.completed_count} 条`, ...(p.partial ? ["当前周期更新中"] : p.clipped ? ["仅统计所选日期范围"] : [])],
    };
  };
  const btn = "tm-mini-btn";
  return (
    <>
      <section aria-label="人员登记工时" className="dt-card tm-card">
        <header className="tm-card-head">
          <div>
            <h4 className="tm-h4">人员登记工时</h4>
            <p className="tm-muted">
              日期范围：{range} · {grainText} · 上海时区
            </p>
          </div>
          <div aria-label="工时趋势汇总粒度" className="tm-switch">
            {(["day", "week", "month"] as const).map((v) => {
              const on = (grain === "auto" ? automatic.grain : grain) === v;
              return (
                <button
                  key={v}
                  type="button"
                  aria-pressed={on}
                  className={on ? "on" : ""}
                  onClick={() => {
                    setGrain(v);
                    setSelected(null);
                  }}
                >
                  {GRAIN_LABEL[v]}
                </button>
              );
            })}
          </div>
        </header>
        <div className="tm-row-between">
          <div aria-label="工时趋势视图" className="tm-seg">
            {(["composition", "compare"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={mode === v} className={mode === v ? "on" : ""} onClick={() => setMode(v)}>
                {v === "composition" ? "柱状对比" : "趋势对比"}
              </button>
            ))}
          </div>
          {chosen && (
            <p aria-live="polite" className="tm-accent-text">
              已选 {chosen.period_start || chosen.date}
              {chosen.period_end && chosen.period_end !== chosen.period_start ? ` 至 ${chosen.period_end}` : ""}
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
        {!trend ? (
          <p role="status" className="tm-empty">
            {error ? "当前粒度暂时无法显示，可选择其他粒度" : "加载工时趋势…"}
          </p>
        ) : !hasData ? (
          <p className="tm-empty boxed">所选期间暂无完成记录</p>
        ) : (
          <>
            {missingBreakdown && (
              <p role="status" className="tm-amber">
                部分周期缺少人员明细，请刷新核对；总工时仍按原工单汇总。
              </p>
            )}
            <div aria-label="人员工时图例" className="tm-legend">
              {names.map((n) => (
                <button key={n} type="button" aria-pressed={!hiddenNames.includes(n)} className={hiddenNames.includes(n) ? "off" : ""} onClick={() => toggle(n)}>
                  <i aria-hidden="true" style={{ background: memberColor(n) }} />
                  {n}
                </button>
              ))}
            </div>
            {!names.length ? (
              <p className="tm-empty">缺少个人工时明细</p>
            ) : (
              <MemberChart
                labels={past.map((p) => periodLabel(p, trend.grain))}
                series={shown.map((n) => ({ name: n, color: memberColor(n), values: values(n) }))}
                muted={past.map((p) => Boolean(p.partial))}
                mode={mode}
                axisMax={axisMax}
                selected={chosen ? past.findIndex((p) => p.date === chosen.date) : -1}
                ariaLabel={`人员登记工时（${grainText}，${range}，上海时区）`}
                tip={tip}
                onPick={(i) => {
                  const p = past[i];
                  if (!p) return;
                  setSelected({ scope, date: p.date });
                  requestAnimationFrame(() => personnel.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }));
                }}
              />
            )}
            <p className="tm-muted tm-gap-top">
              {mode === "composition" ? "每人一根独立柱，柱高对应登记工时。" : "点击姓名筛选人员，比较工时变化。"}
              {past.some((p) => p.partial) ? (mode === "composition" ? "浅色柱表示当前周期更新中。" : "三角点表示当前周期更新中。") : ""}
              点击日期，下方人员投入同步切换。
            </p>
          </>
        )}
      </section>
      <div ref={personnel}>
        <MemberEffort
          overview={overview}
          members={chosen?.members || (chosen ? [] : overview.members)}
          actualHours={chosen ? chosen.actual_hours : overview.actualHours}
          completedCount={chosen ? chosen.completed_count : overview.completedCount}
          label={chosen ? `${trend?.grain === "day" ? "单日" : trend?.grain === "week" ? "单周" : "单月"} · ${chosenFrom === chosenTo ? chosenFrom : `${chosenFrom} 至 ${chosenTo}`}` : `整个期间 · ${range}`}
          range={chosen ? { start: chosenFrom, end: chosenTo } : undefined}
          future={Boolean(chosen?.future)}
          partial={Boolean(chosen?.partial)}
          controls={
            <div aria-label="人员投入范围" className="tm-range-ctl">
              <button type="button" aria-pressed={!chosen} className={`tm-mini-btn ${!chosen ? "on" : ""}`} onClick={() => setSelected(null)}>
                整个期间
              </button>
              {trend && trend.points.length > 0 && (
                <>
                  <PeriodPicker
                    periods={trend.points}
                    grain={trend.grain}
                    value={period?.date || ""}
                    onChange={(date) => setSelected({ scope, date })}
                    ariaLabel="选择人员投入日期或周期"
                    placeholder={chosen ? undefined : trend.grain === "day" ? "选择日期" : trend.grain === "week" ? "选择周" : "选择月份"}
                    align="end"
                  />
                  {chosen && (
                    <span className="tm-btns">
                      <button type="button" className={btn} aria-label={`上一${unit}`} disabled={periodIndex <= 0} onClick={() => selectIndex(periodIndex - 1)}>
                        <ChevronLeft size={14} />
                      </button>
                      <button type="button" className={btn} aria-label={`下一${unit}`} disabled={periodIndex >= trend.points.length - 1} onClick={() => selectIndex(periodIndex + 1)}>
                        <ChevronRight size={14} />
                      </button>
                    </span>
                  )}
                </>
              )}
            </div>
          }
        />
      </div>
    </>
  );
}

function MemberEffort({
  members,
  actualHours,
  completedCount,
  label,
  range,
  future,
  partial,
  controls,
  overview,
}: {
  members: TrendMember[];
  actualHours: number;
  completedCount: number;
  label: string;
  range?: { start: string; end: string };
  future: boolean;
  partial: boolean;
  controls: ReactNode;
  overview: PersonnelOverview;
}) {
  const [remote, setRemote] = useState<{ key: string; members: AnalyticsLoad[]; capacity?: WorkTaskCapacity; error?: string } | null>(null);
  const [overdue, setOverdue] = useState<{ member: string; view: MemberOverdueView } | null>(null);
  const periodStart = range?.start ?? overview.start;
  const periodEnd = range?.end ?? overview.end;
  useEffect(() => setOverdue(null), [periodStart, periodEnd]);
  const key = range ? `${range.start}:${range.end}:${overview.capacity?.as_of || ""}` : "";
  const hasCapacity = Boolean(overview.capacity);
  // 选了某一天 / 周 / 月：容量和个人逾期要按这段时间重算
  useEffect(() => {
    if (!range || future || !hasCapacity) return;
    let stop = false;
    fetchMemberLoad(range.start, range.end)
      .then((d) => {
        if (!Array.isArray(d?.members) || !d?.capacity) throw new Error("人员容量响应格式无效");
        if (!stop) setRemote({ key, members: d.members, capacity: d.capacity });
      })
      .catch((e: Error) => !stop && setRemote({ key, members: [], error: e.message || "容量加载失败" }));
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, future, hasCapacity]);
  const picked = range && remote?.key === key && !remote.error ? remote : null;
  const rows: AnalyticsLoad[] = (picked ? picked.members : (members as AnalyticsLoad[]))
    .map((m) => ({
      ...overview.members.find((o) => o.name === m.name),
      ...m,
      ...(range ? { personal_overdue: picked ? (m as AnalyticsLoad).personal_overdue : undefined } : {}),
      ...(range && !picked ? { available_hours: null, utilization: null, capacity_status: "unknown" } : {}),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN")) as AnalyticsLoad[];
  const capacity = range ? picked?.capacity : overview.capacity;
  const participants = rows.filter((m) => m.name !== "未指派" && (m.actual_hours > 0 || m.completed_count > 0)).length;
  const missing = (actualHours > 0 && Math.abs(rows.reduce((s, m) => s + m.actual_hours, 0) - actualHours) > 0.01) || (completedCount > 0 && !rows.length);
  const checks = rows.filter((m) => m.capacity_status === "over" || m.capacity_status === "zero_capacity_hours");
  const conflicts = !future && !missing && capacity && capacity.calendar_complete !== false ? loadConflicts(rows) : [];
  const conflictNames = new Set(conflicts.map((c) => c.name));
  const conclusion = future
    ? "该周期尚未到来"
    : missing
      ? "人员明细不完整，请核对记录"
      : conflicts.length
        ? `${conflicts.length} 人高工时、低完成数，饱和结论待核实`
        : checks.length
          ? `${checks.length} 人登记工时超过容量或零容量有工时，需核查`
          : actualHours === 0 && completedCount > 0
            ? "暂无实际工时记录，低工时不直接判定空闲"
            : "";
  const drill = (name: string, metric: Drilldown["metric"]) => overview.onDrilldown({ group: "member", name, metric, ...(metric === "completed" && range ? { range } : {}) });
  const link = (value: ReactNode, name: string, metric: Drilldown["metric"], aria: string) =>
    name === "未指派" ? (
      value
    ) : (
      <button type="button" className="tm-link" aria-label={aria} onClick={() => drill(name, metric)}>
        {value}
      </button>
    );
  return (
    <section id="ed-team-personal" aria-label="人员投入分析" className="tm-section">
      <div className="tm-row-between">
        <h3 className="tm-h3">人员投入与登记工时饱和度</h3>
        {controls}
      </div>
      <div className="dt-card tm-flush">
        <header className="tm-effort-head">
          <div>
            <p className="tm-muted">
              {label}
              {partial ? " · 更新中" : ""}
            </p>
            {conclusion && (
              <p aria-label="人员投入结论" aria-live="polite" className="tm-conclusion">
                {conclusion}
              </p>
            )}
          </div>
          <dl aria-label="人员投入汇总" className="tm-effort-sum">
            <div>
              <dt>登记总工时</dt>
              <dd>
                {future ? "—" : fmtHours(actualHours)} <small>小时</small>
              </dd>
            </div>
            <div>
              <dt>完成任务</dt>
              <dd>
                {future ? "—" : completedCount} <small>条</small>
              </dd>
            </div>
            <div>
              <dt>参与人员</dt>
              <dd>
                {future || missing ? "—" : participants} <small>人</small>
              </dd>
            </div>
          </dl>
        </header>
        {range && overview.capacity && !future && !picked && (
          <p role="status" className="tm-amber tm-pad-x">
            {remote?.key === key && remote.error ? `所选期间容量暂不可用：${remote.error}` : "正在加载所选期间容量…"}
          </p>
        )}
        {capacity && (
          <p className="tm-muted tm-pad-x">
            容量统计截至 {capacity.end || "—"} · 标准每天 8h · {capacity.note}
          </p>
        )}
        {conflicts.length > 0 && (
          <section aria-label="工时与完成量核对信号" className="tm-signal">
            <p className="tm-signal-title">高工时、低完成数 · 饱和结论待核实</p>
            <p>登记比值保留，实际工作饱和度需结合具体任务核对。请查看复杂任务、跨期集中入账和填报依据；此信号不代表低效或虚报。</p>
            <ul>
              {conflicts.map((c) => (
                <li key={c.name}>
                  <button type="button" aria-label={`核对${c.name}的高工时低完成数任务`} onClick={() => drill(c.name, "completed")}>
                    {c.name}：登记饱和度 {c.utilization.toFixed(1)}%，完成量相对比例 {c.completionPercent.toFixed(1)}%（完成 {c.completedCount} 条 / 同期参考 {fmtHours(c.referenceCompleted)} 条，参考{" "}
                    {c.peerCount} 人）。查看任务 →
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {future ? (
          <p className="tm-empty">该周期尚未到来</p>
        ) : rows.length === 0 ? (
          <p className="tm-empty">暂无人员投入数据</p>
        ) : (
          <div className="tm-table-wrap plain tm-scroll-y">
            <table aria-label="人员工时与完成数" className="tm-table wide sticky">
              <thead>
                <tr>
                  {["人员", "登记工时", "请假工时", "登记饱和度", "完成任务", "当前未完成", "当前阻塞", "当前逾期", "本期逾期未完成率"].map((h) => (
                    <th key={h} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => {
                  const over = m.capacity_status === "over" || m.capacity_status === "zero_capacity_hours";
                  const flagged = conflictNames.has(m.name);
                  return (
                    <tr key={m.name} className={flagged ? "tm-row-amber" : over ? "tm-row-red" : ""}>
                      <th scope="row" className="tm-strong">
                        <i aria-hidden="true" className="tm-dot" style={{ background: memberColor(m.name) }} />
                        {link(m.name, m.name, "completed", `查看${m.name}的同期完成任务`)}
                      </th>
                      <td className="tm-num">{link(`${fmtHours(m.actual_hours)}h`, m.name, "completed", `查看${m.name}的实际工时任务`)}</td>
                      <td className="tm-num">{m.available_hours == null ? "—" : `${fmtHours(m.leave_hours || 0)}h`}</td>
                      <td className={`tm-num tm-strong ${flagged ? "tm-amber-text" : m.utilization != null && m.utilization > 100 ? "tm-red-text" : ""}`}>
                        {m.utilization == null ? "—" : `${m.utilization.toFixed(1)}%`}
                        {flagged && (
                          <button type="button" className="tm-flag" aria-label={`核实${m.name}的饱和结论`} onClick={() => drill(m.name, "completed")}>
                            结论待核实
                          </button>
                        )}
                      </td>
                      {(
                        [
                          ["completed", m.completed_count, "完成"],
                          ["open", m.open_count, "在办"],
                          ["blocked", m.blocked_count, "阻塞"],
                          ["overdue", m.overdue_count, "逾期"],
                        ] as const
                      ).map(([metric, v, text]) => (
                        <td key={metric} className="tm-num">
                          {v == null ? "—" : link(v, m.name, metric, `查看${m.name}的${text}任务`)}
                        </td>
                      ))}
                      <td aria-label={`${m.name}的本期逾期未完成率`} className="tm-num">
                        {m.name === "未指派" || !m.personal_overdue ? (
                          "—"
                        ) : (
                          <>
                            {m.personal_overdue.rate != null && m.personal_overdue.due_count > 0 ? (
                              <>
                                <button type="button" className="tm-link tm-nowrap" aria-label={`查看${m.name}的本期逾期未完成率明细`} onClick={() => setOverdue({ member: m.name, view: "overdue" })}>
                                  <b>{m.personal_overdue.rate.toFixed(1)}%</b>（{m.personal_overdue.overdue_open_count}/{m.personal_overdue.due_count}）
                                </button>
                                {m.personal_overdue.due_count < 5 && <p className="tm-amber">小样本</p>}
                              </>
                            ) : (
                              <span title="暂无已过3天观察期的到期任务">—</span>
                            )}
                            {m.personal_overdue.observing_open_count > 0 && (
                              <button type="button" className="tm-link tm-block" aria-label={`查看${m.name}的观察期内待跟进任务`} onClick={() => setOverdue({ member: m.name, view: "observing" })}>
                                观察期内 {m.personal_overdue.observing_open_count} 项
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <details className="tm-rule">
          <summary>统计口径</summary>
          <p>
            登记工时饱和度 = 按完成日期登记的工时 ÷ 可用工时（应工作天数 × 8h − 工作日请假工时；休息日登记工时保留，标准容量不增加；多人任务工时均分、完成数各计一次）。当前在办、阻塞与逾期不受期间限制（未完成任务可能包含提前安排的计划）。
          </p>
          <p>饱和核对规则：登记饱和度 ≥ 90%，且完成数 ≤ 同期其他人员折算中位数的 70%（至少少 3 项）时提示核对任务拆分或工时填报。</p>
          <p>本期逾期未完成率 = 所选期间到期、超过 3 天观察期仍未完成的常规任务数 ÷ 同期已过观察期的到期任务数（阻塞期间不计入，完成后退出分子）。</p>
        </details>
      </div>
      {overdue && !future && (
        <MemberOverdueDialog
          key={`${overdue.member}:${periodStart}:${periodEnd}`}
          member={overdue.member}
          start={periodStart}
          end={periodEnd}
          initialView={overdue.view}
          refreshKey={capacity?.as_of || ""}
          onClose={() => setOverdue(null)}
          onOpenTask={overview.onOpenTask}
        />
      )}
    </section>
  );
}
