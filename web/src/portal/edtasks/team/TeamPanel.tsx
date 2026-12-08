// 运维团队分析：版面、口径、按钮照旧系统「运维团队分析」页签（日期范围、五个视图、每 15 秒自动刷新），颜色和字体走工作台。
// 点数字去任务列表并带上对应筛选；点任务标题看详情，可标记需协调、关联改进任务、发起运维治理
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BarChart3, Building2, CalendarDays, ChevronLeft, ChevronRight, Clock3, ListChecks, RefreshCw, Users, Wrench } from "lucide-react";
import type { PortalUser } from "../../api";
import { STATUS_LABELS, fetchLogs, fetchTask, fetchTypes, fmtDateTimeWeek, fmtDateWeek, isKnownType, type TaskFilters, type WorkTask, type WorkTaskLog, type WorkTaskType } from "../api";
import { TaskDetail } from "../TaskDialogs";
import { newGovernanceURL, readPref, savePref } from "../logic";
import { ColumnChart, Donut } from "./charts";
import { CoordinationModal, ImprovementModal } from "./TeamDialogs";
import { MemberTrend } from "./TeamPersonnel";
import {
  DATE_PRESETS,
  OTHER_COLOR,
  SERIES,
  TEAM_VIEWS,
  TONE_LABEL,
  analyticsDateRange,
  analyticsFilterError,
  calendarDays,
  deadlineDay,
  defaultAnalyticsFilters,
  drilldownFilters,
  dueOn,
  fetchAnalytics,
  fmtDuration,
  fmtHours,
  inProgressOwners,
  isPlaceholder,
  linkedImprovements,
  rangeText,
  restoreAnalyticsFilters,
  share,
  shiftMonth,
  sortLoad,
  taskHint,
  taskTone,
  topSeries,
  validMonth,
  type Analytics,
  type AnalyticsFilters,
  type AnalyticsLoad,
  type CustomerOwnership,
  type Drilldown,
  type ImprovementContext,
  type TeamView,
  type Tone,
} from "./api";
import "./team.css";

const VIEW_ICONS: Record<TeamView, typeof BarChart3> = { overview: BarChart3, personnel: Users, customers: Building2, improvement: Wrench, risk: ListChecks };
const REFRESH = 15_000;

export default function TeamPanel({
  me,
  view,
  onView,
  onDrill,
  onOpenInList,
  onShare,
}: {
  me: PortalUser;
  view: TeamView;
  onView: (v: TeamView) => void;
  /** 带着筛选去任务列表（旧系统点数字的下钻） */
  onDrill: (filters: TaskFilters) => void;
  /** 前往任务列表处理这条任务 */
  onOpenInList: (id: number) => void;
  onShare: (tab: "defects" | "information", taskId: number) => void;
}) {
  const prefKey = `ed-work-task-team-analytics:${me.id}`;
  const [filters, setFilters] = useState<AnalyticsFilters>(() => restoreAnalyticsFilters(readPref<unknown>(prefKey, null)));
  const update = (patch: Partial<AnalyticsFilters>) => {
    const next = { ...filters, ...patch };
    setFilters(next);
    savePref(prefKey, next);
  };
  const [types, setTypes] = useState<WorkTaskType[]>([]);
  useEffect(() => {
    fetchTypes()
      .then(setTypes)
      .catch(() => setTypes([]));
  }, []);

  /* ---------- 取数：换日期重取，页面可见时每 15 秒刷新，切回页面立即刷新 ---------- */
  const query = `${filters.start}|${filters.end}`;
  const invalid = analyticsFilterError(filters);
  const [result, setResult] = useState<{ query: string; stats: Analytics; at: string } | null>(null);
  const [failure, setFailure] = useState({ query: "", message: "" });
  const [refreshing, setRefreshing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const busy = useRef(false);
  const pending = useRef(false);
  const load = useCallback(
    async (force = false) => {
      if (invalid || (!force && document.visibilityState === "hidden")) return;
      if (busy.current) {
        pending.current = true;
        return;
      }
      busy.current = true;
      setRefreshing(true);
      const q = query;
      try {
        const data = await fetchAnalytics(filters);
        if (!data?.summary) throw new Error("加载团队分析失败");
        setResult({ query: q, stats: data, at: new Date().toISOString() });
        setFailure({ query: q, message: "" });
      } catch (e) {
        setFailure({ query: q, message: (e as Error).message || "加载团队分析失败" });
      } finally {
        busy.current = false;
        setRefreshing(false);
        if (pending.current) {
          pending.current = false;
          void load();
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, invalid],
  );
  useEffect(() => {
    if (invalid) return;
    const first = setTimeout(() => void load(true), 0);
    const timer = setInterval(() => void load(), REFRESH);
    const visible = () => document.visibilityState !== "hidden" && void load();
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [load, invalid, refreshKey]);
  const refresh = () => setRefreshKey((k) => k + 1);
  const hasData = Boolean(result && result.query === query && !invalid);
  const stats = hasData ? result!.stats : null;
  const error = invalid || (failure.query === query ? failure.message : "");

  /* ---------- 任务详情、待协调、改进任务 ---------- */
  const [detail, setDetail] = useState<WorkTask | null>(null);
  const [logs, setLogs] = useState<WorkTaskLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const seq = useRef(0);
  const openTask = useCallback((t: WorkTask) => {
    const id = ++seq.current;
    setDetail(t);
    setLogs([]);
    setDetailError("");
    setLogsLoading(true);
    Promise.all([fetchLogs(t.id), fetchTask(t.id)])
      .then(([l, full]) => {
        if (id !== seq.current) return;
        if (full?.id) setDetail(full);
        setLogs([...l].sort((a, b) => a.created_at.localeCompare(b.created_at)));
      })
      .catch((e: Error) => id === seq.current && setDetailError(e.message || "详情加载失败"))
      .finally(() => id === seq.current && setLogsLoading(false));
  }, []);
  const [coordination, setCoordination] = useState<WorkTask | null>(null);
  const [improvement, setImprovement] = useState<ImprovementContext | null>(null);
  const drill = useCallback(
    (t: Drilldown) => {
      const f = drilldownFilters(filters, t);
      if (f) onDrill(f);
    },
    [filters, onDrill],
  );

  const presetOn = (s: string, e: string) => filters.start === s && filters.end === e;
  return (
    <div className="tm-page">
      <div className="bc-head">
        <h2 className="bc-h2">运维团队分析</h2>
        <div className="bc-head-btns">
          <button type="button" className="tk-btn dt-tall" disabled={refreshing} onClick={refresh}>
            <RefreshCw size={15} className={refreshing ? "dt-spin" : ""} aria-hidden="true" />
            {refreshing ? "刷新中" : "立即刷新"}
          </button>
        </div>
      </div>

      <section className="dt-card tm-filters">
        <fieldset>
          <legend>分析日期范围（上海时区，结束日期包含当天；日期选择为自定义）</legend>
          <div className="tm-date-row">
            <input type="date" className="dt-date" aria-label="分析开始日期" value={filters.start} max={filters.end || undefined} onChange={(e) => update({ start: e.target.value })} />
            <span className="dt-small">至</span>
            <input type="date" className="dt-date" aria-label="分析结束日期" value={filters.end} min={filters.start || undefined} onChange={(e) => update({ end: e.target.value })} />
            {DATE_PRESETS.map(([preset, label]) => {
              const [s, e] = analyticsDateRange(preset);
              return (
                <button key={preset} type="button" aria-pressed={presetOn(s, e)} className={`bc-preset ${presetOn(s, e) ? "on" : ""}`} onClick={() => update({ start: s, end: e })}>
                  {label}
                </button>
              );
            })}
            <button type="button" aria-pressed={!filters.start && !filters.end} className="dt-link tm-all-time" onClick={() => update({ start: "", end: "" })}>
              全部时间
            </button>
          </div>
        </fieldset>
        <div className="tm-row-between">
          <span className="tm-muted">ED 平台 · 全部环境 · 含常规任务与填报记录</span>
          <button type="button" className="dt-link quiet" onClick={() => update(defaultAnalyticsFilters())}>
            恢复默认本月
          </button>
        </div>
      </section>

      <div className="tm-row-between tm-status">
        <span>页面可见时每 15 秒自动刷新，切回页面立即更新</span>
        <span aria-live="polite">
          {hasData ? `最近更新 ${new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(result!.at))}` : "等待首次更新"}
          {refreshing && " · 正在刷新"}
        </span>
      </div>
      {error && (
        <p role="alert" className="dt-err">
          {hasData && "刷新失败，保留上次结果。"}
          {error}
          <button type="button" className="dt-link tm-retry" onClick={refresh}>
            重试
          </button>
        </p>
      )}

      <div role="navigation" aria-label="团队分析主题" className="tm-views">
        {TEAM_VIEWS.map(({ key, label }) => {
          const Icon = VIEW_ICONS[key];
          return (
            <button key={key} type="button" aria-pressed={view === key} className={view === key ? "on" : ""} onClick={() => onView(key)}>
              <Icon size={15} aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </div>

      {!stats ? (
        !error && (
          <div role="status" className="dt-card tm-loading">
            团队分析加载中...
          </div>
        )
      ) : (
        <TeamView
          view={view}
          stats={stats}
          types={types}
          onOpenTask={openTask}
          onDrilldown={drill}
          onEditCoordination={setCoordination}
          onEditImprovement={setImprovement}
        />
      )}

      {coordination && <CoordinationModal task={coordination} onClose={() => setCoordination(null)} onSaved={refresh} />}
      {improvement && <ImprovementModal context={improvement} types={types} onClose={() => setImprovement(null)} onSaved={refresh} />}
      {detail && (
        <TaskDetail
          task={detail}
          types={types}
          logs={logs}
          logsLoading={logsLoading}
          error={detailError}
          actions={[]}
          busy={false}
          onAction={() => undefined}
          onShare={(tab) => onShare(tab, detail.id)}
          onClose={() => {
            seq.current++;
            setDetail(null);
          }}
          footer={
            <div className="tm-detail-acts">
              {detail.status !== "completed" && (
                <button
                  type="button"
                  className="tk-btn"
                  onClick={() => {
                    setCoordination(detail);
                    setDetail(null);
                  }}
                >
                  标记需协调
                </button>
              )}
              <button type="button" className="tk-btn primary" onClick={() => onOpenInList(detail.id)}>
                前往任务列表处理
              </button>
            </div>
          }
        />
      )}
    </div>
  );
}

/* ---------- 小部件 ---------- */

function Section({ id, title, note, children }: { id?: string; title: ReactNode; note?: string; children: ReactNode }) {
  return (
    <section id={id} className="tm-section">
      <h3 className="tm-h3">{title}</h3>
      {note && <p className="tm-muted">{note}</p>}
      {children}
    </section>
  );
}
const Empty = ({ text = "暂无数据" }: { text?: string }) => <p className="tm-empty boxed">{text}</p>;
const PALETTE = [...SERIES.slice(0, 5), OTHER_COLOR];

/** 环形 + 右侧数值与占比：TOP5 加其他，点扇区或名字看这一组的完成任务，点「其他」展开明细 */
function DonutPanel({
  title,
  rows,
  metric,
  group,
  denominator,
  onDrilldown,
  onOther,
}: {
  title: string;
  rows: { name: string; actual_hours?: number; completed_count?: number }[];
  metric: "actual_hours" | "completed_count";
  group: "customer" | "type";
  denominator?: number;
  onDrilldown: (t: Drilldown) => void;
  onOther: () => void;
}) {
  const series = topSeries(rows, metric, group);
  const total = denominator ?? series.total;
  const unit = metric === "actual_hours" ? "小时" : "条";
  const activate = (i: number) => {
    const s = series.slices[i];
    if (s?.aggregated) onOther();
    else if (s?.target) onDrilldown(s.target);
  };
  const color = (i: number) => (series.slices[i]?.aggregated ? OTHER_COLOR : PALETTE[i]);
  return (
    <div className="tm-donut-panel">
      <p className="tm-muted">
        {title}总量 <strong className="tm-big">{fmtHours(total)}</strong> {unit}
      </p>
      {series.slices.length === 0 ? (
        <Empty text={metric === "actual_hours" ? "暂无工时数据" : "暂无期间完成任务"} />
      ) : (
        <div className={`tm-donut-grid ${group === "customer" ? "side" : ""}`}>
          <Donut
            values={series.slices.map((s) => s.value)}
            colors={series.slices.map((_, i) => color(i))}
            ariaLabel={`${title}分布（${unit}），TOP5加其他`}
            onPick={activate}
            tip={(i) => {
              const s = series.slices[i];
              return { title: s.aggregated ? "其他（合并）" : s.name, lines: [{ color: color(i), label: `${fmtHours(s.value)} ${unit}`, value: `${share(s.value, total).toFixed(1)}%` }] };
            }}
          />
          <ol aria-label={`${title}数值与占比`} className="tm-donut-legend">
            {series.slices.map((s, i) => (
              <li key={`${s.name}-${i}`}>
                <i aria-hidden="true" style={{ background: color(i) }} />
                <div>
                  {s.aggregated || s.target ? (
                    <button type="button" className="tm-link" aria-label={s.aggregated ? `展开${title}其他分组明细` : `查看${title}${s.name}的完成任务`} onClick={() => activate(i)}>
                      {s.aggregated ? "其他（合并，查看明细）" : s.name}
                    </button>
                  ) : (
                    <span>{s.name || "未设置"}</span>
                  )}
                  <span className="tm-muted tm-block">
                    {fmtHours(s.value)} {unit} · {share(s.value, total).toFixed(1)}%
                  </span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

/** 横条：疑似问题的工时和命中次数 */
function EffortBars({ rows, onSelect }: { rows: { name: string; actual_hours: number; count: number }[]; onSelect: () => void }) {
  const max = Math.max(0, ...rows.map((r) => r.actual_hours));
  return (
    <div aria-label="疑似问题工时与命中次数" className="tm-effort-bars">
      <div className="tm-row-between tm-muted">
        <span>全部 {rows.length} 个分组 · 按实际工时降序</span>
        <span className="tm-key">
          <i aria-hidden="true" />
          横条表示实际工时
        </span>
      </div>
      <div className="tm-eb-row tm-eb-head">
        <span>名称 / 工时分布</span>
        <span>实际工时</span>
        <span>命中次数</span>
      </div>
      <ol>
        {rows.map((r, i) => {
          const hint = `${r.name}：实际工时 ${fmtHours(r.actual_hours)} 小时，命中次数 ${r.count} 次`;
          return (
            <li key={r.name || i}>
              <button type="button" title={hint} aria-label={`${hint}，查看匹配规则与任务样例`} className="tm-eb-row" onClick={onSelect}>
                <span className="tm-eb-name">
                  <span>{r.name || "未设置"}</span>
                  <span className="tm-eb-track" aria-hidden="true">
                    <i style={{ width: `${max > 0 ? (Math.max(0, r.actual_hours) / max) * 100 : 0}%` }} />
                  </span>
                </span>
                <span className="tm-eb-hours">
                  {fmtHours(r.actual_hours)} <small>小时</small>
                </span>
                <span className="tm-eb-count">
                  {r.count} <small>次</small>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** 改进跟踪：发起运维治理、已关联的改进任务、关联 / 更新改进 */
function ImprovementLinks({
  context,
  improvements,
  onOpenTask,
  onEdit,
}: {
  context: ImprovementContext;
  improvements: WorkTask[];
  onOpenTask: (t: WorkTask) => void;
  onEdit: (c: ImprovementContext) => void;
}) {
  const linked = linkedImprovements(context, improvements);
  const scoped = Boolean(context.task || context.issue);
  return (
    <div className="tm-improve">
      {scoped && (
        <a className="tm-link" href={newGovernanceURL(context.task ? { task_id: context.task.id } : { issue: context.issue })}>
          发起运维治理
        </a>
      )}
      {linked.map((t) => (
        <div key={t.id} className="tm-improve-card">
          <button type="button" className="tm-link tm-strong" onClick={() => onOpenTask(t)}>
            {t.title}
          </button>
          <p>
            {t.assignee || "未指派"} · {STATUS_LABELS[t.status] || t.status}
          </p>
          <p className="tm-pre">措施：{t.management?.improvement_measure}</p>
          <p className="tm-pre">结果：{t.management?.improvement_result || t.outcome_note || "待记录"}</p>
          <button type="button" className="tm-link" onClick={() => onEdit({ ...context, improvement: t })}>
            更新改进结果
          </button>
        </div>
      ))}
      {scoped && (
        <button type="button" className="tm-link" onClick={() => onEdit(context)}>
          {linked.length ? "关联其他改进任务" : "关联改进任务"}
        </button>
      )}
    </div>
  );
}

/* ---------- 五个视图 ---------- */

function TeamView({
  view,
  stats,
  types,
  onOpenTask,
  onDrilldown,
  onEditCoordination,
  onEditImprovement,
}: {
  view: TeamView;
  stats: Analytics;
  types: WorkTaskType[];
  onOpenTask: (t: WorkTask) => void;
  onDrilldown: (t: Drilldown) => void;
  onEditCoordination: (t: WorkTask) => void;
  onEditImprovement: (c: ImprovementContext) => void;
}) {
  const customerDetails = useRef<HTMLDetailsElement>(null);
  const issueDetails = useRef<HTMLDetailsElement>(null);
  const structureDetails = useRef<Partial<Record<"actual_hours" | "completed_count", HTMLDetailsElement | null>>>({});
  const expand = (el: HTMLDetailsElement | null | undefined) => {
    if (!el) return;
    el.open = true;
    el.querySelector("summary")?.focus();
    el.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  };
  const summary = stats.summary;
  const range = rangeText(stats.start, stats.end);
  const members = [...stats.members].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  const customers = sortLoad(stats.customers, "actual_hours");
  const issues = stats.frequent_issues.filter((i) => i.count >= 2).sort((a, b) => b.actual_hours - a.actual_hours || b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
  const improvements = stats.improvements || [];
  const metricLink = (value: ReactNode, t: Drilldown, label: string) =>
    isPlaceholder(t) ? (
      <span>{value}</span>
    ) : (
      <button type="button" className="tm-link" aria-label={label} onClick={() => onDrilldown(t)}>
        {value}
      </button>
    );

  if (view === "overview")
    return (
      <>
        <FlowPanel stats={stats} onDrilldown={onDrilldown} />
        <Section id="ed-team-structure" title="工作结构" note="按任务类型同时查看所选期间的实际工时和完成数；各图独立按数值排序，TOP5加其他保留全部总量。">
          <div className="tm-grid-2">
            {(["actual_hours", "completed_count"] as const).map((metric) => {
              const title = metric === "actual_hours" ? "工时" : "完成数";
              const other = metric === "actual_hours" ? "completed_count" : "actual_hours";
              const rows = [...stats.types].sort((a, b) => b[metric] - a[metric] || b[other] - a[other] || a.name.localeCompare(b.name, "zh-CN"));
              const unit = metric === "actual_hours" ? "小时" : "条";
              return (
                <div key={metric} className="dt-card tm-card">
                  <h4 className="tm-h4">{title}分布</h4>
                  <DonutPanel title={title} rows={rows} metric={metric} group="type" onDrilldown={onDrilldown} onOther={() => expand(structureDetails.current[metric])} />
                  <details
                    ref={(el) => {
                      structureDetails.current[metric] = el;
                    }}
                    className="tm-details"
                  >
                    <summary>
                      查看{title}明细（{rows.length} 个分组）
                    </summary>
                    <ul className="tm-detail-list">
                      {rows.map((r, i) => (
                        <li key={`${r.name}-${i}`}>
                          <span>{r.name || "未分类"}</span>
                          {r.name === "未分类" || !r.name ? (
                            <span>
                              {fmtHours(r[metric])} {unit}
                            </span>
                          ) : (
                            metricLink(`${fmtHours(r[metric])} ${unit}`, { metric: "completed", group: "type", name: r.name }, `查看${title}${r.name}的完成任务`)
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              );
            })}
          </div>
        </Section>
      </>
    );

  if (view === "personnel")
    return (
      <MemberTrend
        points={stats.trend}
        monthly={stats.trend_bucket === "month"}
        range={range}
        effortTrend={stats.effort_trend}
        overview={{ capacity: stats.capacity, members, actualHours: summary.actual_hours, completedCount: summary.completed_count, start: stats.start, end: stats.end, onDrilldown, onOpenTask }}
      />
    );

  if (view === "customers")
    return (
      <>
        <OwnershipPanel data={stats.customer_ownership} />
        <Section
          id="ed-team-customers"
          title={`客户投入（共 ${stats.customers.length} 个分组）`}
          note="按完成日期同时展示工时和完成数，两个图分别排序，显示 TOP5 及其他；占比分别以团队期间总工时和完成数为分母。"
        >
          <div className="tm-grid-2">
            {(["actual_hours", "completed_count"] as const).map((metric) => (
              <div key={metric} className="dt-card tm-card">
                <h4 className="tm-h4">{metric === "actual_hours" ? "工时分布" : "完成数分布"}</h4>
                <DonutPanel
                  title={metric === "actual_hours" ? "客户投入" : "客户完成量"}
                  rows={customers}
                  metric={metric}
                  group="customer"
                  denominator={summary[metric]}
                  onDrilldown={onDrilldown}
                  onOther={() => expand(customerDetails.current)}
                />
              </div>
            ))}
          </div>
          <details ref={customerDetails} className="tm-details">
            <summary>查看客户投入与计划明细（{customers.length}个分组）</summary>
            {customers.length === 0 ? <Empty text="暂无客户投入数据" /> : <LoadTable rows={customers} summary={summary} metricLink={metricLink} />}
          </details>
        </Section>
      </>
    );

  if (view === "improvement")
    return (
      <>
        <HighHoursPanel tasks={stats.high_hours_tasks || []} totalHours={summary.actual_hours} improvements={improvements} onOpenTask={onOpenTask} onEdit={onEditImprovement} />
        <Section
          id="ed-team-issues"
          title="疑似高频问题"
          note="仅分析期间已完成的问题类任务；标题、描述与处理内容按固定关键词匹配，同任务同类别只计一次，类别可交叉，不等于确认根因或已证实的重复事件。至少命中 2 条才展示。"
        >
          <div className="dt-card tm-card">
            <p className="tm-muted">类别可交叉，不能相加为互斥份额；点击横条查看匹配规则与任务样例。</p>
            {issues.length === 0 ? (
              <Empty text="暂无至少命中 2 条的疑似高频问题" />
            ) : (
              <>
                {!issues.some((i) => i.actual_hours > 0) && <p className="tm-muted">暂无工时数据，命中次数仍在右侧显示。</p>}
                <EffortBars rows={issues} onSelect={() => expand(issueDetails.current)} />
              </>
            )}
          </div>
          {issues.length > 0 && (
            <details ref={issueDetails} className="tm-details">
              <summary>查看匹配规则与任务样例（{issues.length} 类）</summary>
              <div className="tm-grid-2">
                {issues.map((issue) => (
                  <article key={issue.name} className="dt-card tm-card tm-issue">
                    <h4 className="tm-h4">疑似 · {issue.name}</h4>
                    <p>
                      命中 {issue.count} 条 · {fmtHours(issue.actual_hours)} 小时 · 涉及 {issue.customer_count} 个客户
                    </p>
                    <p className="tm-muted">匹配关键词（任一命中；英文按完整单词匹配）：{issue.keywords.join("、")}</p>
                    {Boolean(issue.excludes?.length) && <p className="tm-muted">排除语境：{issue.excludes!.join("、")}</p>}
                    <ul>
                      {issue.samples.map((t) => (
                        <li key={t.id}>
                          <button type="button" className="tm-link" onClick={() => onOpenTask(t)}>
                            {t.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                    <div className="tm-issue-foot">
                      <ImprovementLinks context={{ issue: issue.name }} improvements={improvements} onOpenTask={onOpenTask} onEdit={onEditImprovement} />
                    </div>
                  </article>
                ))}
              </div>
            </details>
          )}
        </Section>
      </>
    );

  const openTasks =
    stats.open_tasks || [...new Map([...stats.overdue_tasks, ...stats.blocked_tasks, ...(stats.due_soon_tasks || [])].map((t) => [t.id, t])).values()];
  return (
    <>
      <TodoCalendar tasks={openTasks} summary={summary} onOpenTask={onOpenTask} onDrilldown={onDrilldown} coordination={stats.coordination_tasks || []} onEditCoordination={onEditCoordination} />
      <Section id="ed-team-quality" title="风险与数据质量" note="风险清单覆盖 ED 平台全部环境的当前未完成任务，不受分析日期范围截断。当前逾期按任务当前截止时间（含改期后）判断。">
        <div className="tm-grid-2">
          <div className="tm-quality">
            <p>期间已完成零工时：{summary.zero_hours_count} 条</p>
            <p className="tm-muted">零工时含未填工时，投入可能不完整。</p>
          </div>
          <div className="tm-quality">
            <p>历史缺失完成日期：{summary.missing_completion_count} 条</p>
            <p className="tm-muted">不受日期范围限制；不冒用创建日期，不计入完成投入。</p>
          </div>
        </div>
        <RiskTable kind="blocked" stats={stats} types={types} onOpenTask={onOpenTask} />
        <RiskTable kind="overdue" stats={stats} types={types} onOpenTask={onOpenTask} />
      </Section>
    </>
  );
}

/* ---------- 完成概览：团队完成情况 ---------- */

const changeText = (n: number) => (n < 0 ? `减少 ${Math.abs(n)} 条` : n > 0 ? `增加 ${n} 条` : "数量持平");
function FlowPanel({ stats, onDrilldown }: { stats: Analytics; onDrilldown: (t: Drilldown) => void }) {
  const { summary, flow } = stats;
  const asOf = fmtDateWeek(flow?.as_of || stats.effort_trend?.as_of || stats.capacity?.as_of || stats.delivery?.as_of || new Date().toISOString()).slice(0, 10);
  const future = Boolean(stats.start && stats.start > asOf);
  const historical = Boolean(stats.end && stats.end < asOf);
  const closingDate = historical ? stats.end : asOf;
  const closingOpen = future ? null : (flow?.closing_open ?? (historical ? null : summary.open_count));
  const monthly = stats.trend_bucket === "month";
  const title = monthly ? "每月完成量" : "每日完成量";
  const points = stats.trend.filter((p) => !p.future && p.date <= asOf.slice(0, p.date.length));
  const plan = (flow?.trend || []).filter((p) => !p.future && p.date <= asOf.slice(0, p.date.length));
  const count = (v: number, metric: Drilldown["metric"], label: string) => (
    <button type="button" className="tm-link" aria-label={label} onClick={() => onDrilldown({ metric })}>
      {v}
    </button>
  );
  const pickBar = (i: number) => {
    const p = points[i];
    if (!p) return;
    const first = monthly ? `${p.date}-01` : p.date;
    const [y, m] = p.date.split("-").map(Number);
    const last = monthly ? new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) : p.date;
    const start = stats.start && stats.start > first ? stats.start : first;
    const end = [last, asOf, stats.end].filter(Boolean).sort()[0];
    onDrilldown({ metric: "completed", range: { start, end } });
  };
  return (
    <section id="ed-team-overview" aria-label="团队完成情况" className="dt-card tm-card">
      <header className="tm-card-head">
        <h3 className="tm-h3">团队完成情况</h3>
        <p className="tm-muted">
          {rangeText(stats.start, stats.end)} · 数据截至 {asOf}
        </p>
      </header>
      <dl aria-label="团队完成汇总" className="tm-kpis">
        <div className="tm-kpi accent">
          <dt>本期已完成</dt>
          <dd>
            {count(summary.completed_count, "completed", "查看本期已完成任务")} <small>条</small>
          </dd>
          <p>按填报完成日期统计</p>
        </div>
        <div className="tm-kpi">
          <dt>本期登记工时</dt>
          <dd>
            <button type="button" className="tm-link plain" aria-label="查看本期登记工时任务" onClick={() => onDrilldown({ metric: "completed" })}>
              {fmtHours(summary.actual_hours)}
            </button>{" "}
            <small>小时</small>
          </dd>
          <p>按填报工时统计</p>
        </div>
        <div className="tm-kpi">
          <dt>{historical ? "期末未完成计划" : "截至目前未完成计划"}</dt>
          <dd>
            {closingOpen == null ? "—" : historical ? closingOpen : count(closingOpen, "open", "查看当前未完成计划")} <small>条</small>
          </dd>
          <p>{future ? "所选期间尚未开始" : `${closingDate}${flow ? ` · 期初 ${flow.opening_open} 条，${changeText(flow.change)}` : " · 期初数据暂不可用"}`}</p>
        </div>
      </dl>
      <div className="tm-sub">
        <h4 className="tm-h4">{title}</h4>
        {points.some((p) => p.completed_count > 0) ? (
          <>
            <ColumnChart
              labels={points.map((p) => `${monthly ? p.date : p.date.slice(5)}${p.partial ? "（更新中）" : ""}`)}
              values={points.map((p) => p.completed_count)}
              yTitle="完成任务（条）"
              ariaLabel={title}
              tip={(i) => ({ title: `${points[i].date}${points[i].partial ? "（更新中）" : ""}`, lines: [{ color: "var(--accent)", label: "完成", value: `${points[i].completed_count} 条` }] })}
              onPick={pickBar}
            />
            <p className="tm-muted">点击柱形查看完成任务{points.some((p) => p.partial) ? " · 更新中的周期尚未结束" : ""}</p>
          </>
        ) : (
          <p className="tm-empty">{future ? "所选期间尚未开始" : "所选期间暂无完成记录"}</p>
        )}
      </div>
      <details id="ed-team-flow" className="tm-details tm-top-line">
        <summary>查看计划变化明细</summary>
        <div className="tm-flow">
          {flow && !future && (
            <p>
              期初未完成 {flow.opening_open} 条 · 本期新增记录 {flow.created_count} 条 · 截至 {closingDate} 未完成 {flow.closing_open} 条 · 较期初{changeText(flow.change)}
            </p>
          )}
          {plan.length > 0 && (
            <div className="tm-table-wrap">
              <table className="tm-table compact">
                <caption className="sr-only">计划变化明细</caption>
                <thead>
                  <tr>
                    {["日期", "新增记录", "完成记录", "未完成计划"].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {plan.map((p) => (
                    <tr key={p.date}>
                      <th scope="row">
                        {p.date}
                        {p.partial ? "（更新中）" : ""}
                      </th>
                      <td className="tm-num">{p.created_count}</td>
                      <td className="tm-num">{p.completed_count}</td>
                      <td className="tm-num">{p.open_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div>
            <p className="tm-muted">当前状态（{asOf}），不受分析日期范围限制</p>
            <div className="tm-now">
              {(
                [
                  ["当前未完成", summary.open_count, "open"],
                  ["待认领", summary.pending_count, "pending"],
                  ["进行中", summary.in_progress_count, "in_progress"],
                  ["阻塞", summary.blocked_count, "blocked"],
                  ["逾期", summary.overdue_count, "overdue"],
                ] as const
              ).map(([label, v, metric]) => (
                <span key={metric}>
                  {label} {count(v, metric, `查看${label}任务`)}
                </span>
              ))}
            </div>
          </div>
          <div className="tm-muted tm-notes">
            <p>完成量和登记工时按填报完成日期归属，包含常规任务与填报记录。任务可提前创建；未完成计划包含提前安排和跨期任务，其数量不代表当前压力。</p>
            <p>新增记录中，常规任务按创建日期统计，填报记录按填写的完成日期同时计入新增和完成，不等同新增需求。历史未完成按现有记录回算，后续补录和修改可能影响结果。</p>
            <p>当前逾期按当前截止时间判断；阻塞期间暂不计逾期，解除后恢复判断。</p>
            {Boolean(flow?.unknown_completion_count) && <p className="tm-amber">{flow?.unknown_completion_count} 条已完成任务缺少完成日期，未纳入计划变化趋势。</p>}
          </div>
        </div>
      </details>
    </section>
  );
}

/* ---------- 客户投入 ---------- */

function OwnershipPanel({ data }: { data?: CustomerOwnership }) {
  const max = Math.max(1, ...(data?.members || []).map((m) => m.customer_count));
  return (
    <section id="ed-team-customer-ownership" aria-label="客户负责情况" className="dt-card tm-card">
      <div className="tm-row-between">
        <h3 className="tm-h3">客户负责情况</h3>
        {data?.available && data.as_of && <span className="tm-muted">当前分配 · {fmtDateTimeWeek(data.as_of)}</span>}
      </div>
      <p className="tm-muted">
        来自客户环境信息，仅统计 ED（数开平台）维保中的客户，维保状态和运维负责人均按 ED 产品独立判断，负责人须为当前已审批的运维组成员。不受上方分析日期范围影响。同一人员按客户去重，共同负责的客户每人各计 1 个。
      </p>
      {!data?.available ? (
        <p role="status" className="tm-empty boxed">
          {data?.note || "客户负责情况暂不可用，请刷新重试"}
        </p>
      ) : (
        <>
          {data.note && (
            <p role="status" className="tm-amber">
              {data.note}
            </p>
          )}
          <dl className="tm-grid-2">
            <div className="tm-kpi accent">
              <dt>已分配运维的 ED 维保客户</dt>
              <dd className="tm-accent-text">
                {data.total_customers} <small>个</small>
              </dd>
              <p>按客户去重；未分配给当前运维组成员的客户不计入</p>
            </div>
            <div className="tm-kpi">
              <dt>有客户的运维人员</dt>
              <dd>
                {data.assigned_members} <small>人</small>
              </dd>
              <p>仅统计当前已审批运维组成员</p>
            </div>
          </dl>
          {data.members.length === 0 ? (
            <p className="tm-empty">暂无分配给当前运维组成员的维保中数开平台客户</p>
          ) : (
            <div className="tm-table-wrap">
              <table className="tm-table">
                <thead>
                  <tr>
                    <th scope="col">运维人员</th>
                    <th scope="col">当前负责客户（个）</th>
                    <th scope="col">客户明细</th>
                  </tr>
                </thead>
                <tbody>
                  {data.members.map((m) => (
                    <tr key={m.name}>
                      <td className="tm-strong tm-nowrap">{m.name}</td>
                      <td className="tm-col-bar">
                        <strong className="tm-num tm-accent-text">{m.customer_count}</strong>
                        <span className="tm-track" aria-hidden="true">
                          <i style={{ width: `${(m.customer_count / max) * 100}%` }} />
                        </span>
                      </td>
                      <td className="tm-col-list">
                        {m.customer_count === 0 ? (
                          <span className="tm-faint">暂无负责客户</span>
                        ) : (
                          <details className="tm-inline-details">
                            <summary aria-label={`查看${m.name}负责的${m.customer_count}个客户`}>查看 {m.customer_count} 个客户</summary>
                            <ul>
                              {m.customers.map((c) => (
                                <li key={c.customer_id}>{c.customer_name}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="tm-muted">当前已审批运维组成员即使负责 0 个客户也展示；已结束维保、已停用或已删除账号及非当前运维组负责人不计入。共同负责时，个人客户数之和可能大于去重客户总数。</p>
        </>
      )}
    </section>
  );
}

function LoadTable({
  rows,
  summary,
  metricLink,
}: {
  rows: AnalyticsLoad[];
  summary: Analytics["summary"];
  metricLink: (v: ReactNode, t: Drilldown, label: string) => ReactNode;
}) {
  return (
    <div className="tm-table-wrap">
      <table className="tm-table">
        <thead>
          <tr>
            {["客户", "实际工时（小时）", "期间完成", "当前未完成（计划）", "当前阻塞", "当前逾期", "团队工时占比", "团队完成占比"].map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td>{metricLink(r.name, { group: "customer", name: r.name, metric: "completed" }, `查看${r.name}的同期完成任务`)}</td>
              {(
                [
                  ["completed", fmtHours(r.actual_hours), "实际工时"],
                  ["completed", r.completed_count, "完成"],
                  ["open", r.open_count, "在办"],
                  ["blocked", r.blocked_count, "阻塞"],
                  ["overdue", r.overdue_count, "逾期"],
                ] as const
              ).map(([metric, v, label]) => (
                <td key={label} className="tm-num">
                  {metricLink(v, { group: "customer", name: r.name, metric }, `查看${r.name}的${label}任务`)}
                </td>
              ))}
              {(["actual_hours", "completed_count"] as const).map((m) => (
                <td key={m} className="tm-col-bar">
                  <span className="tm-num">{share(r[m], summary[m]).toFixed(1)}%</span>
                  <span className={`tm-track ${m === "completed_count" ? "alt" : ""}`} aria-hidden="true">
                    <i style={{ width: `${share(r[m], summary[m])}%` }} />
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- 问题与改进：高耗时任务 ---------- */

function HighHoursPanel({
  tasks,
  totalHours,
  improvements,
  onOpenTask,
  onEdit,
}: {
  tasks: WorkTask[];
  totalHours: number;
  improvements: WorkTask[];
  onOpenTask: (t: WorkTask) => void;
  onEdit: (c: ImprovementContext) => void;
}) {
  const top = tasks.reduce((s, t) => s + t.actual_hours, 0);
  return (
    <section id="ed-team-high-hours" aria-label="高耗时任务分析" className="tm-section">
      <div className="tm-row-between">
        <h3 className="tm-h3">高耗时任务分析 · Top5</h3>
        {tasks.length > 0 && (
          <p className="tm-sum">
            合计 <strong className="tm-accent-text">{fmtHours(top)} 小时</strong> · 占本期总工时 {share(top, totalHours).toFixed(1)}%
          </p>
        )}
      </div>
      <p className="tm-muted">按所选期间已完成任务的实际工时从高到低展示；多人任务以任务总工时计一次，点击标题查看处理内容。</p>
      {tasks.length === 0 ? (
        <Empty text="所选期间暂无已记录工时的完成任务" />
      ) : (
        <div className="dt-card tm-table-wrap">
          <table className="tm-table top">
            <thead>
              <tr>
                {["排名", "任务", "实际工时", "客户 / 环境", "负责人", "类型", "完成日期", "改进跟踪"].map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tasks.map((t, i) => (
                <tr key={t.id}>
                  <td>
                    <span className={`tm-rank ${i === 0 ? "first" : ""}`}>{i + 1}</span>
                  </td>
                  <td className="tm-col-title">
                    <button type="button" className="tm-link" onClick={() => onOpenTask(t)}>
                      {t.title}
                    </button>
                  </td>
                  <td className="tm-col-bar">
                    <strong className="tm-num tm-accent-text tm-nowrap">{fmtHours(t.actual_hours)} 小时</strong>
                    <span className="tm-muted tm-block">占本期 {share(t.actual_hours, totalHours).toFixed(1)}%</span>
                    <span className="tm-track" aria-hidden="true">
                      <i style={{ width: `${share(t.actual_hours, totalHours)}%` }} />
                    </span>
                  </td>
                  <td className="tm-col-cust">
                    <span className="tm-block">{t.customer_name || "未关联客户"}</span>
                    <span className="tm-muted tm-block">{t.environment || "未设置环境"}</span>
                  </td>
                  <td className="tm-nowrap">{t.assignee || "未指派"}</td>
                  <td className="tm-nowrap">{t.task_type || "未分类"}</td>
                  <td className="tm-nowrap tm-muted">{fmtDateWeek(t.completed_at)}</td>
                  <td className="tm-col-improve">
                    <ImprovementLinks context={{ task: t }} improvements={improvements} onOpenTask={onOpenTask} onEdit={onEdit} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details id="ed-team-improvements" className="dt-card tm-box tm-details">
        <summary>查看全部改进任务（{improvements.length} 项）</summary>
        <div className="tm-improve-all">
          {improvements.length ? <ImprovementLinks context={{}} improvements={improvements} onOpenTask={onOpenTask} onEdit={onEdit} /> : <p className="tm-faint">暂无关联改进任务</p>}
        </div>
      </details>
    </section>
  );
}

/* ---------- 待办与风险 ---------- */

const WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
function TodoCalendar({
  tasks,
  summary,
  onOpenTask,
  onDrilldown,
  coordination,
  onEditCoordination,
}: {
  tasks: WorkTask[];
  summary: Analytics["summary"];
  onOpenTask: (t: WorkTask) => void;
  onDrilldown: (t: Drilldown) => void;
  coordination: WorkTask[];
  onEditCoordination: (t: WorkTask) => void;
}) {
  const now = Date.now();
  const [today] = analyticsDateRange("today");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [day, setDay] = useState(today);
  const open = tasks.filter((t) => t.status !== "completed");
  const owners = inProgressOwners(open);
  const undated = open.filter((t) => !deadlineDay(t));
  const dated = open.filter((t) => deadlineDay(t));
  const selected = dueOn(dated, day);
  const monthCount = dated.filter((t) => deadlineDay(t).startsWith(month)).length;
  const change = (next: string) => {
    if (!validMonth(next)) return;
    setMonth(next);
    setDay(next === today.slice(0, 7) ? today : `${next}-01`);
  };
  const chip = (label: string, metric: Drilldown["metric"], tone: string) => (
    <button type="button" className={`tm-chip ${tone}`} onClick={() => onDrilldown({ metric })}>
      {label}
    </button>
  );
  const card = (t: WorkTask) => {
    const tone = taskTone(t, now);
    return (
      <button key={t.id} type="button" title={taskHint(t)} className={`tm-todo ${tone}`} onClick={() => onOpenTask(t)}>
        <span className="tm-todo-top">
          <span>{t.task_type || "未分类"}</span>
          <span className={`tm-tone ${tone}`}>{TONE_LABEL[tone]}</span>
        </span>
        <b>{t.title}</b>
        <span>
          {t.customer_name || "未关联客户"} · {t.environment || "未设置环境"}
        </span>
        {t.task_type === "版本升级" && (
          <span>
            {t.type_fields?.current_version || "—"} → {t.type_fields?.target_version || "—"}
          </span>
        )}
        <span>{t.assignee || "未指派"}</span>
        {t.block_reason && t.status === "blocked" && <span className="tm-amber">{t.block_reason}</span>}
        {t.due_at && <span>截止 {fmtDateTimeWeek(t.due_at)}</span>}
        <span className="tm-accent-text">查看详情</span>
      </button>
    );
  };
  return (
    <section id="ed-team-todo" aria-label="待办事项日历" className="dt-card tm-flush">
      <div className="tm-todo-head">
        <div>
          <h3 className="tm-h3">待办事项</h3>
          <p className="tm-muted">ED 平台全部环境的当前待办，按截止日期查看；月份独立于历史分析日期。</p>
        </div>
        <div className="tm-btns">
          <button type="button" className="tm-icon-btn" aria-label="待办日历上个月" onClick={() => change(shiftMonth(month, -1))}>
            <ChevronLeft size={16} />
          </button>
          <input type="month" aria-label="待办月份" className="dt-date tm-month" value={month} onChange={(e) => change(e.target.value)} />
          <button type="button" className="tm-icon-btn" aria-label="待办日历下个月" onClick={() => change(shiftMonth(month, 1))}>
            <ChevronRight size={16} />
          </button>
          <button
            type="button"
            className="tk-btn"
            onClick={() => {
              setMonth(today.slice(0, 7));
              setDay(today);
            }}
          >
            回到今天
          </button>
        </div>
      </div>
      <div className="tm-band">
        {chip(`当前逾期 ${summary.overdue_count}`, "overdue", "overdue")}
        {chip(`当前阻塞 ${summary.blocked_count}`, "blocked", "blocked")}
        {chip(`待认领 ${summary.pending_count}`, "pending", "pending")}
        {chip(`进行中 ${summary.in_progress_count}`, "in_progress", "active")}
        {chip(`近期 7 天到期（含今天） ${summary.due_soon_count || 0}`, "due_soon", "due7")}
        <span className="tm-muted">
          本月 {monthCount} 项 · 未设截止日期 {undated.length} 项
        </span>
        {open.length < summary.open_count && (
          <span className="tm-amber">
            日历仅载入截止日期最早的 {open.length} 项（共 {summary.open_count} 项在办），完整清单请点击上方统计查看
          </span>
        )}
      </div>
      <div aria-label="进行中任务分配" className="tm-band">
        <span className="tm-muted tm-strong-muted">进行中任务分配</span>
        {owners.length === 0 ? (
          <span className="tm-faint">暂无进行中任务</span>
        ) : (
          <dl className="tm-owners">
            {owners.map(({ name, count }) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>
                  {count} <small>项</small>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div id="ed-team-coordination" aria-label="待协调事项" className="tm-band tm-coord">
        <div className="tm-row-between">
          <h4 className="tm-h4">
            待协调事项 <span className="tm-faint">{coordination.length} 项</span>
          </h4>
          <span className="tm-muted">当前阻塞和已标记需协调的任务</span>
        </div>
        {coordination.length === 0 ? (
          <p className="tm-faint">当前暂无待协调事项</p>
        ) : (
          <div className="tm-table-wrap tm-scroll-y short">
            <table className="tm-table">
              <thead>
                <tr>
                  {["优先级 / 任务", "负责人", "影响", "依赖方", "下一步", ""].map((h) => (
                    <th key={h} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {coordination.map((t) => (
                  <tr key={t.id}>
                    <td className="tm-col-title">
                      <span className={`tm-prio ${t.priority || "P3"}`}>{t.priority || "P3"}</span>
                      <button type="button" className="tm-link" onClick={() => onOpenTask(t)}>
                        {t.title}
                      </button>
                      {t.block_reason && <p className="tm-amber">{t.block_reason}</p>}
                    </td>
                    <td className="tm-nowrap">{t.assignee || "未指派"}</td>
                    <td className="tm-pre tm-col-text">{t.management?.coordination?.impact || "待补充"}</td>
                    <td className="tm-pre tm-col-dep">{t.management?.coordination?.dependency || "待补充"}</td>
                    <td className="tm-pre tm-col-text">{t.management?.coordination?.next_step || "待补充"}</td>
                    <td className="tm-nowrap">
                      <button type="button" className="dt-link" onClick={() => onEditCoordination(t)}>
                        更新协调信息
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="tm-cal-wrap">
        <div className="tm-cal-main">
          <div className="tm-cal-legend">
            {(["active", "pending", "blocked", "overdue"] as Tone[]).map((t) => (
              <span key={t}>
                <i className={`tm-tone-dot ${t}`} aria-hidden="true" />
                {TONE_LABEL[t]}
              </span>
            ))}
          </div>
          <div className="tm-cal-scroll">
            <div className="tm-cal">
              {WEEK.map((w) => (
                <div key={w} className="tm-cal-wd">
                  {w}
                </div>
              ))}
              {calendarDays(month).map((d) => {
                const events = dueOn(dated, d);
                return (
                  <div key={d} className={`tm-cal-day ${d.startsWith(month) ? "" : "out"} ${day === d ? "on" : ""}`}>
                    <button type="button" className="tm-cal-num" aria-label={`${d}，${events.length}项待办`} aria-pressed={day === d} onClick={() => setDay(d)}>
                      <span className={d === today ? "today" : ""}>{Number(d.slice(-2))}</span>
                      {d === today && <small className="tm-accent-text">今天</small>}
                      {events.length > 0 && <small className="tm-faint tm-push">{events.length} 项</small>}
                    </button>
                    {events.slice(0, 2).map((t) => {
                      const tone = taskTone(t, now);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          title={taskHint(t)}
                          aria-label={`${d} ${t.title} ${TONE_LABEL[tone]}`}
                          className={`tm-cal-ev ${tone}`}
                          onClick={() => {
                            setDay(d);
                            onOpenTask(t);
                          }}
                        >
                          {t.title}
                        </button>
                      );
                    })}
                    {events.length > 2 && (
                      <button type="button" className="tm-cal-more" aria-label={`查看${d}全部${events.length}项待办`} onClick={() => setDay(d)}>
                        查看全部 {events.length} 项
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {monthCount === 0 && <p className="tm-faint tm-gap-top">本月没有设定截止日期的待办，可切换月份或查看未设截止日期的任务。</p>}
        </div>
        <section aria-label="待办当日安排" className="tm-day">
          <div className="tm-row-between">
            <span className="tm-faint">当日安排</span>
            <h4 className="tm-h4">
              {Number(day.slice(5, 7))} 月 {Number(day.slice(8))} 日 <small className="tm-faint">{selected.length} 项</small>
            </h4>
          </div>
          <div className="tm-day-list">
            {selected.length === 0 ? (
              <div className="tm-day-empty">
                <CalendarDays size={24} aria-hidden="true" />
                <b>当天暂无待办</b>
                <p>选择日历中有记录的日期查看任务。</p>
              </div>
            ) : (
              selected.map(card)
            )}
          </div>
          <p className="tm-day-tip">
            <Clock3 size={14} aria-hidden="true" />
            截止时间是承诺时间，实际工时按完成日期统计。
          </p>
        </section>
      </div>
      {undated.length > 0 && (
        <details className="tm-details tm-undated">
          <summary>未设截止日期的待办（{undated.length} 项）</summary>
          <div className="tm-undated-grid">{undated.map(card)}</div>
        </details>
      )}
    </section>
  );
}

function RiskTable({ kind, stats, types, onOpenTask }: { kind: "blocked" | "overdue"; stats: Analytics; types: WorkTaskType[]; onOpenTask: (t: WorkTask) => void }) {
  const tasks =
    kind === "blocked" ? [...stats.blocked_tasks].sort((a, b) => b.blocked_hours - a.blocked_hours) : [...stats.overdue_tasks].sort((a, b) => b.overdue_hours - a.overdue_hours);
  const heads = kind === "blocked" ? ["标题", "类型", "负责人", "客户", "阻塞原因", "已阻塞", "开始时间"] : ["标题", "类型", "负责人", "客户", "状态", "当前截止时间", "已逾期"];
  return (
    <div className="tm-section">
      <h4 className="tm-h4">
        {kind === "blocked" ? "阻塞问题" : "逾期任务"}（按时长降序，展示前 {tasks.length} 条 / 共 {kind === "blocked" ? stats.summary.blocked_count : stats.summary.overdue_count} 条）
      </h4>
      {tasks.length === 0 ? (
        <Empty text={kind === "blocked" ? "当前没有阻塞任务" : "当前没有逾期任务"} />
      ) : (
        <div className="dt-card tm-table-wrap">
          <table className="tm-table">
            <thead>
              <tr>
                {heads.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id}>
                  <td className="tm-col-title">
                    <button type="button" className="tm-link" onClick={() => onOpenTask(t)}>
                      {t.title}
                    </button>
                  </td>
                  <td className="tm-nowrap">
                    {t.task_type || "-"}
                    {t.task_type && !isKnownType(t.task_type, types) && types.length > 0 && <span className="tm-faint"> 待归类</span>}
                  </td>
                  <td className="tm-nowrap">{t.assignee || "未指派"}</td>
                  <td>{t.customer_name || "未关联客户"}</td>
                  {kind === "blocked" ? (
                    <>
                      <td className="tm-amber-text tm-col-text">{t.block_reason || "-"}</td>
                      <td className="tm-nowrap">{fmtDuration("blocked_hours" in t ? (t as { blocked_hours: number }).blocked_hours : 0)}</td>
                      <td className="tm-nowrap tm-muted">{t.blocked_at ? fmtDateTimeWeek(t.blocked_at) : "-"}</td>
                    </>
                  ) : (
                    <>
                      <td>
                        <span className={`et-status ${t.status}`}>{STATUS_LABELS[t.status] || t.status}</span>
                      </td>
                      <td className="tm-nowrap tm-muted">{t.due_at ? fmtDateTimeWeek(t.due_at) : "-"}</td>
                      <td className="tm-nowrap tm-red-text">{fmtDuration("overdue_hours" in t ? (t as { overdue_hours: number }).overdue_hours : 0)}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
