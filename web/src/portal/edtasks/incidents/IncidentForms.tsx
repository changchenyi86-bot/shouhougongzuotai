// 故障、投诉的登记表和「处理总结与方案」：字段、校验、按钮和提示照旧系统，颜色和字体走工作台
import { useEffect, useState, type ReactNode } from "react";
import { BookOpen, Check, ExternalLink, Search } from "lucide-react";
import Modal from "../../duty/Modal";
import PeopleInput from "../../PeopleInput";
import { fmtDate, type WorkTask } from "../api";
import { governanceURL, oldURL } from "../logic";
import {
  FOLLOW_UP_MODES,
  RECORD_ENVS,
  RECORD_LABELS,
  RECORD_PRODUCT,
  RECORD_STATUS,
  SEVERITIES,
  buildRecord,
  emptyForm,
  fetchSummary,
  linkTask,
  listCustomerIncidents,
  recordError,
  saveRecord,
  saveSummary,
  searchCustomerTasks,
  statusName,
  summaryForm,
  summaryState,
  taskStatusName,
  toForm,
  validDocURL,
  type Incident,
  type RecordForm,
  type RecordKind,
  type RecordStatus,
  type Retrospective,
  type SummaryForm,
} from "./api";

const Field = ({ label, children, className = "" }: { label: ReactNode; children: ReactNode; className?: string }) => (
  <label className={`dt-field ${className}`}>
    <span>{label}</span>
    {children}
  </label>
);

/* ---------- 登记 / 编辑故障、投诉 ---------- */

export function RecordFormModal({
  kind,
  record,
  customers,
  owner,
  onClose,
  onSaved,
}: {
  kind: RecordKind;
  record: Incident | null;
  customers: string[];
  owner: string;
  onClose: () => void;
  onSaved: (saved: Incident | null) => void;
}) {
  const [form, setForm] = useState<RecordForm>(() => (record ? toForm(record) : emptyForm(owner)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [related, setRelated] = useState<Incident[]>([]);
  const [relatedError, setRelatedError] = useState("");
  const set = (patch: Partial<RecordForm>) => setForm((f) => ({ ...f, ...patch }));
  const label = RECORD_LABELS[kind];

  // 投诉只能关联同客户的 ED 故障：换客户就重新取
  const customer = form.customer_name.trim();
  useEffect(() => {
    if (kind !== "complaint" || !customer) {
      setRelated([]);
      setRelatedError("");
      return;
    }
    let stop = false;
    setRelatedError("");
    const timer = setTimeout(() => {
      listCustomerIncidents(customer)
        .then((items) => !stop && setRelated(items))
        .catch(() => {
          if (stop) return;
          setRelated([]);
          setRelatedError("关联故障加载失败，可稍后再关联。");
        });
    }, 250);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [kind, customer]);

  const save = async () => {
    if (busy) return;
    const message = recordError(form, kind);
    if (message) return setError(message);
    setBusy(true);
    setError("");
    try {
      const saved = await saveRecord(record?.id || 0, buildRecord(form, kind));
      onSaved(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const text = (key: "description" | "customer_demand" | "handling_result" | "impact" | "remark", name: string, required = false) => (
    <Field label={`${name}${required ? " *" : ""}`}>
      <textarea aria-label={name} rows={3} value={form[key]} onChange={(e) => set({ [key]: e.target.value })} />
    </Field>
  );
  const envOptions = [...new Set([...RECORD_ENVS, form.env_type].filter(Boolean))];
  return (
    <Modal
      title={`${record ? "编辑" : "登记"}${label}`}
      description={kind === "incident" ? "登记故障与恢复情况，详细过程保留在 POPO 文档中。" : "记录客户原始反馈、诉求和处理结果。"}
      size="3xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? "保存中…" : "保存记录"}
          </button>
        </>
      }
    >
      <fieldset className="ic-form" disabled={busy}>
        <Field label={`${kind === "incident" ? "故障标题" : "投诉标题"} *`}>
          <input aria-label={kind === "incident" ? "故障标题" : "投诉标题"} value={form.title} autoFocus onChange={(e) => set({ title: e.target.value })} />
        </Field>
        <div className="ic-grid3">
          <Field label="关联客户 *">
            <input
              list="ic-customers"
              aria-label="关联客户"
              value={form.customer_name}
              placeholder="搜索或选择客户"
              onChange={(e) => {
                const next = e.target.value;
                setForm((f) => (next.trim() === f.customer_name.trim() ? { ...f, customer_name: next } : { ...f, customer_name: next, related_incident_id: "" }));
              }}
            />
          </Field>
          <Field label="产品">
            <input aria-label="产品" value={RECORD_PRODUCT} readOnly disabled />
          </Field>
          <Field label={`环境${kind === "incident" ? " *" : ""}`}>
            <select aria-label="环境" value={form.env_type} onChange={(e) => set({ env_type: e.target.value })}>
              <option value="">请选择</option>
              {envOptions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <datalist id="ic-customers">
          {customers.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <div className="ic-grid3">
          <Field label={`${kind === "incident" ? "故障发生时间" : "投诉时间"} *`}>
            <input
              type="datetime-local"
              step={1}
              aria-label={kind === "incident" ? "故障发生时间" : "投诉时间"}
              value={form.incident_time}
              onChange={(e) => set({ incident_time: e.target.value })}
            />
          </Field>
          <Field label="负责人 *">
            <PeopleInput ariaLabel="负责人" value={form.owner} placeholder="选择或输入负责人" onChange={(v) => set({ owner: v })} />
          </Field>
          <Field label="严重级别 *">
            <select aria-label="严重级别" value={form.severity} onChange={(e) => set({ severity: e.target.value })}>
              <option value="">请选择</option>
              {[...new Set([...SEVERITIES, form.severity].filter(Boolean))].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {kind === "complaint" && text("description", "客户投诉内容", true)}
        {kind === "incident" ? (
          record?.review?.document_url ? (
            <p className="dt-foot-hint">方案文档链接已在“处理总结与方案”中登记，可在故障详情修改。</p>
          ) : (
            <Field label="故障文档链接（可后补）">
              <input type="url" aria-label="故障文档链接（可后补）" value={form.report_url} onChange={(e) => set({ report_url: e.target.value })} />
            </Field>
          )
        ) : (
          <>
            {text("customer_demand", "客户诉求", true)}
            <Field label="关联故障（可选）">
              <select aria-label="关联故障" value={form.related_incident_id} onChange={(e) => set({ related_incident_id: e.target.value })}>
                <option value="">不关联</option>
                {related.map((r) => (
                  <option key={r.id} value={r.id}>
                    #{r.id} {r.title}
                  </option>
                ))}
                {form.related_incident_id && !related.some((r) => String(r.id) === form.related_incident_id) && (
                  <option value={form.related_incident_id}>故障 #{form.related_incident_id}</option>
                )}
              </select>
            </Field>
          </>
        )}
        <div className="ic-grid2">
          <Field label="处理状态 *">
            <select aria-label="处理状态" value={form.status} onChange={(e) => set({ status: e.target.value as RecordStatus })}>
              {(Object.keys(RECORD_STATUS) as RecordStatus[]).map((k) => (
                <option key={k} value={k}>
                  {statusName(k, kind)}
                </option>
              ))}
            </select>
          </Field>
          {form.status === "resolved" && (
            <Field label={kind === "incident" ? "恢复时间" : "处理完成时间"}>
              <input
                type="datetime-local"
                step={1}
                aria-label={kind === "incident" ? "恢复时间" : "处理完成时间"}
                value={form.resolved_at}
                onChange={(e) => set({ resolved_at: e.target.value })}
              />
            </Field>
          )}
        </div>
        {kind === "complaint" ? (
          text("handling_result", "处理过程与结果", form.status === "resolved")
        ) : (
          <details className="ic-more">
            <summary>补充简要说明（选填，文档已有内容无需重复）</summary>
            <div className="ic-more-body">
              {text("handling_result", "处理简述")}
              {text("impact", "业务影响与范围")}
            </div>
          </details>
        )}
        {kind === "complaint" && record?.remark && text("remark", "历史备注")}
        {relatedError && <p className="dt-amber dt-small">{relatedError}</p>}
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
      </fieldset>
    </Modal>
  );
}

/* ---------- 处理总结与方案（故障详情里，和「跟进与方案」点开的都是它） ---------- */

export function SummaryEditor({ incidentId = 0, reviewId = 0, onSaved, onShareToInfo }: { incidentId?: number; reviewId?: number; onSaved?: () => void; onShareToInfo: (reviewId: number) => void }) {
  const [record, setRecord] = useState<Retrospective | null>(null);
  const [form, setForm] = useState<SummaryForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [link, setLink] = useState(false);
  const [query, setQuery] = useState("");
  const [taskId, setTaskId] = useState("");
  const [candidates, setCandidates] = useState<WorkTask[]>([]);
  const [taskError, setTaskError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let stop = false;
    setLoading(true);
    setError("");
    setNotice("");
    fetchSummary(incidentId, reviewId)
      .then((d) => {
        if (stop) return;
        setRecord(d);
        setForm(summaryForm(d));
        setEditing(d.can_edit && !d.workflow.document_url);
      })
      .catch((e: Error) => !stop && setError(e.message || "总结加载失败"))
      .finally(() => !stop && setLoading(false));
    return () => {
      stop = true;
    };
  }, [incidentId, reviewId, retry]);

  // 切回页面时刷新（编辑中不刷，免得把填了一半的冲掉）
  useEffect(() => {
    const refresh = () => {
      if (!editing && !busy && document.visibilityState !== "hidden") setRetry((v) => v + 1);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [editing, busy]);

  const customer = record?.customer_name || "";
  const environment = record?.progress?.source_incident?.env_type || record?.workflow.environment || "";
  useEffect(() => {
    if (!link || !customer) return;
    let stop = false;
    setCandidates([]);
    setTaskError("");
    setTaskId("");
    const timer = setTimeout(() => {
      searchCustomerTasks(customer, query)
        .then((items) => !stop && setCandidates(items.filter((t) => !environment || t.environment === environment)))
        .catch((e: Error) => !stop && setTaskError(e.message || "任务加载失败"));
    }, 250);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [link, query, customer, environment]);

  const save = async (arrange: boolean, finish = false) => {
    if (!record || !form || busy) return;
    setError("");
    setNotice("");
    if (!validDocURL(form.document_url)) return setError("请填写有效的 POPO 文档链接（http/https）");
    if (!finish && form.follow_up_mode !== "none" && !form.owner.trim()) return setError("请选择跟进负责人");
    if (link && !taskId) return setError("请选择要关联的任务");
    setBusy(true);
    let latest = record;
    let persisted = false;
    try {
      // 跟进日期没改就原样带回；改了按北京时间当天结束
      const due = form.due_date === summaryForm(record).due_date ? record.due_date || null : form.due_date ? `${form.due_date}T23:59:59+08:00` : null;
      const data = await saveSummary({
        ...form,
        follow_up_mode: finish ? "none" : form.follow_up_mode,
        id: record.id,
        incident_id: incidentId || (record.source === "incident" ? record.biz_id : 0),
        revision: record.revision,
        due_date: due,
        create_task: arrange && !link && !record.progress?.total_count && form.follow_up_mode !== "none",
      });
      latest = data.record;
      persisted = true;
      setRecord(latest);
      setForm(summaryForm(latest));
      if (data.action_error) return setError(data.action_error);
      if (link) {
        latest = await linkTask(latest.id, latest.revision, Number(taskId));
        setRecord(latest);
        setForm(summaryForm(latest));
        setLink(false);
      }
      setEditing(false);
      setNotice(latest.progress?.action_status === "closed" ? "文档与跟进状态已保存，本次跟进已结束" : "文档与跟进状态已保存，后续进度在下方查看");
    } catch (e) {
      setError(`${persisted ? "总结已保存，关联未完成：" : ""}${e instanceof Error ? e.message : "保存失败"}`);
    } finally {
      setBusy(false);
      if (persisted) onSaved?.();
    }
  };

  if (loading) return <div className="ic-summary ic-summary-msg">正在加载处理总结…</div>;
  if (!record || !form)
    return (
      <div role="alert" className="dt-err">
        {error || "总结不可用"}
        <button type="button" className="dt-link" onClick={() => setRetry((v) => v + 1)}>
          重试
        </button>
      </div>
    );
  const tasks = record.progress?.tasks || [];
  const governances = record.progress?.governances || [];
  const closed = record.progress?.action_status === "closed";
  const continuing = form.follow_up_mode !== "none";
  const patch = (v: Partial<SummaryForm>) => setForm({ ...form, ...v });
  return (
    <section aria-label="处理总结与方案" className="ic-summary">
      <div className="ic-summary-head">
        <div className="ic-summary-title">
          <span className="ic-summary-ic">
            <BookOpen size={18} aria-hidden="true" />
          </span>
          <div>
            <h4>处理总结与方案</h4>
            <p>现象、排查和方案都在 POPO 文档中维护，这里只记录链接与后续进度。</p>
          </div>
        </div>
        <span className={`ic-pill ${closed ? "ok" : "warn"}`}>{summaryState(record)}</span>
      </div>
      {error && (
        <p role="alert" className="dt-err">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="ic-notice">
          <Check size={15} aria-hidden="true" />
          {notice}
        </p>
      )}
      {record.progress?.warning && <p className="ic-warn">{record.progress.warning}</p>}
      {editing ? (
        <fieldset className="ic-summary-form" disabled={busy}>
          <div className="ic-doc-box">
            <Field label="POPO 文档链接 *">
              <input
                type="url"
                aria-label="POPO 文档链接"
                placeholder="粘贴故障、排查或解决方案文档链接"
                value={form.document_url}
                onChange={(e) => patch({ document_url: e.target.value })}
              />
            </Field>
            <p className="dt-foot-hint">已有故障文档会自动带入，无需重复填写文档内容；其他 http/https 文档链接也可使用。</p>
          </div>
          <label className="ic-kind">
            <span>便于后续查找</span>
            <select aria-label="方案类型" value={form.solution_kind} onChange={(e) => patch({ solution_kind: e.target.value as SummaryForm["solution_kind"] })}>
              <option value="resolution">解决方案</option>
              <option value="investigation">排查方案</option>
            </select>
          </label>
          <div className="ic-modes-wrap">
            <p className="ic-strong">接下来怎么处理？</p>
            <div className="ic-modes" role="radiogroup" aria-label="接下来怎么处理">
              {FOLLOW_UP_MODES.map((m) => (
                <label key={m.value} className={`ic-mode ${form.follow_up_mode === m.value ? "on" : ""}`}>
                  <span className="ic-mode-title">
                    <input
                      type="radio"
                      name={`follow-up-${incidentId}-${reviewId}`}
                      value={m.value}
                      checked={form.follow_up_mode === m.value}
                      onChange={() => {
                        patch({ follow_up_mode: m.value });
                        if (m.value === "none") setLink(false);
                      }}
                    />
                    {m.title}
                  </span>
                  <span className="ic-mode-note">{m.note}</span>
                </label>
              ))}
            </div>
          </div>
          {continuing && (
            <div className="ic-follow">
              <Field label="跟进说明（选填）">
                <textarea
                  aria-label="跟进说明（选填）"
                  rows={2}
                  placeholder="可简要说明下一步；留空时按文档安排任务，无需重复填写方案。"
                  value={form.next_step}
                  onChange={(e) => patch({ next_step: e.target.value })}
                />
              </Field>
              <div className="ic-grid2">
                <Field label="负责人 *">
                  <PeopleInput ariaLabel="跟进负责人" value={form.owner} placeholder="选择或输入负责人" onChange={(v) => patch({ owner: v })} />
                </Field>
                <Field label="跟进日期（选填）">
                  <input type="date" aria-label="跟进日期" value={form.due_date} onChange={(e) => patch({ due_date: e.target.value })} />
                </Field>
              </div>
              {!record.progress?.total_count && (
                <>
                  <button type="button" className="dt-link ic-link-toggle" onClick={() => setLink((v) => !v)}>
                    {link ? "改为创建新任务" : "已经有任务？直接关联"}
                  </button>
                  {link && (
                    <div className="ic-link-box">
                      <div className="bc-search-box">
                        <Search size={15} aria-hidden="true" />
                        <input aria-label="搜索已有任务" placeholder="搜索该客户的任务标题" value={query} onChange={(e) => setQuery(e.target.value)} />
                      </div>
                      <select aria-label="关联已有任务" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                        <option value="">请选择同环境的任务（含已完成任务）</option>
                        {candidates.map((t) => (
                          <option key={t.id} value={t.id}>
                            #{t.id} {t.title} · {t.status === "completed" ? "已完成" : "未完成"}
                          </option>
                        ))}
                      </select>
                      {taskError && (
                        <p role="alert" className="dt-err dt-small">
                          {taskError}
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          {!continuing && record.progress?.source_incident && record.progress.source_incident.status !== "resolved" && (
            <p className="dt-amber dt-small">故障尚未恢复，请先更新故障处理结果，再结束跟进。</p>
          )}
          <div className="ic-summary-foot">
            <p className="dt-foot-hint">文档内容保留在 POPO，系统记录跟进状态。</p>
            <div className="ic-btns">
              {record.workflow.document_url && (
                <button
                  type="button"
                  className="tk-btn"
                  onClick={() => {
                    setForm(summaryForm(record));
                    setEditing(false);
                    setLink(false);
                  }}
                >
                  取消修改
                </button>
              )}
              {continuing && !record.progress?.total_count && !link && (
                <button type="button" className="tk-btn" onClick={() => void save(false)}>
                  仅保存
                </button>
              )}
              <button type="button" className="tk-btn primary" onClick={() => void save(true)}>
                {busy
                  ? "保存中…"
                  : !continuing
                    ? "保存并结束跟进"
                    : link
                      ? "保存并关联任务"
                      : record.progress?.total_count
                        ? "保存记录"
                        : "保存并创建跟进任务"}
              </button>
            </div>
          </div>
        </fieldset>
      ) : (
        <div className="ic-summary-view">
          {form.document_url ? (
            <a href={form.document_url} target="_blank" rel="noopener noreferrer" className="ic-doc-card">
              <div>
                <p className="ic-doc-name">打开{record.workflow.solution_kind === "investigation" ? "排查" : "解决"}方案文档</p>
                <p className="ic-doc-url">{form.document_url}</p>
              </div>
              <ExternalLink size={17} aria-hidden="true" />
            </a>
          ) : (
            <p className="ic-muted">尚未登记文档链接</p>
          )}
          {record.root_cause && (
            <details className="ic-history">
              <summary>历史填报内容（保留供参考）</summary>
              <p>{record.root_cause}</p>
            </details>
          )}
          {!closed && record.improvement && (
            <p className="ic-next">
              <b>下一步：</b>
              {record.improvement}
              <span>
                {record.follow_up_owner || "待安排"}
                {record.due_date ? ` · ${fmtDate(record.due_date)}` : ""}
              </span>
            </p>
          )}
          {record.can_edit && (
            <div className="ic-btns start">
              {record.progress?.action_status === "pending_validation" && record.workflow.follow_up_mode !== "investigate" && (
                <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void save(false, true)}>
                  {busy ? "保存中…" : "确认结果并结束跟进"}
                </button>
              )}
              <button
                type="button"
                className="tk-btn"
                onClick={() => {
                  setEditing(true);
                  setNotice("");
                  setError("");
                }}
              >
                {record.progress?.action_status === "pending_validation" ? "确认效果 / 补充方案" : "编辑链接与后续安排"}
              </button>
            </div>
          )}
        </div>
      )}
      {(tasks.length > 0 || governances.length > 0) && (
        <div className="ic-tasks">
          <div className="ic-tasks-head">
            <h5>后续执行</h5>
            <span>
              已完成 {record.progress?.completed_count} / {record.progress?.total_count}
            </span>
          </div>
          {tasks.map((t) => (
            <div key={t.id} className="ic-task">
              <div className="ic-task-top">
                <a href={`#ed-tasks/task/${t.id}`}>
                  #{t.id} {t.title}
                </a>
                <span>{taskStatusName(t.status)}</span>
              </div>
              {t.outcome_note && <p>{t.outcome_note}</p>}
            </div>
          ))}
          {governances.map((g) => (
            <a key={g.id} className="ic-gov" href={governanceURL(g.id)} target="_blank" rel="noreferrer">
              治理 #{g.id} · {g.title}
            </a>
          ))}
        </div>
      )}
      {!editing && record.id > 0 && record.workflow.document_url && (
        <button type="button" className="dt-link ic-share" onClick={() => onShareToInfo(record.id)}>
          分享到公共信息 →
        </button>
      )}
      {record.id > 0 && record.source === "incident" && (
        <details className="ic-others">
          <summary>涉及其他客户？</summary>
          <a href={oldURL(`/ops/work-tasks?tab=governance&governance_source_retrospective=${record.id}`)} target="_blank" rel="noreferrer">
            发起治理，排查其他客户是否受到影响 →
          </a>
        </details>
      )}
    </section>
  );
}
