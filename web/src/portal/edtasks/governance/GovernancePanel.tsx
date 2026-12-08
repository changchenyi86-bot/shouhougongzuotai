// 运维治理：治理事项、阻塞历史两个子页。版面、按钮、筛选、列表、详情、弹窗都照旧系统，颜色和字体走工作台
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowUpRight, Building2, CheckCheck, CircleCheck, Clock3, History, Inbox, Plus, RefreshCw, Search, X } from "lucide-react";
import Modal from "../../duty/Modal";
import type { PortalUser } from "../../api";
import { STATUS_LABELS, fetchTypes, fmtDateTimeWeek, type WorkTaskType } from "../api";
import { EdLink } from "../fields";
import { GOVERNANCE_STATUS, improvementSourceLabel, improvementSourceURL } from "../logic";
import { AssignmentModal, EnvironmentConfirmModal, GovernanceForm, ResultModal, TaskLinkModal } from "./GovernanceForms";
import {
  BLOCK_PAGE_SIZE,
  BLOCK_STATUS,
  EMPTY_FILTERS,
  blockDuration,
  blockHistoryDates,
  closeGovernance,
  executionSummary,
  getGovernance,
  hours2,
  listBlockHistory,
  listGovernancePage,
  progressText,
  saveEvaluation,
  splitNames,
  statusTone,
  unlinkTask,
  type BlockEvent,
  type BlockFilters,
  type BlockHistoryPage,
  type GovRoute,
  type Governance,
  type GovernanceFilters,
  type GovernanceSummary,
  type TargetDetail,
} from "./api";
import "./governance.css";

/** 页面在前台时每 15 秒刷新一次，和旧系统一样 */
function usePolling(fn: () => void, ms = 15000, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    const tick = () => document.visibilityState !== "hidden" && ref.current();
    const timer = setInterval(tick, ms);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [ms, enabled]);
}

export default function GovernancePanel({ me, notify, route, onRoute }: { me: PortalUser; notify: (t: string) => void; route: GovRoute; onRoute: (r: Partial<GovRoute>) => void }) {
  return (
    <section className="gv-page" aria-label="ED 运维治理">
      <div className="gv-views" role="group" aria-label="运维治理视图">
        {(
          [
            ["items", "治理事项"],
            ["history", "阻塞历史"],
          ] as const
        ).map(([view, label]) => (
          <button key={view} type="button" aria-pressed={route.view === view} className={route.view === view ? "on" : ""} onClick={() => onRoute({ view })}>
            {label}
          </button>
        ))}
      </div>
      {route.view === "history" ? <BlockHistoryPanel /> : <ItemsPanel me={me} notify={notify} route={route} onRoute={onRoute} />}
    </section>
  );
}

/* ---------- 小部件 ---------- */

export function StatusPill({ status, label }: { status: string; label?: string }) {
  return <span className={`gv-pill ${statusTone(status)}`}>{label || GOVERNANCE_STATUS[status] || status}</span>;
}
function Metric({ name, value, note, icon: Icon, tone, on, onClick }: { name: string; value: ReactNode; note: string; icon: typeof Clock3; tone: string; on?: boolean; onClick?: () => void }) {
  const body = (
    <>
      <div className="et-stat-top">
        <span>{name}</span>
        <span className={`bc-stat-ic ${tone}`}>
          <Icon size={16} aria-hidden="true" />
        </span>
      </div>
      <div className="et-stat-num">{value}</div>
      <div className="et-stat-note">
        <span>{note}</span>
        {onClick && <ArrowUpRight size={14} aria-hidden="true" />}
      </div>
    </>
  );
  return onClick ? (
    <button type="button" aria-pressed={Boolean(on)} className={`dt-card et-stat ${on ? "on" : ""}`} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="dt-card et-stat gv-stat-static">{body}</div>
  );
}
/** 详情里几块列表共用的分页：共 N 项，每页 [10] 项 … 上一页 1 / 3 下一页 */
function Pager({ label, text, unit, page, pages, size, sizes = [10, 20, 50], onPage, onSize }: { label: string; text: string; unit: string; page: number; pages: number; size: number; sizes?: number[]; onPage: (p: number) => void; onSize: (s: number) => void }) {
  return (
    <div className="gv-pager">
      <div className="gv-pager-size">
        <span>{text}，每页</span>
        <select aria-label={`${label}每页条数`} value={size} onChange={(e) => onSize(Number(e.target.value))}>
          {sizes.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <span>{unit}</span>
      </div>
      <div className="gv-pager-btns">
        <button type="button" aria-label={`${label}上一页`} disabled={page <= 1} onClick={() => onPage(Math.max(1, page - 1))}>
          上一页
        </button>
        <span>
          {page} / {pages}
        </span>
        <button type="button" aria-label={`${label}下一页`} disabled={page >= pages} onClick={() => onPage(Math.min(pages, page + 1))}>
          下一页
        </button>
      </div>
    </div>
  );
}
/** 本地分页：返回当前页的行、安全页码和总页数 */
function usePaged<T>(rows: T[], initialSize = 10) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(initialSize);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const safe = Math.min(page, pages);
  return {
    rows: rows.slice((safe - 1) * size, safe * size),
    page: safe,
    pages,
    size,
    setPage,
    setSize: (s: number) => {
      setSize(s);
      setPage(1);
    },
  };
}

/* ---------- 治理事项 ---------- */

function ExecutionProgress({ g }: { g: Governance }) {
  const rows = (
    [
      ["客户已完成", g.completed_customers, g.customer_count],
      ["环境已完成", g.completed_environments, g.environment_count],
      ["成果已完成", g.completed_common, g.common_count],
    ] as const
  ).filter(([, , total]) => total > 0);
  if (!rows.length) return <p className="gv-muted">{g.kind === "efficiency" ? (g.result ? "验证结果已记录" : "分析与改进中") : "待确认执行范围"}</p>;
  return (
    <div className="gv-progress">
      {rows.map(([label, done, total]) => (
        <div key={label}>
          <div className="gv-progress-top">
            <span>{label}</span>
            <span className="gv-num">
              {done} / {total}
            </span>
          </div>
          <div className="gv-bar" aria-hidden="true">
            <i className={done >= total ? "done" : ""} style={{ width: `${Math.min(100, Math.max(0, (done / total) * 100))}%` }} />
          </div>
        </div>
      ))}
      {g.excluded_count > 0 && <p className="gv-muted">{g.excluded_count} 项不适用</p>}
    </div>
  );
}
const overdue = (g: Governance) => g.status !== "completed" && g.status !== "blocked" && Boolean(g.due_at) && Date.parse(g.due_at) < Date.now();
const bjClock = (iso: string) => new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(iso));

function ItemsPanel({ me, notify, route, onRoute }: { me: PortalUser; notify: (t: string) => void; route: GovRoute; onRoute: (r: Partial<GovRoute>) => void }) {
  const [types, setTypes] = useState<WorkTaskType[]>([]);
  const [filters, setFilters] = useState<GovernanceFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<Governance[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<GovernanceSummary>({});
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState("");
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<Governance | null>(null);
  const [detailError, setDetailError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Governance | null>(null);
  const [linking, setLinking] = useState<{ record: Governance; customer: string } | null>(null);
  const [listError, setListError] = useState("");

  useEffect(() => {
    fetchTypes()
      .then(setTypes)
      .catch(() => setTypes([]));
  }, []);
  usePolling(() => setReload((v) => v + 1));

  // 列表和四个数一起取；翻到超出范围的页就退回最后一页
  useEffect(() => {
    let stop = false;
    const timer = setTimeout(() => {
      setLoading(true);
      listGovernancePage(filters, page, pageSize)
        .then((d) => {
          if (stop) return;
          const last = Math.max(1, Math.ceil((d?.total || 0) / pageSize));
          if (page > last) return setPage(last);
          setItems(d?.items ?? []);
          setTotal(d?.total || 0);
          setSummary(d?.summary ?? {});
          setUpdatedAt(new Date().toISOString());
          setError("");
        })
        .catch((e: Error) => !stop && setError(e.message || "治理加载失败"))
        .finally(() => !stop && setLoading(false));
    }, 200);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [filters, page, pageSize, reload]);

  // 带着来源进来：直接打开新建表
  const source = route.source;
  useEffect(() => {
    if (!source) return;
    setEditing(null);
    setFormOpen(true);
  }, [source]);

  // 打开详情：地址里的编号决定开哪项；打开期间每 15 秒刷新，刷新失败保留上次的
  const shown = useRef(0);
  const [detailTick, setDetailTick] = useState(0);
  usePolling(() => setDetailTick((v) => v + 1), 15000, Boolean(route.id));
  useEffect(() => {
    if (!route.id) {
      shown.current = 0;
      setDetail(null);
      setDetailError("");
      return;
    }
    let stop = false;
    setDetailError("");
    setDetail((v) => (v?.id === route.id ? v : null));
    getGovernance(route.id)
      .then((g) => {
        if (stop) return;
        shown.current = g.id;
        setDetail(g);
      })
      .catch((e: Error) => {
        if (stop) return;
        if (shown.current === route.id) return setDetailError(e.message || "详情加载失败");
        notify(e.message || "治理详情加载失败");
        onRoute({ id: 0, mine: false });
      });
    return () => {
      stop = true;
    };
  }, [route.id, reload, detailTick, notify, onRoute]);

  const apply = (patch: Partial<GovernanceFilters>) => {
    setPage(1);
    setFilters((f) => ({ ...f, ...patch }));
  };
  const saved = useCallback(
    (record: Governance, toast: string | null = "治理事项已保存") => {
      setDetail(record);
      shown.current = record.id;
      setReload((v) => v + 1);
      if (toast) notify(toast);
      onRoute({ id: record.id, source: null });
    },
    [notify, onRoute],
  );
  const closeForm = () => {
    setFormOpen(false);
    setEditing(null);
    if (source) onRoute({ source: null, id: detail?.id || 0 });
  };
  const linkRecord = (g: Governance) =>
    getGovernance(g.id)
      .then((v) => setLinking({ record: v, customer: "" }))
      .catch((e: Error) => setListError(e.message || "治理加载失败"));

  const cards = [
    { name: "未完成事项", key: "open", value: summary.open, note: "当前搜索范围 · 含阻塞事项", icon: Clock3, tone: "blue" },
    { name: "阻塞事项", key: "blocked", value: summary.blocked, note: "关联任务阻塞或执行信息异常 · 优先协调", icon: AlertTriangle, tone: "amber" },
    { name: "已关闭事项", key: "completed", value: summary.completed, note: "当前搜索范围 · 已确认结果", icon: CircleCheck, tone: "green" },
  ];
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const titleCell = (g: Governance) => (
    <div className="gv-title-cell">
      <div className="gv-meta">
        <span className="gv-id">#{g.id}</span>
        <span>{g.kind === "efficiency" ? "任务提效" : "公共问题"}</span>
      </div>
      <button type="button" className="gv-title" onClick={() => onRoute({ id: g.id, mine: false })}>
        {g.title}
      </button>
      <p className="gv-sub">{g.measure}</p>
    </div>
  );
  const due = (g: Governance) => <span className={overdue(g) ? "gv-red" : "gv-muted"}>{g.due_at ? fmtDateTimeWeek(g.due_at) : "未设置截止时间"}</span>;
  const actions = (g: Governance) => (
    <div className="gv-acts">
      <button type="button" className="bc-act-main" onClick={() => onRoute({ id: g.id, mine: false })}>
        查看治理
      </button>
      <button type="button" className="dt-link gv-quiet-link" onClick={() => void linkRecord(g)}>
        关联工单
      </button>
    </div>
  );

  return (
    <>
      <div className="bc-head">
        <h2 className="bc-h2">运维治理</h2>
        <div className="bc-head-btns">
          <button
            type="button"
            className="tk-btn primary dt-tall"
            onClick={() => {
              setEditing(null);
              setFormOpen(true);
            }}
          >
            <Plus size={15} aria-hidden="true" />
            新建治理
          </button>
          <button type="button" className="tk-btn dt-tall" disabled={loading} onClick={() => setReload((v) => v + 1)}>
            <RefreshCw size={15} className={loading ? "dt-spin" : ""} aria-hidden="true" />
            刷新
          </button>
        </div>
      </div>

      <div className="bc-stats et-stats" aria-label="治理概览">
        {cards.map((c) => (
          <Metric
            key={c.key}
            name={c.name}
            value={updatedAt ? (c.value ?? 0) : "—"}
            note={c.note}
            icon={c.icon}
            tone={c.tone}
            on={filters.status === c.key}
            onClick={() => apply({ status: filters.status === c.key ? "" : c.key })}
          />
        ))}
        <Metric name="客户待完成项" value={updatedAt ? (summary.open_customers ?? 0) : "—"} note="跨事项累计，同一客户可重复" icon={Building2} tone="gray" />
      </div>

      <section className="dt-card gv-filters">
        <div className="gv-filter-row">
          <label className="gv-filter">
            <span>查找事项</span>
            <span className="bc-search-box">
              <Search size={15} aria-hidden="true" />
              <input aria-label="搜索治理事项" placeholder="搜索治理标题或问题" value={filters.q} onChange={(e) => apply({ q: e.target.value })} />
            </span>
          </label>
          <label className="gv-filter">
            <span>负责人</span>
            <input aria-label="筛选治理负责人" placeholder="负责人姓名" value={filters.owner} onChange={(e) => apply({ owner: e.target.value })} />
          </label>
          <label className="gv-filter">
            <span>客户</span>
            <input aria-label="筛选治理客户" placeholder="客户完整名称" value={filters.customer} onChange={(e) => apply({ customer: e.target.value })} />
          </label>
          <label className="gv-filter">
            <span>状态</span>
            <select aria-label="筛选治理状态" value={filters.status} onChange={(e) => apply({ status: e.target.value })}>
              <option value="">全部状态</option>
              <option value="open">未完成</option>
              {["in_progress", "blocked", "completed"].map((v) => (
                <option key={v} value={v}>
                  {GOVERNANCE_STATUS[v]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {Object.values(filters).some(Boolean) && (
          <div className="gv-applied">
            <span>已应用筛选</span>
            {filters.status && <span className="gv-chip">{filters.status === "open" ? "未完成" : GOVERNANCE_STATUS[filters.status]}</span>}
            <button type="button" className="dt-link gv-clear" onClick={() => apply(EMPTY_FILTERS)}>
              <X size={13} aria-hidden="true" />
              清空筛选
            </button>
          </div>
        )}
      </section>

      {listError && (
        <p role="alert" className="dt-err">
          {listError}
        </p>
      )}
      {error && (
        <p role="alert" className="dt-err">
          {updatedAt ? "刷新失败，保留上次数据。" : ""}
          {error}
          <button type="button" className="dt-link gv-retry" onClick={() => setReload((v) => v + 1)}>
            重试
          </button>
        </p>
      )}

      <section className="dt-card bc-table-card">
        <div className="et-result-head">
          <div className="et-result-title">
            <h3>治理事项</h3>
            {updatedAt && <span className="bc-count">{total}</span>}
            <span className="dt-small dt-muted">客户、环境与通用成果分别跟踪进度</span>
          </div>
        </div>
        {!items.length ? (
          <div className="gv-empty">
            <span className="gv-empty-ic">
              <Inbox size={18} aria-hidden="true" />
            </span>
            <b>{!updatedAt && loading ? "加载治理事项…" : "暂无匹配的治理事项"}</b>
            {!loading && <span>可调整筛选条件，或新建治理登记需要持续推进的问题。</span>}
          </div>
        ) : (
          <>
            <div className="bc-table-wrap gv-table-wrap">
              <table className="bc-table gv-table">
                <thead>
                  <tr>
                    <th>治理事项</th>
                    <th>状态</th>
                    <th>负责人 / 截止</th>
                    <th>执行进度</th>
                    <th>登记工时</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((g) => (
                    <tr key={g.id}>
                      <td className="gv-col-title">{titleCell(g)}</td>
                      <td>
                        <StatusPill status={g.status} />
                      </td>
                      <td className="gv-col-owner">
                        <p>{g.owner || "待安排"}</p>
                        <p className="gv-due">{due(g)}</p>
                      </td>
                      <td className="gv-col-progress">
                        <ExecutionProgress g={g} />
                      </td>
                      <td className="gv-col-hours">
                        {hours2(g.hours)} <span className="gv-faint">h</span>
                      </td>
                      <td className="gv-col-act">{actions(g)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="gv-cards">
              {items.map((g) => (
                <article key={g.id} className="gv-card">
                  <div className="gv-card-top">
                    {titleCell(g)}
                    <StatusPill status={g.status} />
                  </div>
                  <div className="gv-card-meta">
                    <span>{g.owner || "待安排"}</span>
                    {due(g)}
                    <span>登记工时 {hours2(g.hours)}h</span>
                  </div>
                  <ExecutionProgress g={g} />
                  {actions(g)}
                </article>
              ))}
            </div>
          </>
        )}
      </section>
      <div className="bc-pager">
        <span className="gv-pager-size">
          共 {total} 项，每页
          <select
            aria-label="治理列表每页条数"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
          >
            {[10, 20, 50].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          项 · 每 15 秒自动刷新{updatedAt && ` · 最近更新 ${bjClock(updatedAt)}`}
        </span>
        <div className="bc-pager-btns">
          <button type="button" className="tk-btn" disabled={page <= 1 || loading} onClick={() => setPage((v) => v - 1)}>
            上一页
          </button>
          <span className="gv-page-no">{page}</span>
          <button type="button" className="tk-btn" disabled={page * pageSize >= total || loading} onClick={() => setPage((v) => v + 1)}>
            下一页
          </button>
          <span className="gv-faint">共 {lastPage} 页</span>
        </div>
      </div>

      {route.id > 0 && (
        <DetailModal
          key={route.id}
          me={me}
          types={types}
          detail={detail}
          detailError={detailError}
          mineRequested={route.mine}
          onSaved={saved}
          onClose={() => onRoute({ id: 0, mine: false })}
          onEdit={(g) => {
            setEditing(g);
            setFormOpen(true);
          }}
          onLink={(g, customer) => setLinking({ record: g, customer })}
        />
      )}
      {formOpen && (
        <GovernanceForm
          record={editing}
          source={editing ? null : source}
          me={me}
          types={types}
          onClose={closeForm}
          onSaved={(g) => {
            setFormOpen(false);
            setEditing(null);
            saved(g);
          }}
        />
      )}
      {linking && (
        <TaskLinkModal
          record={linking.record}
          customer={linking.customer}
          me={me}
          onClose={() => setLinking(null)}
          onSaved={(g, partial) => saved(g, partial ? null : "已完成工单关联")}
        />
      )}
    </>
  );
}

/* ---------- 治理详情 ---------- */

function DetailModal({
  me,
  types,
  detail,
  detailError,
  mineRequested,
  onSaved,
  onClose,
  onEdit,
  onLink,
}: {
  me: PortalUser;
  types: WorkTaskType[];
  detail: Governance | null;
  detailError: string;
  mineRequested: boolean;
  onSaved: (g: Governance, toast?: string | null) => void;
  onClose: () => void;
  onEdit: (g: Governance) => void;
  onLink: (g: Governance, customer: string) => void;
}) {
  const [mine, setMine] = useState(mineRequested);
  const [targetView, setTargetView] = useState<"pending" | "completed" | "all">("pending");
  const [targetQuery, setTargetQuery] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ id: number; messages: string[] }>({ id: 0, messages: [] });
  const [confirming, setConfirming] = useState<TargetDetail | null>(null);
  const [directResult, setDirectResult] = useState<TargetDetail | null>(null);
  const [assignment, setAssignment] = useState<string[] | null>(null);
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setMine(mineRequested), [mineRequested]);
  useEffect(() => setSelection([]), [targetView, mine]);
  // 刷新后已经不能安排的勾选去掉
  useEffect(() => {
    setSelection((keys) => {
      const ok = keys.filter((k) => detail?.target_details.some((t) => t.key === k && t.status === "pending" && !t.excluded));
      return ok.length === keys.length ? keys : ok;
    });
  }, [detail]);

  const after = (g: Governance, toast: string | null) => {
    setNotice({ id: g.id, messages: g.delivery_warnings || [] });
    setSelection([]);
    onSaved(g, toast);
  };
  const canArrange = (owner: string) => Boolean(detail?.can_edit || (me.name && splitNames(owner).includes(me.name)));
  const unlink = async (key: string, taskId: number) => {
    if (!detail || busy) return;
    setBusy(true);
    setError("");
    try {
      after(await unlinkTask(detail.id, detail.revision, key, taskId), "已移除任务关联");
    } catch (e) {
      setError((e as Error).message || "移除关联失败");
    } finally {
      setBusy(false);
    }
  };
  const finish = async (close: boolean) => {
    if (!detail || busy) return;
    setBusy(true);
    setError("");
    try {
      const text = result || detail.result;
      const g = close ? await closeGovernance(detail.id, detail.revision, text) : await saveEvaluation(detail.id, detail.revision, text);
      setResult("");
      after(g, "治理事项已完成");
    } catch (e) {
      setError((e as Error).message || "完成失败");
    } finally {
      setBusy(false);
    }
  };

  const targets = useMemo(() => detail?.target_details ?? [], [detail]);
  const pending = targets.filter((t) => t.status !== "completed" && !t.excluded);
  const completed = targets.filter((t) => t.status === "completed");
  const visible = (targetView === "pending" ? pending : targetView === "completed" ? completed : targets).filter(
    (t) => !mine || (t.kind === "customer" && t.status === "pending" && splitNames(t.owner).includes(me.name)),
  );
  const keyword = targetQuery.trim().toLowerCase();
  const filtered = keyword ? visible.filter((t) => [t.customer_name, t.environment, t.name, t.owner].join(" ").toLowerCase().includes(keyword)) : visible;
  const targetPaged = usePaged(filtered);
  const executions = useMemo(() => detail?.executions ?? [], [detail]);
  const summaryRows = useMemo(() => executionSummary(executions), [executions]);
  const summaryPaged = usePaged(summaryRows);
  const execPaged = usePaged(executions);
  const logs = detail?.logs ?? [];
  const logPaged = usePaged(logs);
  const warnings = notice.id === detail?.id ? notice.messages : detail?.delivery_warnings || [];

  return (
    <>
      <Modal
        title={detail?.title || "治理详情"}
        description={detail ? `${detail.owner} · ${progressText(detail)} · ${hours2(detail.hours)}h` : ""}
        size="4xl"
        onClose={onClose}
        footer={
          detail?.can_edit ? (
            <button type="button" className="tk-btn primary" onClick={() => onEdit(detail)}>
              编辑事项与范围
            </button>
          ) : undefined
        }
      >
        <div className="gv-detail">
          {(detailError || error) && (
            <p role="alert" className="dt-err">
              {error || detailError}
            </p>
          )}
          {!detail ? (
            <p className="gv-loading">{detailError ? "" : "加载治理详情…"}</p>
          ) : (
            <>
              <div className="gv-brief">
                {(
                  [
                    ["问题说明", detail.problem],
                    ["治理措施", detail.measure],
                  ] as const
                ).map(([label, value]) => (
                  <section key={label}>
                    <h4>{label}</h4>
                    <p>{value}</p>
                  </section>
                ))}
                <span>截止：{detail.due_at ? fmtDateTimeWeek(detail.due_at) : "未设置"}</span>
                <span>状态：{GOVERNANCE_STATUS[detail.status] || detail.status}</span>
              </div>

              {detail.sources?.length > 0 && (
                <section className="gv-sources">
                  <h4>关联来源</h4>
                  {detail.sources.map((s, i) =>
                    improvementSourceURL(s) ? (
                      <EdLink key={i} className="gv-link" path={improvementSourceURL(s)}>
                        {improvementSourceLabel(s)}
                      </EdLink>
                    ) : (
                      <p key={i}>
                        {s.issue} · {s.confirmation}
                      </p>
                    ),
                  )}
                </section>
              )}

              <section className="gv-plan">
                <div className="gv-plan-head">
                  <h4>客户环境确认与执行计划</h4>
                  <button type="button" className="dt-link gv-small-link" onClick={() => onLink(detail, "")}>
                    关联已完成工单
                  </button>
                  <button type="button" className="tk-btn" disabled={!selection.length || selection.length > 50} onClick={() => setAssignment(selection)}>
                    批量安排 {selection.length || ""} 项任务
                  </button>
                </div>
                <div className="gv-plan-tip">
                  <p>负责人确认适用环境后，可按环境创建计划任务；已处理的事项也可关联已完成工单或直接登记结果。完成后自动移出待跟进，结果与工时保留在“已完成”中，无需重复建单。</p>
                  <label className="gv-check">
                    <input
                      type="checkbox"
                      checked={mine}
                      onChange={(e) => {
                        setMine(e.target.checked);
                        if (e.target.checked) setTargetView("pending");
                      }}
                    />
                    只看我负责的待确认客户
                  </label>
                </div>
                {warnings.map((w, i) => (
                  <p key={i} role="alert" className="gv-warn">
                    {w}
                  </p>
                ))}
                <div className="gv-plan-bar">
                  <div className="gv-tabs" role="group" aria-label="执行范围状态">
                    {(
                      [
                        ["pending", "待跟进", pending.length],
                        ["completed", "已完成", completed.length],
                        ["all", "全部", targets.length],
                      ] as const
                    ).map(([value, label, count]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={targetView === value}
                        className={targetView === value ? "on" : ""}
                        onClick={() => {
                          setTargetView(value);
                          targetPaged.setPage(1);
                          if (value !== "pending") setMine(false);
                        }}
                      >
                        {label} · {count}
                      </button>
                    ))}
                  </div>
                  {targets.length > 0 && (
                    <input
                      className="gv-plan-search"
                      aria-label="筛选执行计划"
                      placeholder="筛选客户、环境、集群或负责人"
                      value={targetQuery}
                      onChange={(e) => {
                        setTargetQuery(e.target.value);
                        targetPaged.setPage(1);
                      }}
                    />
                  )}
                </div>
                {targets.length === 0 ? (
                  <p className="gv-box">客户范围和执行工单均可选；可直接记录治理结果，或补充客户范围。</p>
                ) : visible.length === 0 ? (
                  <p className="gv-box dashed">
                    {mine ? "暂无需要你确认的客户。取消上方筛选可查看其他待跟进事项。" : targetView === "completed" ? "暂无已完成执行项。" : "暂无待跟进执行项；完成结果可在“已完成”中查看。"}
                  </p>
                ) : filtered.length === 0 ? (
                  <p className="gv-box dashed">没有匹配的执行计划项。</p>
                ) : (
                  <>
                    {targetPaged.rows.map((t) => (
                      <TargetCard
                        key={t.key}
                        t={t}
                        g={detail}
                        busy={busy}
                        arrange={canArrange(t.owner)}
                        selected={selection.includes(t.key)}
                        onSelect={(on) => setSelection((keys) => (on ? [...keys, t.key] : keys.filter((k) => k !== t.key)))}
                        onUnlink={(taskId) => void unlink(t.key, taskId)}
                        onConfirm={() => setConfirming(t)}
                        onAssign={() => setAssignment([t.key])}
                        onLink={() => onLink(detail, t.customer_name)}
                        onResult={() => setDirectResult(t)}
                      />
                    ))}
                    <div className="gv-pager-box">
                      <Pager
                        label="执行计划"
                        text={keyword ? `匹配 ${filtered.length} / 共 ${visible.length} 项` : `共 ${filtered.length} 项`}
                        unit="项"
                        page={targetPaged.page}
                        pages={targetPaged.pages}
                        size={targetPaged.size}
                        onPage={targetPaged.setPage}
                        onSize={targetPaged.setSize}
                      />
                    </div>
                  </>
                )}
              </section>

              {detail.kind === "efficiency" && (
                <section className="gv-section">
                  <h4>
                    耗时原因分析{detail.task_type && ` · ${detail.task_type}`}
                  </h4>
                  <p className="gv-pre">{detail.cause || "待记录原因分析"}</p>
                  <h5>效果验证方式</h5>
                  <p className="gv-pre">{detail.validation || "待记录验证方式"}</p>
                  {(detail.source_tasks || []).map((t) => (
                    <p key={t.id} className="gv-muted">
                      原始样本：#{t.id} {t.title} · {t.task_type} · {hours2(t.actual_hours)}h · {t.assignee}
                    </p>
                  ))}
                </section>
              )}

              {executions.length > 0 && (
                <section className="gv-stat-block">
                  <h4>客户环境治理统计</h4>
                  <div className="gv-mini-table">
                    <table>
                      <thead>
                        <tr>
                          {["客户", "环境类型", "治理人员", "完成记录", "治理工时"].map((v) => (
                            <th key={v}>{v}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {summaryPaged.rows.map((row, i) => (
                          <tr key={i}>
                            <td>{row.customer || "通用成果"}</td>
                            <td>{row.environment || "—"}</td>
                            <td>{row.owners.join("、")}</td>
                            <td>
                              {row.completed}/{row.total}
                            </td>
                            <td className="gv-strong">{Number(row.hours.toFixed(2))}h</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pager
                    label="治理统计"
                    text={`共 ${summaryRows.length} 条汇总`}
                    unit="条"
                    page={summaryPaged.page}
                    pages={summaryPaged.pages}
                    size={summaryPaged.size}
                    onPage={summaryPaged.setPage}
                    onSize={summaryPaged.setSize}
                  />
                </section>
              )}
              {executions.length > 0 && (
                <details className="gv-exec">
                  <summary>展开工单与直接登记明细（{executions.length}）</summary>
                  <div className="gv-mini-table">
                    <table>
                      <thead>
                        <tr>
                          {["客户", "环境类型", "治理人员", "状态", "耗时", "工单 / 结果"].map((v) => (
                            <th key={v}>{v}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {execPaged.rows.map((e, i) => (
                          <tr key={`${e.task_id}:${i}`}>
                            <td>{e.customer_name || "通用成果"}</td>
                            <td>{e.environment || "—"}</td>
                            <td>{e.owner}</td>
                            <td>
                              <StatusPill status={e.status} label={e.status === "completed" ? "已完成" : undefined} />
                            </td>
                            <td className="gv-strong">{hours2(e.hours)}h</td>
                            <td>
                              {e.task_id ? (
                                <a className="gv-link" href={`#ed-tasks/task/${e.task_id}`}>
                                  #{e.task_id} {e.title}
                                </a>
                              ) : (
                                <span>直接登记</span>
                              )}
                              {e.result && <p className="gv-clamp">{e.result}</p>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pager
                    label="执行明细"
                    text={`共 ${executions.length} 条明细`}
                    unit="条"
                    page={execPaged.page}
                    pages={execPaged.pages}
                    size={execPaged.size}
                    onPage={execPaged.setPage}
                    onSize={execPaged.setSize}
                  />
                </details>
              )}

              <section className="gv-section gv-result">
                <h4>治理实际效果</h4>
                {detail.result && <p className="gv-pre">{detail.result}</p>}
                {detail.can_edit && detail.status !== "completed" && (
                  <>
                    <textarea
                      aria-label="治理实际效果"
                      rows={3}
                      placeholder={detail.kind === "efficiency" ? "比较改进前后同类任务的单次耗时、重复步骤和质量，记录验证结果" : "记录治理措施及客户环境处理结果"}
                      value={result}
                      onChange={(e) => setResult(e.target.value)}
                    />
                    <div className="gv-btns">
                      <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void finish(false)}>
                        保存治理结果
                      </button>
                      <button type="button" className="tk-btn" disabled={busy || (!result.trim() && !detail.result)} onClick={() => void finish(true)}>
                        确认关闭治理
                      </button>
                    </div>
                  </>
                )}
              </section>

              <details className="gv-logs">
                <summary>变更记录（{logs.length}）</summary>
                <ul>
                  {logPaged.rows.map((l, i) => (
                    <li key={i}>
                      {fmtDateTimeWeek(l.at)} · {l.operator} · {l.action}
                    </li>
                  ))}
                </ul>
                {logs.length > 0 && (
                  <Pager
                    label="变更记录"
                    text={`共 ${logs.length} 条记录`}
                    unit="条"
                    page={logPaged.page}
                    pages={logPaged.pages}
                    size={logPaged.size}
                    onPage={logPaged.setPage}
                    onSize={logPaged.setSize}
                  />
                )}
              </details>
            </>
          )}
        </div>
      </Modal>
      {detail && confirming && <EnvironmentConfirmModal record={detail} target={confirming} types={types} onClose={() => setConfirming(null)} onSaved={(g) => after(g, "治理事项已保存")} />}
      {detail && directResult && <ResultModal record={detail} target={directResult} onClose={() => setDirectResult(null)} onSaved={(g) => after(g, "治理事项已保存")} />}
      {detail && assignment && <AssignmentModal record={detail} targetKeys={assignment} types={types} onClose={() => setAssignment(null)} onSaved={(g) => after(g, "治理事项已保存")} />}
    </>
  );
}

function TargetCard({
  t,
  g,
  busy,
  arrange,
  selected,
  onSelect,
  onUnlink,
  onConfirm,
  onAssign,
  onLink,
  onResult,
}: {
  t: TargetDetail;
  g: Governance;
  busy: boolean;
  arrange: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onUnlink: (taskId: number) => void;
  onConfirm: () => void;
  onAssign: () => void;
  onLink: () => void;
  onResult: () => void;
}) {
  const label = t.status === "completed" ? "已完成" : t.kind === "customer" && t.status === "pending" ? "待确认环境" : GOVERNANCE_STATUS[t.status] || t.status;
  const direct = (g.executions || []).filter((e) => e.target_key === t.key && !e.task_id);
  return (
    <article className="gv-target">
      <div className="gv-target-top">
        <div className="gv-target-name">
          {t.kind !== "customer" && t.status === "pending" && arrange && (
            <input type="checkbox" aria-label={`批量选择${t.name}`} checked={selected} onChange={(e) => onSelect(e.target.checked)} />
          )}
          <div>
            <h5>
              {t.kind === "common" ? "通用成果" : t.kind === "customer" ? t.customer_name : `${t.customer_name} · ${t.environment}`} · {t.name}
            </h5>
            <p className="gv-muted">
              {t.owner || "未安排负责人"} · {t.due_at ? fmtDateTimeWeek(t.due_at) : "沿用治理截止"} · {hours2(t.hours)}h
            </p>
          </div>
        </div>
        <StatusPill status={t.status} label={label} />
      </div>
      {t.warning && <p className="gv-amber">{t.warning}</p>}
      {t.excluded ? (
        <p className="gv-muted">不适用原因：{t.exclusion_reason}</p>
      ) : (
        <>
          {t.task_ids
            .filter((id) => !t.tasks.some((x) => x.id === id))
            .map((id) => (
              <div key={id} className="gv-gone">
                任务 #{id} 已不可用
                {arrange && (
                  <button type="button" className="dt-link" disabled={busy} onClick={() => onUnlink(id)}>
                    移除关联
                  </button>
                )}
              </div>
            ))}
          {t.tasks.map((task) => (
            <div key={task.id} className="gv-task">
              <a className="gv-link" href={`#ed-tasks/task/${task.id}`}>
                #{task.id} {task.title}
              </a>
              <p className="gv-muted">
                {task.assignee || "未指派"} · {task.status === "completed" ? "已完成" : task.status === "blocked" ? "阻塞" : "进行中"} · {hours2(task.actual_hours)}h
              </p>
              <p className="gv-pre">{task.block_reason || task.outcome_note || "处理结果待记录"}</p>
              {arrange && (
                <button type="button" className="dt-link gv-unlink" disabled={busy} onClick={() => onUnlink(task.id)}>
                  移除关联
                </button>
              )}
            </div>
          ))}
          {direct.map((e, i) => (
            <div key={i} className="gv-task">
              <p className="gv-muted">
                直接登记 · {e.environment || "通用成果"} · {e.owner} · {hours2(e.hours)}h
              </p>
              <p className="gv-pre">{e.result}</p>
            </div>
          ))}
          {t.status === "completed" ? (
            <p className="gv-ok">完成结果已回写，无需再创建计划任务。</p>
          ) : (
            t.task_ids.length > 0 && <p className="gv-muted">请打开上方计划任务登记完成；结果、工时及环境进度将自动回写。</p>
          )}
          {t.status !== "completed" && arrange && (
            <div className="gv-target-acts">
              {t.kind === "customer" && t.status === "pending" && t.task_ids.length === 0 && (
                <button type="button" className="tk-btn primary gv-sm" onClick={onConfirm}>
                  确认环境并创建计划
                </button>
              )}
              {t.kind !== "customer" && t.status === "pending" && t.task_ids.length === 0 && (
                <button type="button" className="dt-link" onClick={onAssign}>
                  新建执行任务
                </button>
              )}
              <button type="button" className="dt-link" onClick={onLink}>
                关联已完成工单
              </button>
              {t.task_ids.length === 0 && (
                <button type="button" className="dt-link" onClick={onResult}>
                  直接登记结果
                </button>
              )}
            </div>
          )}
        </>
      )}
    </article>
  );
}

/* ---------- 阻塞历史 ---------- */

const blockTime = (v?: string | null) =>
  !v || !Number.isFinite(Date.parse(v))
    ? "未记录"
    : new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(v));
function EventStatus({ e }: { e: BlockEvent }) {
  return <span className={`gv-pill ${e.status === "resolved" ? "ok" : e.status === "open" ? "warn" : ""}`}>{BLOCK_STATUS[e.status] || e.status}</span>;
}
function EventReason({ e }: { e: BlockEvent }) {
  return (
    <div className="gv-reason">
      <p>{e.reason || "未填写阻塞原因"}</p>
      <p className="gv-muted">
        登记：{e.operator || "未记录"}
        {e.resolved_by ? ` · 解除：${e.resolved_by}` : ""}
      </p>
      {e.warning && <p className="gv-amber">{e.warning}</p>}
    </div>
  );
}
const TaskLink = ({ e }: { e: BlockEvent }) =>
  e.task_deleted ? (
    <span className="gv-faint">任务已删除</span>
  ) : (
    <a className="gv-link gv-nowrap" href={`#ed-tasks/task/${e.task_id}`}>
      查看任务 →
    </a>
  );

function BlockHistoryPanel() {
  const initial = useMemo<BlockFilters>(() => ({ ...blockHistoryDates(), q: "", customer: "", assignee: "" }), []);
  const [draft, setDraft] = useState(initial);
  const [filters, setFilters] = useState(initial);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [validation, setValidation] = useState("");
  const [state, setState] = useState<{ key: string; data?: BlockHistoryPage; error?: string } | null>(null);
  const key = JSON.stringify([filters, status, page, reload]);
  useEffect(() => {
    let stop = false;
    listBlockHistory(filters, status, page)
      .then((d) => {
        if (!d || !Array.isArray(d.items) || !d.summary || !Number.isInteger(d.total) || d.total < 0) throw new Error("阻塞历史响应格式无效");
        if (stop) return;
        const last = Math.max(1, Math.ceil(d.total / BLOCK_PAGE_SIZE));
        if (page > last) return setPage(last);
        setState({ key, data: d });
      })
      .catch((e: Error) => !stop && setState({ key, error: e.message || "阻塞历史加载失败" }));
    return () => {
      stop = true;
    };
  }, [key, filters, status, page]);
  usePolling(() => setReload((v) => v + 1), 30000);
  const cur = state?.key === key ? state : null;
  const data = cur?.data;
  const summary = data?.summary;
  const loading = !cur;
  const pages = data ? Math.max(1, Math.ceil(data.total / BLOCK_PAGE_SIZE)) : 1;
  const pick = (v: string) => {
    setStatus(v);
    setPage(1);
  };
  const apply = (next: BlockFilters) => {
    if (next.start && next.end && next.start > next.end) return setValidation("开始日期不得晚于结束日期");
    setValidation("");
    setFilters(next);
    setPage(1);
  };
  return (
    <>
      <div className="bc-head">
        <div>
          <h2 className="bc-h2">阻塞历史</h2>
          <p className="gv-head-sub">按事件追溯 ED 工单的阻塞过程，保留已解除及已完成任务的记录。</p>
        </div>
        <div className="bc-head-btns">
          <button type="button" className="tk-btn dt-tall" disabled={loading} onClick={() => setReload((v) => v + 1)}>
            <RefreshCw size={15} className={loading ? "dt-spin" : ""} aria-hidden="true" />
            刷新
          </button>
        </div>
      </div>
      <form
        className="dt-card gv-filters"
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
        }}
      >
        <div className="gv-bh-top">
          <span className="gv-strong">按阻塞开始日期查询 · 北京时间</span>
          <div className="gv-bh-quick">
            {(
              [
                ["recent", "近30天"],
                ["all", "全部时间"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                onClick={() => {
                  const next = { ...draft, ...(v === "recent" ? blockHistoryDates() : { start: "", end: "" }) };
                  setDraft(next);
                  apply(next);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="gv-bh-row">
          <label className="gv-filter">
            <span>开始日期</span>
            <input type="date" aria-label="阻塞开始日期" max={draft.end || undefined} value={draft.start} onChange={(e) => setDraft((v) => ({ ...v, start: e.target.value }))} />
          </label>
          <label className="gv-filter">
            <span>结束日期</span>
            <input type="date" aria-label="阻塞结束日期" min={draft.start || undefined} value={draft.end} onChange={(e) => setDraft((v) => ({ ...v, end: e.target.value }))} />
          </label>
          <label className="gv-filter">
            <span>查找事件</span>
            <input aria-label="查找阻塞事件" placeholder="任务标题、编号或阻塞原因" value={draft.q} onChange={(e) => setDraft((v) => ({ ...v, q: e.target.value }))} />
          </label>
          <label className="gv-filter">
            <span>客户</span>
            <input aria-label="阻塞历史客户" placeholder="客户名称" value={draft.customer} onChange={(e) => setDraft((v) => ({ ...v, customer: e.target.value }))} />
          </label>
          <label className="gv-filter">
            <span>当前负责人</span>
            <input aria-label="阻塞历史负责人" placeholder="负责人姓名" value={draft.assignee} onChange={(e) => setDraft((v) => ({ ...v, assignee: e.target.value }))} />
          </label>
          <button type="submit" className="tk-btn primary gv-bh-go">
            <Search size={15} aria-hidden="true" />
            查询
          </button>
        </div>
        <p className="gv-muted">
          已应用：{filters.start || "最早记录"} 至 {filters.end || "当前"}
          {filters.q && ` · 关键字：${filters.q}`}
          {filters.customer && ` · 客户：${filters.customer}`}
          {filters.assignee && ` · 当前负责人：${filters.assignee}`}
        </p>
        {validation && (
          <p role="alert" className="et-red">
            {validation}
          </p>
        )}
      </form>
      <div className="bc-stats et-stats" aria-label="阻塞概览">
        <Metric name="阻塞事件" value={summary?.events ?? "—"} note={`涉及 ${summary?.tasks ?? "—"} 项任务 · 同一任务可多次发生`} icon={History} tone="gray" on={status === ""} onClick={() => pick("")} />
        <Metric name="已解除" value={summary?.resolved ?? "—"} note="包含解除阻塞及完成任务结束的事件" icon={CheckCheck} tone="green" on={status === "resolved"} onClick={() => pick("resolved")} />
        <Metric name="未解除" value={summary?.open ?? "—"} note="筛选期间发生、截至当前仍在阻塞" icon={AlertTriangle} tone="amber" on={status === "open"} onClick={() => pick("open")} />
        <Metric name="累计持续时长" value={summary ? `${summary.duration_hours.toFixed(1)}h` : "—"} note="按日历时间累计 · 未解除计算至当前" icon={Clock3} tone="blue" />
      </div>
      <p className="gv-muted">汇总对应上述日期、客户及搜索条件；下方状态筛选仅切换事件明细。持续时长包含等待和非工作时间，与填报工时分别统计。</p>
      {summary && summary.unknown > 0 && (
        <p role="status" className="gv-warn">
          有 {summary.unknown} 次事件的起止记录不完整，持续时长未计入汇总，可切换“待核对”查看。
        </p>
      )}
      <section className="dt-card bc-table-card" aria-label="阻塞历史事件">
        <div className="gv-bh-tabs">
          <div className="gv-tabs" role="group" aria-label="阻塞事件状态">
            {(
              [
                ["", "全部事件"],
                ["open", "未解除"],
                ["resolved", "已解除"],
                ["unknown", "待核对"],
              ] as const
            ).map(([v, label]) => (
              <button key={v} type="button" aria-pressed={status === v} className={status === v ? "on" : ""} onClick={() => pick(v)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {loading ? (
          <p role="status" className="gv-loading">
            正在加载阻塞历史…
          </p>
        ) : cur?.error ? (
          <p role="alert" className="dt-err gv-gap">
            {cur.error}
            <button type="button" className="dt-link gv-retry" onClick={() => setReload((v) => v + 1)}>
              重试
            </button>
          </p>
        ) : !data?.items.length ? (
          <p className="gv-loading">当前筛选范围内暂无阻塞事件，可调整日期或切换全部时间。</p>
        ) : (
          <>
            <div className="bc-table-wrap gv-bh-table-wrap">
              <table className="bc-table gv-bh-table">
                <thead>
                  <tr>
                    <th style={{ width: "26%" }}>任务 / 客户环境</th>
                    <th style={{ width: "26%" }}>阻塞原因</th>
                    <th style={{ width: "10%" }}>事件状态</th>
                    <th style={{ width: "19%" }}>开始 / 结束</th>
                    <th style={{ width: "10%" }}>持续时长</th>
                    <th style={{ width: "9%" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <p className="gv-strong gv-wrap">{e.title}</p>
                        <p className="gv-muted">
                          #{e.task_id} · {e.customer_name || "未关联客户"} · {e.environment || "未记录环境"}
                        </p>
                        <p className="gv-muted">
                          当前负责人：{e.assignee || "未分配"} · {STATUS_LABELS[e.task_status] || e.task_status}
                        </p>
                      </td>
                      <td>
                        <EventReason e={e} />
                      </td>
                      <td>
                        <EventStatus e={e} />
                        {e.resolution === "complete" && <p className="gv-muted gv-mt">随任务完成</p>}
                      </td>
                      <td className="gv-times">
                        <p>起：{blockTime(e.started_at)}</p>
                        <p className="gv-muted">止：{e.status === "open" ? "持续中" : blockTime(e.ended_at)}</p>
                      </td>
                      <td className="gv-num">{blockDuration(e.duration_hours)}</td>
                      <td>
                        <TaskLink e={e} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="gv-bh-cards">
              {data.items.map((e) => (
                <article key={e.id} className="gv-card">
                  <div className="gv-card-top">
                    <h5 className="gv-strong gv-wrap">{e.title}</h5>
                    <EventStatus e={e} />
                  </div>
                  <p className="gv-muted">
                    #{e.task_id} · {e.customer_name || "未关联客户"} · {e.environment || "未记录环境"}
                    <br />
                    当前负责人：{e.assignee || "未分配"} · {STATUS_LABELS[e.task_status] || e.task_status}
                  </p>
                  <EventReason e={e} />
                  <div className="gv-bh-when">
                    <div>
                      <p className="gv-muted">开始时间</p>
                      <p>{blockTime(e.started_at)}</p>
                    </div>
                    <div>
                      <p className="gv-muted">结束时间</p>
                      <p>{e.status === "open" ? "持续中" : blockTime(e.ended_at)}</p>
                    </div>
                  </div>
                  <div className="gv-card-meta gv-between">
                    <span>
                      持续 {blockDuration(e.duration_hours)}
                      {e.resolution === "complete" ? " · 随任务完成" : ""}
                    </span>
                    <TaskLink e={e} />
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
        <footer className="gv-bh-foot">
          <span>
            {data ? `共 ${data.total} 次事件 · 第 ${page} / ${pages} 页` : "等待查询结果"}
            {data && ` · 更新于 ${blockTime(data.as_of)}`}
          </span>
          <div className="bc-pager-btns">
            <button type="button" className="tk-btn" disabled={loading || page <= 1} onClick={() => setPage((v) => v - 1)}>
              上一页
            </button>
            <button type="button" className="tk-btn" disabled={loading || !data || page >= pages} onClick={() => setPage((v) => v + 1)}>
              下一页
            </button>
          </div>
        </footer>
      </section>
    </>
  );
}
