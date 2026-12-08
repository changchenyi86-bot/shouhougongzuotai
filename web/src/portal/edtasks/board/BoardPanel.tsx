// 平台缺陷、公共信息：版面、按钮、筛选、列表、详情、登记表都照旧系统 ED运维任务页的这两个页签，颜色和字体走工作台
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Bug,
  ClipboardCheck,
  Clock3,
  ExternalLink,
  FileSearch,
  Lightbulb,
  Megaphone,
  Pin,
  Plus,
  RefreshCw,
  Search,
  UserRound,
} from "lucide-react";
import Modal from "../../duty/Modal";
import { fmtDateTime, type PortalUser } from "../../api";
import { oldURL } from "../logic";
import { EdLink } from "../fields";
import { CaseForm, RecordForm, Screenshots } from "./BoardForms";
import {
  CATEGORIES,
  EMPTY_FILTERS,
  KIND_LABEL,
  KIND_STATUSES,
  PAGE_SIZE,
  SOURCE_LABELS,
  STATUSES,
  activePin,
  fetchRecord,
  fetchSource,
  isExpired,
  listRecords,
  markRead,
  notifyTeam,
  safeDocumentURL,
  type BoardFilters,
  type BoardKind,
  type BoardRecord,
  type BoardSource,
} from "./api";

/** 来源记录、关联记录：已搬进工作台的在本页打开，没搬的去旧系统 */
function RecordLink({ url, className, children }: { url: string; className: string; children: ReactNode }) {
  if (url.startsWith("/"))
    return (
      <EdLink path={url} className={className} arrow>
        {children}
      </EdLink>
    );
  return (
    <a className={className} href={safeDocumentURL(url)} target="_blank" rel="noreferrer">
      {children}
      <ArrowUpRight size={12} aria-hidden="true" />
    </a>
  );
}

const STATUS_TONE: Record<string, string> = { fixed: "ok", published: "ok", pending: "warn", evolving: "warn", tracking: "accent" };
function StatusPill({ value }: { value: string }) {
  return <span className={`tb-status ${STATUS_TONE[value] || ""}`}>{STATUSES[value] || value}</span>;
}

function DocLink({ url, label }: { url: string; label: string }) {
  const href = safeDocumentURL(url);
  return href ? (
    <a className="tb-doc-link" href={href} target="_blank" rel="noopener noreferrer">
      <ExternalLink size={14} aria-hidden="true" />
      {label}
    </a>
  ) : null;
}

/* ---------- 平台缺陷的一行 ---------- */

function VersionEvidence({ label, values }: { label: string; values: string[] }) {
  return (
    <div className="tb-ver">
      <dt>{label}</dt>
      <dd>{values.length ? values.map((v) => <span key={v} className="tb-ver-chip">{v}</span>) : <span className="tb-muted">待确认</span>}</dd>
    </div>
  );
}

function DefectRow({ record, onOpen }: { record: BoardRecord; onOpen: () => void }) {
  const customers = [...new Set(record.cases.map((c) => c.customer.trim()).filter(Boolean))];
  const doc = safeDocumentURL(record.document_url);
  return (
    <article className="tb-defect" aria-label={`缺陷 #${record.id} ${record.title}`}>
      <div className="tb-defect-main">
        <div className="tb-row-badges">
          <span className="tb-id">#{record.id}</span>
          <StatusPill value={record.status} />
          {record.unread && <span className="tb-unread">未读</span>}
        </div>
        <button type="button" className="tb-title" onClick={onOpen}>
          {record.title}
        </button>
        <p className="tb-summary">{record.summary || "未填写问题现象，可在详情中补充。"}</p>
        <div className="tb-tags">
          <span className="tb-muted">服务模块</span>
          {record.tags.length ? record.tags.map((t) => <span key={t} className="tb-tag accent">{t}</span>) : <span className="tb-muted">待补充</span>}
        </div>
      </div>
      <dl className="tb-defect-ver" aria-label="版本信息">
        <VersionEvidence label="发现版本" values={record.versions} />
        <VersionEvidence label="已确认影响" values={record.affected_versions} />
        <VersionEvidence label="已验证修复" values={record.fixed_versions} />
      </dl>
      <div className="tb-defect-cases">
        <button type="button" className="tb-case-count" onClick={onOpen}>
          {customers.length} 家客户 · {record.cases.length} 条案例
        </button>
        <p className="tb-ellipsis" title={customers.join("、")}>
          {customers.length ? `${customers.slice(0, 2).join("、")}${customers.length > 2 ? " 等" : ""}` : "暂无客户案例"}
        </p>
        <p className="tb-ellipsis tb-owner">
          <span className="tb-muted">负责人</span>
          {record.owner || "未分配"}
        </p>
        <p className="tb-muted">更新于 {fmtDateTime(record.updated_at)}</p>
      </div>
      <div className="tb-defect-act">
        <button type="button" className="tk-btn" onClick={onOpen}>
          查看详情
        </button>
        {doc && (
          <a className="tb-doc-link small" href={doc} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={13} aria-hidden="true" />
            问题文档
          </a>
        )}
      </div>
    </article>
  );
}

/* ---------- 公共信息的一张卡片 ---------- */

const CATEGORY_LOOK: Record<string, { icon: typeof BookOpen; tone: string }> = {
  investigation: { icon: FileSearch, tone: "accent" },
  solution: { icon: Lightbulb, tone: "ok" },
  procedure: { icon: ClipboardCheck, tone: "teal" },
  notice: { icon: Megaphone, tone: "warn" },
};

function InfoCard({ record, onOpen, onRead }: { record: BoardRecord; onOpen: () => void; onRead: () => void }) {
  const look = CATEGORY_LOOK[record.category];
  const Icon = look?.icon || BookOpen;
  const doc = safeDocumentURL(record.document_url);
  const pinned = activePin(record);
  const expired = isExpired(record);
  const statusTone = record.status === "archived" ? "tb-muted" : record.status === "evolving" ? "tb-warn" : "tb-ok";
  return (
    <article className={`tb-info ${pinned ? "pinned" : ""}`} aria-label={`公共信息 #${record.id} ${record.title}`}>
      <div className="tb-info-body">
        <div className="tb-info-main">
          <div className={`tb-info-icon ${look?.tone || ""}`} aria-hidden="true">
            <Icon size={22} strokeWidth={1.7} />
          </div>
          <div className="tb-info-text">
            <div className="tb-row-badges">
              <span className={`tb-cat ${look?.tone || ""}`}>{CATEGORIES[record.category] || "公共信息"}</span>
              <span className={statusTone}>{STATUSES[record.status] || record.status}</span>
              {pinned && (
                <span className="tb-warn tb-inline-ic">
                  <Pin size={12} aria-hidden="true" />
                  置顶
                </span>
              )}
              {record.unread && (
                <span className="tb-unread dot">
                  <i aria-hidden="true" />
                  未读
                </span>
              )}
              {expired && <span className="tb-muted">已过期</span>}
            </div>
            <h3>
              <button type="button" className="tb-info-title" onClick={onOpen}>
                {record.title}
              </button>
            </h3>
            <p className={`tb-summary ${record.summary ? "" : "faint"}`}>
              {record.summary || (doc ? "详细步骤与处理方案请查看关联文档。" : "打开详情查看完整团队须知。")}
            </p>
            {(record.versions.length > 0 || record.tags.length > 0) && (
              <div className="tb-tags">
                {record.versions.length > 0 && <span className="tb-muted">适用版本</span>}
                {record.versions.slice(0, 2).map((v) => (
                  <span key={v} className="tb-ver-chip">
                    {v}
                  </span>
                ))}
                {record.versions.length > 2 && (
                  <span className="tb-tag" title={record.versions.slice(2).join("、")}>
                    另 {record.versions.length - 2} 个版本
                  </span>
                )}
                {record.tags.slice(0, 4).map((t) => (
                  <span key={t} className="tb-tag">
                    {t}
                  </span>
                ))}
                {record.tags.length > 4 && (
                  <span className="tb-muted" title={record.tags.slice(4).join("、")}>
                    另 {record.tags.length - 4} 个标签
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="tb-info-side">
          {doc ? (
            <>
              <p className="tb-side-hint">
                <BookOpen size={13} aria-hidden="true" />
                详细内容在原文档中维护
              </p>
              <a className="tk-btn primary tb-read" href={doc} target="_blank" rel="noopener noreferrer" onClick={onRead}>
                <ExternalLink size={15} aria-hidden="true" />
                阅读文档
              </a>
              <button type="button" className="tb-more" onClick={onOpen}>
                查看详情
                <ArrowUpRight size={14} aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <p className="tb-side-hint">
                团队须知与完整说明
                <br />
                可直接在详情中查看
              </p>
              <button type="button" className="tk-btn tb-read soft" onClick={onOpen}>
                查看详情
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
      <footer className="tb-info-foot">
        <span>
          <UserRound size={13} aria-hidden="true" />
          <span className="tb-muted">维护人</span>
          <span className="tb-strong">{record.owner || record.created_by || "未记录"}</span>
        </span>
        <span>
          <Clock3 size={13} aria-hidden="true" />
          更新于 <time dateTime={record.updated_at}>{fmtDateTime(record.updated_at)}</time>
        </span>
        {record.expires_at && !expired && <span className="tb-muted">有效期至 {fmtDateTime(record.expires_at).slice(0, 10)}</span>}
        <span className="tb-id tb-push">#{record.id}</span>
      </footer>
    </article>
  );
}

/* ---------- 详情 ---------- */

function Detail({
  kind,
  detail,
  canCreate,
  onOpenRecord,
  onShare,
  onAddCase,
}: {
  kind: BoardKind;
  detail: BoardRecord;
  canCreate: boolean;
  onOpenRecord: (kind: BoardKind, id: number) => void;
  onShare: () => void;
  onAddCase: () => void;
}) {
  const sourceLink = (s: BoardSource) => (
    <RecordLink className="tb-source" url={s.url}>
      {SOURCE_LABELS[s.kind] || s.kind} #{s.id} · {s.title}
      {s.customer ? ` · ${s.customer}` : ""}
    </RecordLink>
  );
  return (
    <div className="tb-detail">
      <div className="tb-row-badges">
        <StatusPill value={detail.status} />
        {isExpired(detail) && <span className="tb-muted">已过期</span>}
        {kind === "info" && <span className="tb-detail-cat">{CATEGORIES[detail.category]}</span>}
        {activePin(detail) && <span className="tb-warn">置顶</span>}
      </div>
      {(kind === "defect" || detail.summary) && (
        <div>
          {kind === "defect" && <h4 className="tb-h4">具体问题现象</h4>}
          <p className="tb-pre">{detail.summary || "历史记录未填写问题现象，可编辑补充。"}</p>
        </div>
      )}
      <Screenshots images={detail.screenshots || []} />
      {safeDocumentURL(detail.document_url) && (
        <div className="tb-doc-card">
          <DocLink url={detail.document_url} label="打开 POPO / 方案文档" />
          <p>{detail.document_url}</p>
        </div>
      )}
      <dl className="tb-kv">
        <div>
          <dt>{kind === "defect" ? "发现版本" : "适用版本"}</dt>
          <dd className="mono">{detail.versions.join("、") || "未限定，请结合文档确认"}</dd>
        </div>
        {kind === "defect" && (
          <>
            <div>
              <dt>已确认受影响版本</dt>
              <dd className="mono">{detail.affected_versions.join("、") || "待确认"}</dd>
            </div>
            <div>
              <dt>已验证修复版本</dt>
              <dd className="mono">{detail.fixed_versions.join("、") || "待确认"}</dd>
            </div>
          </>
        )}
        <div>
          <dt>{kind === "defect" ? "涉及服务模块" : "组件 / 标签"}</dt>
          <dd>{detail.tags.join(" · ") || "—"}</dd>
        </div>
        {detail.expires_at && (
          <div>
            <dt>有效期至</dt>
            <dd>{fmtDateTime(detail.expires_at)}</dd>
          </div>
        )}
      </dl>
      {kind === "defect" && (
        <>
          <p className="dt-foot-hint">版本修复不代表客户已升级；客户处理情况通过关联任务与治理跟进。</p>
          {detail.status === "closed" && (
            <p className="tb-close-reason">
              关闭原因：
              {detail.close_reason === "duplicate" ? (
                <button type="button" className="dt-link" onClick={() => onOpenRecord("defect", detail.duplicate_id)}>
                  重复问题，查看 #{detail.duplicate_id}
                </button>
              ) : (
                "确认非平台缺陷"
              )}
            </p>
          )}
          <div className="tb-links">
            <DocLink url={detail.workaround_url} label="临时规避方案" />
            <DocLink url={detail.tracker_url} label="研发问题单" />
            {canCreate && (
              <>
                <button type="button" className="dt-link tb-link-lg" onClick={onShare}>
                  分享到公共信息
                </button>
                <a
                  className="tb-doc-link"
                  href={oldURL(`/ops/work-tasks?tab=governance&governance_source_issue=${encodeURIComponent(`平台缺陷 #${detail.id}：${detail.title} ${detail.document_url}`)}`)}
                  target="_blank"
                  rel="noreferrer"
                >
                  发起治理
                  <ArrowUpRight size={12} aria-hidden="true" />
                </a>
              </>
            )}
          </div>
          <section className="tb-cases">
            <div className="tb-cases-head">
              <h4>
                客户案例 <span className="tb-muted">{detail.cases.length}</span>
              </h4>
              {canCreate && (
                <button type="button" className="dt-link tb-link-lg" onClick={onAddCase}>
                  ＋ 追加案例
                </button>
              )}
            </div>
            {detail.cases.length ? (
              detail.cases.map((c) => (
                <div key={c.key} className="tb-case">
                  <div>
                    <p className="tb-strong">
                      {c.customer} · {c.environment}
                    </p>
                    <p className="tb-muted tb-case-meta">
                      {c.occurred_on} · <span className="mono">{c.version}</span> · {c.created_by}
                    </p>
                  </div>
                  <div className="tb-links">
                    <DocLink url={c.document_url} label="案例文档" />
                    {c.source && (
                      <RecordLink className="tb-doc-link" url={c.source.url}>
                        来源记录
                      </RecordLink>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <p className="tb-cases-empty">再次遇到同一问题时，在这里追加客户与发生版本。</p>
            )}
          </section>
        </>
      )}
      {detail.sources.length > 0 && (
        <section>
          <h4 className="tb-h4">关联记录</h4>
          <div className="tb-sources">
            {detail.sources.map((s) => (
              <div key={`${s.kind}:${s.id}`}>{sourceLink(s)}</div>
            ))}
          </div>
        </section>
      )}
      <details className="tb-logs">
        <summary>维护记录</summary>
        <div>
          {detail.logs
            .slice()
            .reverse()
            .map((log, i) => (
              <p key={i}>
                {fmtDateTime(log.at)} · {log.actor} · {log.action}
              </p>
            ))}
        </div>
      </details>
    </div>
  );
}

/* ---------- 板块 ---------- */

export default function BoardPanel({
  kind,
  me,
  notify,
  openId,
  share,
  onOpenRecord,
  onShareToInfo,
  onShareDone,
}: {
  kind: BoardKind;
  me: PortalUser;
  notify: (text: string) => void;
  /** 地址栏里要打开的记录（0 = 不打开） */
  openId: number;
  /** 从平台缺陷「分享到公共信息」带过来的来源 */
  share: { kind: string; id: number } | null;
  onOpenRecord: (kind: BoardKind, id: number) => void;
  onShareToInfo: (id: number) => void;
  onShareDone: () => void;
}) {
  const heading = KIND_LABEL[kind];
  const [filters, setFilters] = useState<BoardFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<BoardRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [canCreate, setCanCreate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<BoardRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [creating, setCreating] = useState(false);
  const [initialSource, setInitialSource] = useState<BoardSource | null>(null);
  const [sourceState, setSourceState] = useState<"" | "loading" | "error">("");
  const [sourceError, setSourceError] = useState("");
  const [editing, setEditing] = useState(false);
  const [caseOpen, setCaseOpen] = useState(false);
  const [notifying, setNotifying] = useState(false);
  const seq = useRef(0);

  const applyFilter = (patch: Partial<BoardFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const filtered = Boolean(filters.q || filters.version || filters.status || filters.category || filters.unread);
  const refresh = useCallback(() => setReload((n) => n + 1), []);

  // 列表：输入停一下再查，翻到不存在的页回到最后一页
  useEffect(() => {
    const n = ++seq.current;
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      listRecords(kind, filters, page)
        .then((d) => {
          if (n !== seq.current) return;
          const last = Math.max(1, Math.ceil((d?.total || 0) / PAGE_SIZE));
          if (page > last) return setPage(last);
          setItems(d?.items ?? []);
          setTotal(d?.total || 0);
          setCanCreate(Boolean(d?.can_create));
        })
        .catch((e: Error) => n === seq.current && setError(e.message))
        .finally(() => n === seq.current && setLoading(false));
    }, 220);
    return () => clearTimeout(timer);
  }, [kind, filters, page, reload]);

  // 打开详情：读完记一次已读（失败不挡看）
  useEffect(() => {
    if (!openId) {
      setDetail(null);
      setDetailError("");
      return;
    }
    let stop = false;
    setDetailLoading(true);
    setDetailError("");
    setDetail(null);
    fetchRecord(openId)
      .then(async (v) => {
        if (stop) return;
        if (v.kind !== kind) return onOpenRecord(v.kind, v.id);
        setDetail(v);
        try {
          await markRead(v.id, v.revision);
          if (!stop) setItems((list) => list.map((x) => (x.id === v.id ? { ...x, unread: false } : x)));
        } catch {
          /* 已读回执失败不影响查看 */
        }
      })
      .catch((e: Error) => !stop && setDetailError(e.message))
      .finally(() => !stop && setDetailLoading(false));
    return () => {
      stop = true;
    };
  }, [openId, kind, onOpenRecord]);

  // 从平台缺陷分享过来：先读来源，再打开登记表
  useEffect(() => {
    if (!share) return;
    let stop = false;
    setSourceState("loading");
    setSourceError("");
    fetchSource(share.kind, share.id)
      .then((v) => {
        if (stop) return;
        setInitialSource(v);
        setSourceState("");
        setCreating(true);
      })
      .catch((e: Error) => {
        if (stop) return;
        setSourceState("error");
        setSourceError(e.message);
      })
      .finally(() => !stop && onShareDone());
    return () => {
      stop = true;
    };
  }, [share, onShareDone]);

  const closeDetail = () => {
    setEditing(false);
    setCaseOpen(false);
    setDetailError("");
    onOpenRecord(kind, 0);
  };
  const saved = (v: BoardRecord, message: string) => {
    setEditing(false);
    setCreating(false);
    setInitialSource(null);
    setDetail(v);
    if (message) notify(message);
    markRead(v.id, v.revision)
      .catch(() => {})
      .finally(refresh);
    onOpenRecord(kind, v.id);
  };
  const doNotify = async () => {
    if (!detail || notifying) return;
    setNotifying(true);
    setDetailError("");
    try {
      const d = await notifyTeam(detail.id, detail.revision);
      notify(`已通知 ${d?.notification_count ?? 0} 位运维成员`);
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : "通知失败");
    } finally {
      setNotifying(false);
    }
  };
  const readFromList = async (item: BoardRecord) => {
    if (!item.unread) return;
    try {
      await markRead(item.id, item.revision);
      setItems((list) => list.map((x) => (x.id === item.id && x.revision === item.revision ? { ...x, unread: false } : x)));
      if (filters.unread) refresh();
    } catch {
      /* 回执失败不挡打开文档，也不当成已读 */
    }
  };
  const openCreate = () => {
    setInitialSource(null);
    setCreating(true);
  };
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const notifyDisabled = !detail || notifying || detail.status === "archived" || isExpired(detail);

  return (
    <div className="dt-view tb-view">
      <div className="bc-head">
        <h2 className="bc-h2">{heading}</h2>
        <div className="bc-head-btns">
          {canCreate && (
            <button type="button" className="tk-btn primary dt-tall" onClick={openCreate}>
              <Plus size={15} aria-hidden="true" />
              {kind === "defect" ? "登记缺陷" : "发布信息"}
            </button>
          )}
          <button type="button" className="tk-btn dt-tall tb-icon-btn" aria-label="刷新板块" title="刷新" disabled={loading} onClick={refresh}>
            <RefreshCw size={15} className={loading ? "dt-spin" : ""} aria-hidden="true" />
          </button>
        </div>
      </div>

      <section className="dt-card tb-filters">
        {kind === "info" && (
          <div className="tb-cats" role="group" aria-label="公共信息分类">
            {[["", "全部信息"], ...Object.entries(CATEGORIES)].map(([k, v]) => (
              <button key={k} type="button" aria-pressed={filters.category === k} className={filters.category === k ? "on" : ""} onClick={() => applyFilter({ category: k })}>
                {v}
              </button>
            ))}
          </div>
        )}
        <div className="tb-filter-row">
          <label className="tb-filter grow">
            <span>搜索</span>
            <span className="bc-search-box tb-search">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索板块记录"
                value={filters.q}
                placeholder={kind === "defect" ? "问题标题、现象、客户、服务模块" : "标题、组件、标签"}
                onChange={(e) => applyFilter({ q: e.target.value })}
              />
            </span>
          </label>
          <label className="tb-filter ver">
            <span>{kind === "defect" ? "发现 / 受影响版本" : "适用版本"}</span>
            <input aria-label="筛选版本" value={filters.version} placeholder="完整版本号" onChange={(e) => applyFilter({ version: e.target.value })} />
          </label>
          <label className="tb-filter status">
            <span>状态</span>
            <select aria-label="筛选状态" value={filters.status} onChange={(e) => applyFilter({ status: e.target.value })}>
              <option value="">全部状态</option>
              {KIND_STATUSES[kind].map((k) => (
                <option key={k} value={k}>
                  {STATUSES[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="dt-check tb-unread-only">
            <input type="checkbox" checked={filters.unread} onChange={(e) => applyFilter({ unread: e.target.checked })} />
            仅看未读
          </label>
          <button type="button" className="tk-btn dt-quiet tb-reset" onClick={() => applyFilter(EMPTY_FILTERS)}>
            重置
          </button>
        </div>
      </section>

      {sourceState === "loading" && <p className="dt-alert tb-gap">正在带入已有记录…</p>}
      {sourceState === "error" && (
        <p role="alert" className="dt-err">
          {sourceError}
        </p>
      )}

      {error ? (
        <div role="alert" className="dt-err tb-list-err">
          {error}
          <button type="button" className="dt-link red" onClick={refresh}>
            重试
          </button>
        </div>
      ) : (
        <section className="dt-card tb-list" aria-busy={loading}>
          <div className="tb-list-head">
            {kind === "info" ? (
              <div className="tb-list-title">
                <BookOpen size={18} aria-hidden="true" />
                <h3>团队知识与公告</h3>
                <span className="tb-count">{loading ? "正在更新…" : `${total} 条信息`}</span>
              </div>
            ) : (
              <span>{loading ? "正在查询…" : `共 ${total} 条记录`}</span>
            )}
            <span>{kind === "defect" ? "版本按已登记证据展示" : "有效置顶优先 · 最近更新优先"}</span>
          </div>
          {!items.length ? (
            <div className="tb-empty">
              {kind === "defect" ? <Bug size={28} aria-hidden="true" /> : <BookOpen size={28} aria-hidden="true" />}
              <strong>
                {loading ? "正在加载记录…" : filtered ? "没有符合条件的记录" : kind === "info" ? "还没有公共信息，分享第一份团队经验" : "还没有记录"}
              </strong>
              <p className="dt-small">
                {kind === "defect"
                  ? "填写问题标题、具体现象和发现版本，标记涉及模块；文档链接可稍后补充。"
                  : filtered
                    ? "试试其他关键词或分类，也可以清除筛选查看全部信息。"
                    : "放上已有文档链接即可，也可以发布一条简短的团队须知。"}
              </p>
              {kind === "info" &&
                !loading &&
                (filtered ? (
                  <button type="button" className="tk-btn" onClick={() => applyFilter(EMPTY_FILTERS)}>
                    清除筛选
                  </button>
                ) : (
                  canCreate && (
                    <button type="button" className="tk-btn primary" onClick={openCreate}>
                      <Plus size={15} aria-hidden="true" />
                      发布第一条信息
                    </button>
                  )
                ))}
            </div>
          ) : (
            <div className={`${kind === "info" ? "tb-info-list" : "tb-defect-list"} ${loading ? "dim" : ""}`}>
              {kind === "defect" && (
                <div className="tb-defect tb-defect-head" aria-hidden="true">
                  <span>问题 / 现象</span>
                  <span>版本信息</span>
                  <span>客户案例 / 维护</span>
                  <span>操作</span>
                </div>
              )}
              {items.map((item) =>
                kind === "defect" ? (
                  <DefectRow key={item.id} record={item} onOpen={() => onOpenRecord(kind, item.id)} />
                ) : (
                  <InfoCard key={item.id} record={item} onOpen={() => onOpenRecord(kind, item.id)} onRead={() => void readFromList(item)} />
                ),
              )}
            </div>
          )}
          <div className="tb-pager">
            <span>
              第 {page} / {lastPage} 页
            </span>
            <div className="bc-pager-btns">
              <button type="button" className="tk-btn" disabled={page <= 1 || loading} onClick={() => setPage((n) => n - 1)}>
                上一页
              </button>
              <button type="button" className="tk-btn" disabled={page >= lastPage || loading} onClick={() => setPage((n) => n + 1)}>
                下一页
              </button>
            </div>
          </div>
        </section>
      )}

      {creating &&
        (canCreate ? (
          <RecordForm
            key={`${kind}:${initialSource?.kind ?? ""}:${initialSource?.id ?? 0}`}
            kind={kind}
            me={me}
            initialSource={initialSource}
            onClose={() => {
              setCreating(false);
              setInitialSource(null);
            }}
            onSaved={saved}
          />
        ) : (
          !loading && (
            <Modal title={`登记${heading}`} onClose={() => setCreating(false)}>
              <p className="dt-amber">当前账号可查看记录；登记需要运维组或任务管理员权限。</p>
            </Modal>
          )
        ))}

      {Boolean(openId) && !editing && !caseOpen && (
        <Modal
          title={detail?.title || "记录详情"}
          description={detail ? `${heading} #${detail.id} · ${detail.owner}` : ""}
          size="4xl"
          onClose={closeDetail}
          footer={
            <>
              {detail?.can_edit && (
                <>
                  <button type="button" className="tk-btn" disabled={notifyDisabled} onClick={() => void doNotify()}>
                    {notifying ? "发送中…" : "通知运维组"}
                  </button>
                  <button type="button" className="tk-btn primary" onClick={() => setEditing(true)}>
                    编辑记录
                  </button>
                </>
              )}
              <button type="button" className="tk-btn" onClick={closeDetail}>
                关闭
              </button>
            </>
          }
        >
          {detailLoading ? (
            <div className="tk-loading">
              <span className="spinner" />
              正在加载…
            </div>
          ) : (
            detail && (
              <Detail
                kind={kind}
                detail={detail}
                canCreate={canCreate}
                onOpenRecord={onOpenRecord}
                onShare={() => onShareToInfo(detail.id)}
                onAddCase={() => setCaseOpen(true)}
              />
            )
          )}
          {detailError && (
            <p role="alert" className="dt-err tb-gap">
              {detailError}
            </p>
          )}
        </Modal>
      )}
      {editing && detail && <RecordForm kind={kind} me={me} record={detail} onClose={() => setEditing(false)} onSaved={saved} />}
      {caseOpen && detail && (
        <CaseForm
          record={detail}
          onClose={() => setCaseOpen(false)}
          onSaved={(v) => {
            setCaseOpen(false);
            saved(v, "客户案例已追加，版本快照已保留");
          }}
        />
      )}
    </div>
  );
}
