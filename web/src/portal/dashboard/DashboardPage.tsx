// 运维目标看板：版面、口径、按钮照旧系统「运维目标与风险看板」（筛选、四个当前风险、四块目标进展、需要跟进清单、期间业务趋势、统计口径），
// 颜色和字体走工作台。点指标看明细；「查看」一条记录：已搬进工作台的（ED 任务、故障、跟进记录、客户环境）在工作台打开，其余去旧系统
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  ArrowRight,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  Clock3,
  Database,
  Filter,
  Info,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { fetchPortalMe, todayBJ } from "../api";
import PortalGate from "../PortalGate";
import Modal from "../duty/Modal";
import { ENV_TYPES, envLabel } from "../customers/api";
import { LineChart, type LineSeries } from "../edtasks/team/charts";
import { OTHER_COLOR, SERIES } from "../edtasks/team/api";
import MetricDetails from "./MetricDetails";
import { RecordLink, RecordTitle } from "./Records";
import {
  DOMAINS,
  RISK_GROUPS,
  SOURCE_LABELS,
  dashboardPeriod,
  fetchDashboard,
  filterError,
  filterRisks,
  metricValue,
  timeLabel,
  type DashboardData,
  type DashboardFilter,
  type DashboardMetric,
  type DashboardRecord,
} from "./api";
import "../portal.css";
import "../duty/duty.css";
import "../changes/changes.css";
import "../edtasks/team/team.css";
import "./dashboard.css";

const DOMAIN_ICONS = { incidents: Activity, delivery: ClipboardCheck, improvement: CheckCheck, environment: ShieldCheck };
const RISK_TILES = [
  { title: "未恢复故障", kind: "incident", source: "incidents", icon: ShieldAlert, group: "incident" },
  { title: "交付待跟进", kind: "task", source: "tasks", icon: Clock3, group: "task" },
  { title: "复盘待跟进", kind: "review", source: "reviews", icon: CheckCheck, group: "review" },
  { title: "授权待跟进", kind: "license", source: "licenses", icon: ShieldCheck, group: "environment" },
];
const TRENDS = [
  ["delivery", "到期与正常完成"],
  ["incidents", "故障发生"],
  ["completed", "任务完成"],
] as const;
type TrendKey = (typeof TRENDS)[number][0];
const PAGE = 20;

export default function DashboardPage() {
  const [ready, setReady] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const loadMe = useCallback(() => {
    setGateError(null);
    fetchPortalMe(true)
      .then(() => setReady(true))
      .catch((e: Error) => setGateError(e.message));
  }, []);
  useEffect(loadMe, [loadMe]);
  if (!ready) return <PortalGate what="目标看板" oldPath="/ops/dashboard" error={gateError} onRetry={loadMe} />;
  return <Dashboard />;
}

function Dashboard() {
  const [preset, setPreset] = useState("30");
  const [draft, setDraft] = useState<DashboardFilter>(() => dashboardPeriod(30));
  const [filter, setFilter] = useState<DashboardFilter>(draft);
  const [filterErr, setFilterErr] = useState("");
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<DashboardMetric | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [group, setGroup] = useState("all");
  const [search, setSearch] = useState("");
  const [riskPage, setRiskPage] = useState(1);
  const [trendKey, setTrendKey] = useState<TrendKey>("delivery");
  const customers = useRef<string[]>([]);
  const followRef = useRef<HTMLElement>(null);
  const filterKey = JSON.stringify(filter);
  const lastKey = useRef("");

  useEffect(() => {
    let stop = false;
    setLoading(true);
    setError("");
    // 换了筛选条件先清掉旧结果；同一条件刷新时保留，免得整页闪
    if (lastKey.current !== filterKey) {
      setData(null);
      setSelected(null);
      lastKey.current = filterKey;
    }
    fetchDashboard(JSON.parse(filterKey) as DashboardFilter)
      .then((d) => {
        if (stop) return;
        if (!d) throw new Error("数据读取失败，请重试");
        setData(d);
        customers.current = d.customers ?? [];
      })
      .catch((e: Error) => !stop && setError(e.message || "数据读取失败，请重试"))
      .finally(() => !stop && setLoading(false));
    return () => {
      stop = true;
    };
  }, [filterKey, refresh]);

  const failures = Object.entries(data?.sources ?? {}).filter(([, s]) => s.state === "error");
  const allRisks = data?.risks ?? [];
  const risks = useMemo(() => filterRisks(data?.risks ?? [], group, search), [data, group, search]);
  useEffect(() => setRiskPage(1), [group, search, filterKey, refresh]);
  const count = (kind: string, source: string) =>
    data?.sources[source]?.state === "ready" && (kind !== "license" || data.sources.environments?.state === "ready")
      ? String(allRisks.filter((r) => r.kind === kind).length)
      : "—";

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const start = draft.start.trim(),
      end = draft.end.trim();
    const err = filterError(start, end);
    setFilterErr(err);
    if (!err) setFilter({ ...draft, start, end });
  };

  const trend = data?.trend ?? [];
  const trendReady = data?.sources[trendKey === "incidents" ? "incidents" : "tasks"]?.state === "ready";
  const trendSeries: LineSeries[] =
    trendKey === "incidents"
      ? [{ name: "发生故障", color: SERIES[0], values: trend.map((p) => p.incidents) }]
      : trendKey === "completed"
        ? [{ name: "完成流转任务", color: SERIES[2], values: trend.map((p) => p.completed) }]
        : [
            { name: "当前截止到期", color: OTHER_COLOR, values: trend.map((p) => p.due) },
            { name: "正常完成", color: SERIES[0], values: trend.map((p) => p.normal_completed) },
          ];
  const today = todayBJ();

  return (
    <div className="dt-page gd-page">
      <div className="dt-view">
        <div className="bc-head">
          <h2 className="bc-h2">运维目标与风险看板</h2>
          <div className="gd-head-acts">
            <span className="dt-faint gd-asof">{loading ? "正在更新…" : data ? `数据截至 ${timeLabel(data.as_of)} · 北京时间` : "数据尚未读取"}</span>
            <button type="button" className="tk-btn dt-tall" disabled={loading} onClick={() => setRefresh((v) => v + 1)}>
              <RefreshCw size={14} className={loading ? "dt-spin" : ""} aria-hidden="true" />
              刷新
            </button>
            <button type="button" className="tk-btn dt-tall dt-quiet" onClick={() => setRulesOpen(true)}>
              <CircleHelp size={15} aria-hidden="true" />
              统计口径
            </button>
          </div>
        </div>

        <form className="dt-card gd-filter" noValidate onSubmit={submit}>
          <div className="gd-filter-row">
            <label className="bc-sel">
              <span>统计周期</span>
              <select
                aria-label="快捷统计周期"
                value={preset}
                onChange={(e) => {
                  const v = e.target.value;
                  setPreset(v);
                  setFilterErr("");
                  if (v !== "custom") setDraft({ ...dashboardPeriod(Number(v)), customer: draft.customer, environment: draft.environment });
                }}
              >
                <option value="7">近 7 天</option>
                <option value="30">近 30 天</option>
                <option value="90">近 90 天</option>
                <option value="custom">自定义</option>
              </select>
            </label>
            <label className="bc-sel">
              <span>开始日期</span>
              <input
                type="date"
                className="dt-date gd-date"
                aria-label="开始日期"
                required
                max={draft.end || today}
                value={draft.start}
                onChange={(e) => {
                  setPreset("custom");
                  setFilterErr("");
                  setDraft({ ...draft, start: e.target.value });
                }}
              />
            </label>
            <label className="bc-sel">
              <span>结束日期</span>
              <input
                type="date"
                className="dt-date gd-date"
                aria-label="结束日期"
                required
                min={draft.start}
                max={today}
                value={draft.end}
                onChange={(e) => {
                  setPreset("custom");
                  setFilterErr("");
                  setDraft({ ...draft, end: e.target.value });
                }}
              />
            </label>
            <label className="bc-sel bc-grow">
              <span>客户</span>
              <select value={draft.customer} onChange={(e) => setDraft({ ...draft, customer: e.target.value })}>
                <option value="">全部客户</option>
                {customers.current.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="bc-sel">
              <span>环境类型</span>
              <select value={draft.environment} onChange={(e) => setDraft({ ...draft, environment: e.target.value })}>
                <option value="">全部环境</option>
                {ENV_TYPES.map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="tk-btn primary dt-tall gd-apply">
              <Filter size={14} aria-hidden="true" />
              应用筛选
            </button>
          </div>
          {filterErr && (
            <p role="alert" className="gd-filter-err">
              {filterErr}
            </p>
          )}
          <p className="dt-faint gd-applied">
            已应用：{filter.start} 至 {filter.end}
            {filter.customer && ` · ${filter.customer}`}
            {filter.environment && ` · ${envLabel(filter.environment)}`}；当前风险与环境台账截至读取时刻。
          </p>
        </form>

        {error && (
          <div role="alert" className="dt-alert">
            <span>{error}，可点击右上角刷新重试。</span>
          </div>
        )}
        {failures.length > 0 && (
          <div role="alert" className="gd-warn">
            {failures.map(([k]) => SOURCE_LABELS[k] || k).join("、")}读取失败，对应指标暂停显示；异常清单仅覆盖本次成功读取的来源。
          </div>
        )}

        <section className="gd-risks" aria-label="当前风险概览">
          {RISK_TILES.map((t) => (
            <button
              key={t.title}
              type="button"
              className="dt-card gd-risk"
              onClick={() => {
                setGroup(t.group);
                followRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            >
              <t.icon size={18} className="gd-risk-ic" aria-hidden="true" />
              <div className="gd-risk-body">
                <span className="gd-risk-title">{t.title}</span>
                <span className="gd-risk-num">
                  <b>{data ? count(t.kind, t.source) : "—"}</b>
                  <small>项 · 当前</small>
                </span>
              </div>
              <ArrowRight size={14} className="gd-risk-arrow" aria-hidden="true" />
            </button>
          ))}
        </section>

        <div className="gd-section">
          <div className="gd-section-head">
            <h3 className="dt-card-title gd-h3">目标进展</h3>
            <span className="dt-faint gd-small">分子 / 分母可核对 · 点击指标查看明细</span>
          </div>
          <div className="gd-goals">
            {DOMAINS.map((d) =>
              data ? (
                <GoalCard key={d.key} domain={d} data={data} onOpen={setSelected} />
              ) : (
                <div key={d.key} role="status" className="dt-card gd-goal gd-goal-wait">
                  <span className="dt-card-title">{d.title}</span>
                  <p className="dt-faint">{loading ? "正在读取…" : "数据不可用"}</p>
                </div>
              ),
            )}
          </div>
        </div>

        <section ref={followRef} className="dt-card gd-follow" id="dashboard-follow-up">
          <div className="gd-follow-head">
            <div>
              <h3 className="dt-card-title gd-h3">
                需要跟进<span className="bc-count">{data ? risks.length : "—"}</span>
              </h3>
              <p className="dt-sub">当前事项，优先按严重等级排列；同一环境的版本与授权分别跟进。</p>
            </div>
            <label className="bc-search-box gd-search">
              <Search size={14} aria-hidden="true" />
              <input className="bc-input" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="搜索待跟进事项" placeholder="搜索事项、客户或责任人" />
            </label>
          </div>
          <div className="bc-tabs gd-tabs" role="tablist" aria-label="待跟进事项类型">
            {RISK_GROUPS.map((g) => (
              <button key={g.key} type="button" role="tab" aria-selected={group === g.key} className={group === g.key ? "on" : ""} onClick={() => setGroup(g.key)}>
                {g.label}
              </button>
            ))}
          </div>
          {!data ? (
            <p role="status" className="gd-empty">
              {loading ? "正在读取事项…" : "请先恢复数据读取"}
            </p>
          ) : !risks.length ? (
            <div className="gd-empty">
              <ClipboardCheck size={26} aria-hidden="true" />
              <p>{search ? "没有匹配的事项" : failures.length ? "已成功读取的来源中没有匹配事项" : "当前筛选下没有待跟进事项"}</p>
              <p className="dt-faint gd-small">{search ? "试试其他客户、事项或责任人关键词" : "仍可查看各项指标明细核对业务记录"}</p>
            </div>
          ) : (
            <FollowTable rows={risks.slice((riskPage - 1) * PAGE, riskPage * PAGE)} />
          )}
          {data && risks.length > 0 && (
            <div className="gd-pager">
              <span>
                第 {(riskPage - 1) * PAGE + 1}–{Math.min(riskPage * PAGE, risks.length)} 项，共 {risks.length} 项
              </span>
              <div className="dt-pager">
                <button type="button" aria-label="待跟进事项上一页" disabled={riskPage <= 1} onClick={() => setRiskPage((v) => v - 1)}>
                  <ChevronLeft size={15} />
                </button>
                <button type="button" aria-label="待跟进事项下一页" disabled={riskPage * PAGE >= risks.length} onClick={() => setRiskPage((v) => v + 1)}>
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="dt-card gd-trend">
          <div className="gd-follow-head">
            <div>
              <h3 className="dt-card-title gd-h3">期间业务趋势</h3>
              <p className="dt-sub">按事件日期统计实际数量，今天的数据尚未结束。</p>
            </div>
            <label className="bc-sel">
              <select aria-label="趋势指标" value={trendKey} onChange={(e) => setTrendKey(e.target.value as TrendKey)}>
                {TRENDS.map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!data || !trendReady ? (
            <p className="gd-empty">{loading ? "正在读取趋势…" : "对应来源读取失败，暂无可用趋势"}</p>
          ) : !trend.length ? (
            <p className="gd-empty">所选期间暂无趋势数据</p>
          ) : (
            <>
              <LineChart
                labels={trend.map((p) => p.date.slice(5))}
                series={trendSeries}
                ariaLabel="期间业务趋势图，具体每日数值可展开下方数据表"
                tip={(i) => ({
                  title: `${trend[i].date}${trend[i].partial ? "（进行中）" : ""}`,
                  lines: trendSeries.map((s) => ({ color: s.color, label: s.name, value: String(s.values[i]) })),
                })}
              />
              <details className="gd-trend-table">
                <summary>查看每日数值与统计说明</summary>
                <p>
                  故障按实际发生日期；到期队列按当前截止日期，正常完成采用改期、3 天宽限和任务投诉标记口径；完成任务按记录的完成时间，均排除日常填报。历史补录会修正对应日期。
                </p>
                <div className="tm-table-wrap plain gd-trend-scroll">
                  <table className="tm-table compact">
                    <thead>
                      <tr>
                        <th>日期</th>
                        {trendSeries.map((s) => (
                          <th key={s.name}>{trendKey === "completed" ? "完成任务" : s.name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {trend.map((p, i) => (
                        <tr key={p.date}>
                          <td>
                            {p.date}
                            {p.partial ? "（进行中）" : ""}
                          </td>
                          {trendSeries.map((s) => (
                            <td key={s.name}>{s.values[i]}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          )}
        </section>

        {data && (data.notices ?? []).length > 0 && (
          <div className="gd-notices">
            <Info size={16} aria-hidden="true" />
            <div>
              {(data.notices ?? []).map((n) => (
                <p key={n}>{n}</p>
              ))}
            </div>
          </div>
        )}
      </div>

      {selected && <MetricDetails key={`${selected.key}:${filterKey}`} metric={selected} filter={filter} onClose={() => setSelected(null)} />}
      {rulesOpen && (
        <Modal title="统计口径与数据范围" description="统一使用北京时间；周期指标和当前台账分别统计。" size="2xl" onClose={() => setRulesOpen(false)}>
          <div className="gd-rules">
            <div className="dt-info">仅统计已明确归属 ED 的业务。未配置业务目标前展示实际，不通过临时权重生成综合成绩。零样本、待核实与读取失败独立显示。</div>
            {data?.metrics.map((m) => (
              <section key={m.key}>
                <h4>
                  {m.label}
                  <span>{m.scope === "current" ? "截至当前" : "统计期内"}</span>
                </h4>
                <p>{m.definition}</p>
                <small>
                  <Database size={12} aria-hidden="true" />
                  {SOURCE_LABELS[m.source] || m.source} · {data.version}
                </small>
              </section>
            ))}
            {!data && <p className="dt-faint">数据加载后可查看每项指标的完整定义。</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}

function GoalCard({ domain, data, onOpen }: { domain: (typeof DOMAINS)[number]; data: DashboardData; onOpen: (m: DashboardMetric) => void }) {
  const metrics = data.metrics.filter((m) => m.domain === domain.key);
  const primary = metrics.find((m) => m.key === domain.primary);
  const Icon = DOMAIN_ICONS[domain.key];
  const scope = primary?.key === "license_coverage" ? "仅维保中客户" : primary?.scope === "current" ? "当前台账" : "统计期内";
  return (
    <section className="dt-card gd-goal">
      <div className="gd-goal-head">
        <span className={`gd-ic ${domain.tone}`}>
          <Icon size={19} aria-hidden="true" />
        </span>
        <div>
          <h4>{domain.title}</h4>
          <p>{domain.hint}</p>
        </div>
      </div>
      <button type="button" className="gd-primary" disabled={!primary || primary.state === "error"} onClick={() => primary && onOpen(primary)}>
        <span className="gd-primary-top">
          <span>{primary?.label}</span>
          <span className="gd-scope">{scope}</span>
        </span>
        <span className={`gd-value ${primary?.actual == null ? "small" : ""}`}>{metricValue(primary)}</span>
        <span className="gd-ratio">
          {primary?.state === "error"
            ? "数据读取失败，请刷新重试"
            : primary?.state === "empty"
              ? "分母为 0，不判定达标状态"
              : `${primary?.numerator} / ${primary?.denominator} 项${primary?.state === "pending" ? ` · ${primary.unverified} 项待核实` : " · 查看明细 →"}`}
        </span>
        {primary?.state === "empty" && primary.unverified > 0 && <span className="gd-unverified">另有 {primary.unverified} 项待补充统计依据</span>}
      </button>
      <div className="gd-goal-foot">
        {metrics
          .filter((m) => m.key !== domain.primary)
          .map((m) => (
            <button key={m.key} type="button" className="gd-sub-metric" disabled={m.state === "error"} onClick={() => onOpen(m)}>
              <span>{m.label}</span>
              <b>{metricValue(m)}</b>
            </button>
          ))}
        {metrics.length === 1 && <p className="gd-sub-note">恢复率描述已登记故障，不代表可用性</p>}
        <p className="gd-target">目标待配置 · 先观察实际结果</p>
      </div>
    </section>
  );
}

function FollowTable({ rows }: { rows: DashboardRecord[] }) {
  return (
    <div className="tm-table-wrap">
      <table className="tm-table gd-table">
        <thead>
          <tr>
            <th className="gd-col-title">事项与客户</th>
            <th>责任人</th>
            <th>状态</th>
            <th>下一步 / 截止日期</th>
            <th className="gd-col-act">操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="gd-col-title">
                <RecordTitle row={r} />
              </td>
              <td className="gd-owner">{r.owner || "待明确"}</td>
              <td>
                <span className="gd-status">{r.status}</span>
              </td>
              <td>
                <div className="gd-next">
                  <span>{r.next_step || "核实记录并跟进处理"}</span>
                  <small>{r.due_at ? `截止 ${timeLabel(r.due_at)}` : "期限待确认"}</small>
                </div>
              </td>
              <td className="gd-col-act">
                <RecordLink row={r} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
