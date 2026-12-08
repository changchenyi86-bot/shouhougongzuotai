// 故障与投诉：故障登记、客户投诉、跟进与方案三个子页，版面、按钮、筛选、列表、弹窗都照旧系统，颜色和字体走工作台
import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, ArrowUpRight, BookOpen, CircleCheck, ClipboardList, Clock3, ExternalLink, Inbox, MessagesSquare, Plus, RefreshCw, RotateCcw, Search } from "lucide-react";
import Modal from "../../duty/Modal";
import type { PortalUser } from "../../api";
import { fetchTags } from "../../customers/api";
import { fmtDate, fmtDateTimeWeek } from "../api";
import { RecordFormModal, SummaryEditor } from "./IncidentForms";
import {
  EMPTY_FILTERS,
  EMPTY_METRICS,
  PAGE_SIZE,
  RECORD_ENVS,
  RECORD_LABELS,
  RECORD_STATUS,
  RETRO_VIEWS,
  SECTIONS,
  SECTION_KIND,
  canEditIncident,
  fetchMetrics,
  fetchRecord,
  incidentProduct,
  incidentStatus,
  listRecords,
  listRetros,
  statusName,
  summaryState,
  type Filters,
  type Incident,
  type Metrics,
  type RecordKind,
  type RecordStatus,
  type Retrospective,
  type Section,
} from "./api";
import "./incidents.css";

const SECTION_ICON = { incidents: Activity, complaints: MessagesSquare, retro: RotateCcw };
/** 页面在前台时每 15 秒刷新一次，和旧系统一样 */
const POLL = 15000;
function usePolling(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const tick = () => document.visibilityState !== "hidden" && ref.current();
    const timer = setInterval(tick, POLL);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);
}

export default function IncidentsPanel({
  me,
  notify,
  section,
  openId,
  onGo,
  onShare,
}: {
  me: PortalUser;
  notify: (t: string) => void;
  section: Section;
  /** 地址里带的记录号：故障、投诉是记录号，跟进与方案是跟进记录号 */
  openId: number;
  onGo: (section: Section, id?: number) => void;
  onShare: (tab: "defects" | "information", kind: string, id: number) => void;
}) {
  return (
    <section className="ic-page" aria-label="ED 故障与投诉">
      <div className="ic-subnav dt-card" role="navigation" aria-label="故障与投诉子模块">
        {SECTIONS.map(([key, label]) => {
          const Icon = SECTION_ICON[key];
          return (
            <button key={key} type="button" className={section === key ? "on" : ""} aria-pressed={section === key} onClick={() => onGo(key)}>
              <Icon size={15} aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </div>
      {section === "retro" ? (
        <FollowUpPanel openId={openId} onGo={onGo} onShare={onShare} />
      ) : (
        <RecordsPanel key={section} kind={SECTION_KIND[section]} me={me} notify={notify} openId={openId} onGo={onGo} onShare={onShare} />
      )}
    </section>
  );
}

/* ---------- 故障登记 / 客户投诉 ---------- */

function StatusPill({ item, kind }: { item: Incident; kind: RecordKind }) {
  const s = incidentStatus(item);
  return <span className={`ic-pill ${s}`}>{statusName(s, kind)}</span>;
}
const happened = (r: Incident) => (r.incident_time ? fmtDateTimeWeek(r.incident_time) : "未登记时间");
const ownerOf = (r: Incident) => r.owner || r.assignee || "未指派";

function RecordsPanel({
  kind,
  me,
  notify,
  openId,
  onGo,
  onShare,
}: {
  kind: RecordKind;
  me: PortalUser;
  notify: (t: string) => void;
  openId: number;
  onGo: (section: Section, id?: number) => void;
  onShare: (tab: "defects" | "information", kind: string, id: number) => void;
}) {
  const label = RECORD_LABELS[kind];
  const section: Section = kind === "incident" ? "incidents" : "complaints";
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<Incident[]>([]);
  const [total, setTotal] = useState(0);
  const [metrics, setMetrics] = useState<Metrics>(EMPTY_METRICS);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [customers, setCustomers] = useState<string[]>([]);
  const [form, setForm] = useState<{ record: Incident | null } | null>(null);
  const [detail, setDetail] = useState<Incident | null>(null);
  const [detailError, setDetailError] = useState("");

  useEffect(() => {
    fetchTags()
      .then((tags) => setCustomers([...new Set(tags.map((t) => (t.name || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"))))
      .catch(() => {});
  }, []);
  usePolling(() => setReload((v) => v + 1));

  // 列表和四个数一起取；翻到超出范围的页就退回最后一页
  useEffect(() => {
    let stop = false;
    const timer = setTimeout(() => {
      setLoading(true);
      setError("");
      Promise.all([listRecords(kind, filters, page), fetchMetrics(kind, filters)])
        .then(([data, sum]) => {
          if (stop) return;
          const last = Math.max(1, Math.ceil((data?.total || 0) / PAGE_SIZE));
          if (page > last) return setPage(last);
          setItems(data?.items ?? []);
          setTotal(data?.total || 0);
          setMetrics({ ...EMPTY_METRICS, ...sum });
          setLoaded(true);
        })
        .catch((e: Error) => !stop && setError(e.message || "加载失败"))
        .finally(() => !stop && setLoading(false));
    }, 200);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [kind, filters, page, reload]);

  // 打开详情：地址里的记录号决定开哪条；列表刷新时详情跟着刷新，刷新失败保留上次的
  const shown = useRef(0);
  useEffect(() => {
    if (!openId) {
      shown.current = 0;
      setDetail(null);
      return;
    }
    let stop = false;
    setDetailError("");
    fetchRecord(openId)
      .then((r) => {
        if (stop) return;
        // 投诉关联的故障：到故障登记里打开
        if (r.record_kind && r.record_kind !== kind) return onGo(r.record_kind === "incident" ? "incidents" : "complaints", r.id);
        shown.current = r.id;
        setDetail(r);
      })
      .catch((e: Error) => {
        if (stop) return;
        if (shown.current === openId) return setDetailError(`${label}详情刷新失败：${e.message}`);
        notify(e.message || `${label}详情加载失败`);
        onGo(section);
      });
    return () => {
      stop = true;
    };
  }, [openId, reload, kind, label, section, notify, onGo]);

  const apply = (patch: Partial<Filters>) => {
    setPage(1);
    setFilters((f) => ({ ...f, ...patch }));
  };
  const canEdit = (r: Incident) => canEditIncident(me, r);
  const openDetail = (r: Incident) => {
    setDetail(r);
    onGo(section, r.id);
  };
  const closeDetail = () => {
    setDetail(null);
    onGo(section);
  };
  const edit = (r: Incident) => {
    if (r.record_kind && r.record_kind !== kind) return setError("请到故障登记页签跟进该故障");
    setDetail(null);
    onGo(section);
    setForm({ record: r });
  };

  const cards: { name: string; value: number; status: "" | RecordStatus; icon: typeof Activity; tone: string }[] = [
    { name: `${label}总数`, value: metrics.total, status: "", icon: ClipboardList, tone: "gray" },
    { name: "待处理", value: metrics.new_count, status: "new", icon: Clock3, tone: "amber" },
    { name: "处理中", value: metrics.in_progress, status: "in_progress", icon: Activity, tone: "blue" },
    { name: kind === "incident" ? "已恢复" : "已完成", value: metrics.resolved, status: "resolved", icon: CircleCheck, tone: "green" },
  ];
  const progress = (r: Incident) => (
    <div className="ic-progress">
      <div>
        <span className="ic-muted">处置</span>
        <StatusPill item={r} kind={kind} />
      </div>
      {kind === "incident" && (
        <p className="ic-muted">
          {r.review?.action_status === "closed"
            ? "后续已结束"
            : r.review?.total_count
              ? `后续完成 ${r.review.completed_count}/${r.review.total_count}`
              : r.review?.retrospective_id
                ? "待确认后续安排"
                : "可记录文档与后续安排"}
        </p>
      )}
    </div>
  );
  const titleCell = (r: Incident) => (
    <div className="ic-title-cell">
      <div className="ic-meta">
        <span className="ic-id">#{r.id}</span>
        <span>{r.customer_name || "未关联客户"}</span>
        {r.severity && <span className={`ic-sev ${r.severity === "P1" ? "p1" : ""}`}>{r.severity}</span>}
      </div>
      <button type="button" className="ic-title" onClick={() => openDetail(r)}>
        {r.title || r.customer_name}
      </button>
      <p className="ic-sub">
        {kind === "incident"
          ? r.details?.impact || (r.review?.document_url || r.report_url ? "处理过程与影响范围见文档" : "文档可稍后补充")
          : r.details?.customer_demand || "客户诉求未填写"}
      </p>
    </div>
  );
  const actions = (r: Incident) =>
    canEdit(r) ? (
      <button type="button" className="bc-act-main" onClick={() => (kind === "incident" ? openDetail(r) : edit(r))}>
        跟进处理
      </button>
    ) : kind === "incident" ? (
      <button type="button" className="dt-link ic-small-link" onClick={() => openDetail(r)}>
        查看文档与进度
      </button>
    ) : null;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const detailKind = detail?.record_kind || kind;

  return (
    <>
      <div className="bc-head">
        <h2 className="bc-h2">{kind === "incident" ? "故障登记" : "客户投诉"}</h2>
        <div className="bc-head-btns">
          <button type="button" className="tk-btn primary dt-tall" onClick={() => setForm({ record: null })}>
            <Plus size={15} aria-hidden="true" />
            登记{label}
          </button>
          <button type="button" className="tk-btn dt-tall" disabled={loading} onClick={() => setReload((v) => v + 1)}>
            <RefreshCw size={15} className={loading ? "dt-spin" : ""} aria-hidden="true" />
            刷新
          </button>
        </div>
      </div>

      <div className="bc-stats et-stats" aria-label={`${label}状态概览`}>
        {cards.map((c) => {
          const Icon = c.icon;
          const on = filters.status === c.status;
          return (
            <button key={c.name} type="button" aria-pressed={on} className={`dt-card et-stat ${on ? "on" : ""}`} onClick={() => apply({ status: on ? "" : c.status })}>
              <div className="et-stat-top">
                <span>{c.name}</span>
                <span className={`bc-stat-ic ${c.tone}`}>
                  <Icon size={16} aria-hidden="true" />
                </span>
              </div>
              <div className="et-stat-num">{loaded ? c.value : "—"}</div>
              <div className="et-stat-note">
                <span>当前筛选结果 · 点击筛选状态</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </div>
            </button>
          );
        })}
      </div>

      <section className="dt-card ic-filters">
        <div className="ic-filter-top">
          <label className="ic-filter">
            <span>查找记录</span>
            <span className="bc-search-box">
              <Search size={15} aria-hidden="true" />
              <input aria-label="搜索记录" placeholder="搜索标题、客户、负责人或处理内容" value={filters.q} onChange={(e) => apply({ q: e.target.value })} />
            </span>
          </label>
          <label className="ic-filter">
            <span>客户</span>
            <select aria-label="筛选客户" value={filters.customer_name} onChange={(e) => apply({ customer_name: e.target.value })}>
              <option value="">全部客户</option>
              {[...new Set([...customers, filters.customer_name].filter(Boolean))].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="ic-filter">
            <span>处置状态</span>
            <select aria-label="筛选状态" value={filters.status} onChange={(e) => apply({ status: e.target.value })}>
              <option value="">全部状态</option>
              {(Object.keys(RECORD_STATUS) as RecordStatus[]).map((k) => (
                <option key={k} value={k}>
                  {statusName(k, kind)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="ic-filter-bottom">
          <label className="ic-filter date">
            <span>发生日期 · 开始</span>
            <input type="date" aria-label="开始日期" max={filters.end || undefined} value={filters.start} onChange={(e) => apply({ start: e.target.value })} />
          </label>
          <label className="ic-filter date">
            <span>发生日期 · 结束</span>
            <input type="date" aria-label="结束日期" min={filters.start || undefined} value={filters.end} onChange={(e) => apply({ end: e.target.value })} />
          </label>
          {kind === "incident" && (
            <label className="ic-filter env">
              <span>环境</span>
              <select aria-label="筛选环境" value={filters.env_type} onChange={(e) => apply({ env_type: e.target.value })}>
                <option value="">全部环境</option>
                {RECORD_ENVS.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="dt-link ic-clear" onClick={() => apply(EMPTY_FILTERS)}>
            清空筛选
          </button>
        </div>
      </section>

      {error && (
        <p role="alert" className="dt-err">
          {loaded ? "刷新失败，保留上次结果。" : ""}
          {error}
        </p>
      )}

      <section className="dt-card bc-table-card">
        <div className="et-result-head">
          <div className="et-result-title">
            <h3>{label}记录</h3>
            {loaded && <span className="bc-count">{total}</span>}
            <span className="dt-small dt-muted">{kind === "incident" ? "点击故障查看文档、处理情况和后续任务" : "跟踪客户诉求与处理结果"}</span>
          </div>
        </div>
        {!items.length && !loaded && loading ? (
          <p className="ic-loading">加载中…</p>
        ) : !items.length ? (
          <div className="ic-empty">
            <span className="ic-empty-ic">
              <Inbox size={18} aria-hidden="true" />
            </span>
            <b>暂无{label}记录</b>
            <span>可调整筛选条件，或登记新的事件。</span>
          </div>
        ) : (
          <>
            <div className="bc-table-wrap ic-table-wrap">
              <table className="bc-table ic-table">
                <thead>
                  <tr>
                    <th>{kind === "incident" ? "事件 / 业务影响" : "投诉 / 客户诉求"}</th>
                    <th>发生时间 / 环境</th>
                    <th>{kind === "incident" ? "处理与跟进" : "处理状态"}</th>
                    <th>负责人</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={r.id}>
                      <td className="ic-col-title">{titleCell(r)}</td>
                      <td className="ic-col-time">
                        <p>{happened(r)}</p>
                        <p className="ic-muted">{r.env_type || "未设置环境"}</p>
                      </td>
                      <td className="ic-col-progress">{progress(r)}</td>
                      <td className="ic-col-owner">{ownerOf(r)}</td>
                      <td className="ic-col-act">{actions(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="ic-cards">
              {items.map((r) => (
                <article key={r.id} className="ic-card">
                  {titleCell(r)}
                  <div className="ic-card-meta">
                    <span>{ownerOf(r)}</span>
                    <span>{r.env_type || "未设置环境"}</span>
                    <span>{happened(r)}</span>
                  </div>
                  <div className="ic-card-progress">{progress(r)}</div>
                  {actions(r)}
                </article>
              ))}
            </div>
          </>
        )}
      </section>
      <div className="bc-pager">
        <span>
          共 {total} 条 · 第 {page}/{lastPage} 页 · 页面可见时每15秒刷新
        </span>
        <div className="bc-pager-btns">
          <button type="button" className="tk-btn" disabled={page <= 1 || loading} onClick={() => setPage((v) => v - 1)}>
            上一页
          </button>
          <button type="button" className="tk-btn" disabled={page * PAGE_SIZE >= total || loading} onClick={() => setPage((v) => v + 1)}>
            下一页
          </button>
        </div>
      </div>

      {form && (
        <RecordFormModal
          kind={kind}
          record={form.record}
          customers={customers}
          owner={me.name}
          onClose={() => setForm(null)}
          onSaved={(saved) => {
            const editing = Boolean(form.record);
            setForm(null);
            setReload((v) => v + 1);
            notify(editing ? `${label}已更新` : `${label}已登记`);
            if (kind === "incident" && saved?.id) openDetail(saved);
          }}
        />
      )}
      {detail && (
        <Modal
          title={detail.title || `${label}详情`}
          description={`${detail.customer_name || ""} · ${statusName(incidentStatus(detail), detailKind)} · ${ownerOf(detail)}`}
          size="4xl"
          onClose={closeDetail}
          footer={
            canEdit(detail) && detailKind === kind ? (
              <button type="button" className="tk-btn" onClick={() => edit(detail)}>
                编辑{label}信息
              </button>
            ) : undefined
          }
        >
          <div className="ic-detail">
            {detailError && (
              <p role="alert" className="dt-err">
                {detailError}
              </p>
            )}
            {detailKind === "incident" && (
              <button type="button" className="dt-link ic-to-defect" onClick={() => onShare("defects", "incident", detail.id)}>
                登记为平台缺陷 →
              </button>
            )}
            <p className="ic-muted">
              {incidentProduct(detail.product_type)} · {detail.env_type || "未设置环境"} · {detail.incident_time ? fmtDateTimeWeek(detail.incident_time) : "未登记时间"}
            </p>
            {(
              [
                ...(detailKind === "complaint" ? [["客户投诉内容", detail.description || detail.remark]] : []),
                [detailKind === "incident" ? "业务影响" : "客户诉求", detailKind === "incident" ? detail.details?.impact : detail.details?.customer_demand],
                ["处理过程与结果", detail.details?.handling_result],
              ] as [string, string | undefined][]
            )
              .filter(([, v]) => detailKind === "complaint" || Boolean(v))
              .map(([name, v]) => (
                <div key={name} className="ic-block">
                  <h4>{name}</h4>
                  <p>{v || "未填写"}</p>
                </div>
              ))}
            {detail.details?.related_incident_id ? (
              <button type="button" className="dt-link ic-related" onClick={() => onGo("incidents", detail.details!.related_incident_id!)}>
                查看关联故障 #{detail.details.related_incident_id}
              </button>
            ) : null}
            {detail.resolved_at && (
              <p className="ic-resolved">
                {detailKind === "incident" ? "恢复时间" : "完成时间"}：{fmtDateTimeWeek(detail.resolved_at)}
              </p>
            )}
            {detailKind === "incident" && (
              <SummaryEditor key={detail.id} incidentId={detail.id} onSaved={() => setReload((v) => v + 1)} onShareToInfo={(id) => onShare("information", "review", id)} />
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

/* ---------- 跟进与方案 ---------- */

function FollowUpPanel({ openId, onGo, onShare }: { openId: number; onGo: (section: Section, id?: number) => void; onShare: (tab: "defects" | "information", kind: string, id: number) => void }) {
  const [view, setView] = useState("pending");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<Retrospective[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ id: number; incident: number; title: string } | null>(null);

  // 地址里带跟进记录号：直接打开它（从列表点开的已经开着，不重开）
  useEffect(() => {
    setSelected((cur) => (!openId ? null : cur?.id === openId ? cur : { id: openId, incident: 0, title: "" }));
  }, [openId]);
  useEffect(() => {
    let stop = false;
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      listRetros(view, q, page)
        .then((d) => {
          if (stop) return;
          setItems(d?.items ?? []);
          setTotal(d?.total || 0);
        })
        .catch((e: Error) => !stop && setError(e.message || "加载失败"))
        .finally(() => !stop && setLoading(false));
    }, 200);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [view, q, page, reload]);
  useEffect(() => {
    const refresh = () => document.visibilityState !== "hidden" && setReload((v) => v + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  const open = (r: Retrospective) => {
    setSelected({ id: r.id, incident: r.source === "incident" ? r.biz_id : 0, title: r.title });
    if (r.id) onGo("retro", r.id);
  };
  const close = useCallback(() => {
    setSelected(null);
    onGo("retro");
  }, [onGo]);

  return (
    <>
      <div className="bc-head">
        <h2 className="bc-h2">跟进与方案</h2>
        <div className="bc-head-btns">
          <button type="button" className="tk-btn dt-tall" onClick={() => setReload((v) => v + 1)}>
            <RefreshCw size={15} className={loading ? "dt-spin" : ""} aria-hidden="true" />
            刷新
          </button>
        </div>
      </div>
      <div className="ic-intro">
        <BookOpen size={18} aria-hidden="true" />
        <p>
          从故障详情登记一个文档链接，选择是否继续跟进。
          <span>现象、排查、解决方案在 POPO 中维护；已有任务可直接关联，完成结果自动显示。</span>
        </p>
      </div>
      <section className="dt-card ic-retro-card">
        <div className="ic-retro-top">
          <div className="ic-views" role="group" aria-label="跟进记录筛选">
            {RETRO_VIEWS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                className={view === key ? "on" : ""}
                onClick={() => {
                  setView(key);
                  setPage(1);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="bc-search-box ic-retro-search">
            <Search size={15} aria-hidden="true" />
            <input
              aria-label="搜索故障与方案"
              placeholder="搜索故障标题、客户"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
          </span>
        </div>
        {error && (
          <p role="alert" className="dt-err ic-gap">
            {error}
          </p>
        )}
        {loading ? (
          <p className="ic-loading">加载中…</p>
        ) : !items.length ? (
          <div className="ic-empty">
            <b>{view === "pending" ? "当前没有待跟进记录" : "暂无匹配记录"}</b>
            <span>从故障详情保存文档链接与后续安排后，会显示在这里。</span>
          </div>
        ) : (
          <div className="ic-retro-list">
            {items.map((r) => {
              const closed = r.progress?.action_status === "closed";
              const doc = r.workflow.document_url || r.progress?.source_incident?.report_url;
              return (
                <article key={r.id} className="ic-retro">
                  <div className="ic-retro-main">
                    <div className="ic-meta">
                      <span>{r.customer_name || "历史独立复盘"}</span>
                      <span className="ic-faint">{r.progress?.source_incident?.env_type || r.workflow.environment || ""}</span>
                      <span className={`ic-pill ${closed ? "ok" : "warn"}`}>{summaryState(r)}</span>
                    </div>
                    <button type="button" className="ic-title" onClick={() => open(r)}>
                      {r.title}
                    </button>
                    {doc && (
                      <a className="ic-doc-link" href={doc} target="_blank" rel="noopener noreferrer">
                        <BookOpen size={13} aria-hidden="true" />
                        {r.workflow.solution_kind === "investigation" ? "排查方案" : "方案文档"}
                        <ExternalLink size={11} aria-hidden="true" />
                      </a>
                    )}
                  </div>
                  <div className="ic-retro-next">
                    <p className="ic-clamp">{closed ? "已确认处理结果，文档保留供后续参考。" : r.improvement || "补充文档链接，确认是否还有后续工作。"}</p>
                    <p className="ic-muted">
                      {r.follow_up_owner || r.progress?.source_incident?.owner || "待安排"}
                      {r.due_date && !closed ? ` · 跟进日期 ${fmtDate(r.due_date)}` : ""}
                      {r.progress?.total_count ? ` · 任务完成 ${r.progress.completed_count}/${r.progress.total_count}` : ""}
                    </p>
                  </div>
                  <div className="ic-retro-act">
                    <button type="button" className="tk-btn" onClick={() => open(r)}>
                      {closed ? "查看记录" : "继续跟进"}
                    </button>
                    {r.source === "incident" && (
                      <button type="button" className="dt-link ic-faint-link" onClick={() => onGo("incidents", r.biz_id)}>
                        故障详情
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
        <div className="ic-retro-pager">
          <span>
            {loading ? "查询中" : `共 ${total} 条记录`} · 第 {page} 页
          </span>
          <div className="bc-pager-btns">
            <button type="button" className="tk-btn" disabled={loading || page <= 1} onClick={() => setPage((v) => v - 1)}>
              上一页
            </button>
            <button type="button" className="tk-btn" disabled={loading || page * PAGE_SIZE >= total} onClick={() => setPage((v) => v + 1)}>
              下一页
            </button>
          </div>
        </div>
      </section>
      {selected && (
        <Modal title={selected.title || items.find((r) => r.id === selected.id)?.title || "处理总结与方案"} description="文档链接与后续安排放在一起，减少重复填报。" size="3xl" onClose={close}>
          <SummaryEditor
            key={`${selected.incident}-${selected.id}`}
            incidentId={selected.incident}
            reviewId={selected.id}
            onSaved={() => setReload((v) => v + 1)}
            onShareToInfo={(id) => onShare("information", "review", id)}
          />
        </Modal>
      )}
    </>
  );
}
