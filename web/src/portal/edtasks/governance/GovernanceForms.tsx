// 运维治理的几个弹窗：新建/编辑治理、关联已完成工单、直接登记结果、确认适用环境并创建计划、批量安排任务。字段、校验、提示照旧系统
import { useEffect, useRef, useState } from "react";
import { Plus, Search } from "lucide-react";
import Modal from "../../duty/Modal";
import PeopleInput from "../../PeopleInput";
import { portalGet, type PortalUser } from "../../api";
import { ENVIRONMENT_OPTIONS, fetchTask, requiredTypeFieldsError, typeCode, typeFieldSpecs, type WorkTask, type WorkTaskType } from "../api";
import { TypeField, useVersions } from "../fields";
import { fetchRecord, fetchSummary } from "../incidents/api";
import { improvementSourceLabel, toDatetimeLocal, toIsoString } from "../logic";
import {
  TARGET_LIMIT,
  assignPlans,
  confirmEnvironments,
  customerTarget,
  environmentOptions,
  hours2,
  linkCompletedTask,
  listGovernanceCustomers,
  recordResult,
  saveGovernance,
  type Governance,
  type GovernanceCustomer,
  type GovernanceEnvironment,
  type GovernanceSource,
  type GovernanceTarget,
  type TargetDetail,
} from "./api";

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const usableTypes = (types: WorkTaskType[]) => types.filter((t) => t.enabled !== false && t.name !== "日常任务");
const targetKeys = (rows: GovernanceTarget[]) => rows.flatMap((t) => [t.key, ...(t.parent_customer_key ? [t.parent_customer_key] : [])]);

/** 弹窗里的小分页：共 N 项 · 每页 [x] … 上一页 1/3 下一页 */
function SmallPager({ text, unit, label, page, pages, size, sizes, disabled, onPage, onSize }: { text: string; unit: string; label: string; page: number; pages: number; size: number; sizes: number[]; disabled?: boolean; onPage: (p: number) => void; onSize: (s: number) => void }) {
  return (
    <div className="gv-pager">
      <div className="gv-pager-size">
        <span>{text}</span>
        <select aria-label={`${label}每页条数`} value={size} disabled={disabled} onChange={(e) => onSize(Number(e.target.value))}>
          {sizes.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <span>{unit}</span>
      </div>
      <div className="gv-pager-btns">
        <button type="button" aria-label={`${label}上一页`} disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>
          上一页
        </button>
        <span>
          {page}/{pages}
        </span>
        <button type="button" aria-label={`${label}下一页`} disabled={disabled || page >= pages} onClick={() => onPage(page + 1)}>
          下一页
        </button>
      </div>
    </div>
  );
}

/* ---------- 新建 / 编辑治理 ---------- */

type FormValues = { title: string; kind: string; task_type: string; cause: string; validation: string; problem: string; measure: string; owner: string; due: string; confirmation: string };

export function GovernanceForm({
  record,
  source,
  me,
  types,
  onClose,
  onSaved,
}: {
  record: Governance | null;
  source: GovernanceSource | null;
  me: PortalUser;
  types: WorkTaskType[];
  onClose: () => void;
  onSaved: (g: Governance) => void;
}) {
  const [form, setForm] = useState<FormValues>(() => ({
    title: record?.title || "",
    kind: record?.kind || (source?.task_id ? "efficiency" : "public"),
    task_type: record?.task_type || "",
    cause: record?.cause || "",
    validation: record?.validation || "",
    problem: record?.problem || "",
    measure: record?.measure || "",
    owner: record?.owner || me.name,
    due: record ? toDatetimeLocal(record.due_at) : "",
    confirmation: record?.sources?.find((s) => s.issue)?.confirmation || "",
  }));
  const [targets, setTargets] = useState<GovernanceTarget[]>(() => record?.targets || []);
  const sources = record?.sources || (source ? [source] : []);
  const [customers, setCustomers] = useState<GovernanceCustomer[]>([]);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [total, setTotal] = useState(0);
  const [customerLoading, setCustomerLoading] = useState(false);
  const [customerError, setCustomerError] = useState("");
  const [scopeOpen, setScopeOpen] = useState(false);
  const [scopeQuery, setScopeQuery] = useState("");
  const [scopePage, setScopePage] = useState(1);
  const [scopeSize, setScopeSize] = useState(10);
  const [selectingAll, setSelectingAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const set = (patch: Partial<FormValues>) => setForm((f) => ({ ...f, ...patch }));

  // 带着来源新建：按来源记录预填（故障、跟进记录、任务、团队分析发现的高频问题），和旧系统一样
  useEffect(() => {
    if (record || !source) return;
    let stop = false;
    const fail = (e: Error) => !stop && setError(e.message || "来源记录加载失败");
    if (source.retrospective_id || source.incident_id) {
      const load = source.retrospective_id
        ? fetchSummary(0, source.retrospective_id).then((r) => ({ title: r.title, problem: r.root_cause || r.title, measure: r.improvement || "", cause: r.root_cause || "", owner: r.follow_up_owner || "", due: r.due_date || "" }))
        : fetchRecord(source.incident_id!).then((r) => ({ title: r.title, problem: r.details?.impact || r.description || r.title, measure: "", cause: "", owner: r.owner || "", due: "" }));
      load
        .then((v) => !stop && setForm((f) => ({ ...f, title: `${v.title}治理`, problem: v.problem, measure: v.measure, cause: v.cause, owner: v.owner || me.name, due: v.due ? toDatetimeLocal(v.due) : f.due })))
        .catch(fail);
    } else if (source.task_id) {
      fetchTask(source.task_id)
        .then((t) => !stop && setForm((f) => ({ ...f, title: `${t.title}提效治理`, task_type: t.task_type || "", problem: t.outcome_note || t.description || t.title })))
        .catch(fail);
    } else if (source.issue) {
      set({ title: `${source.issue}治理`, problem: `团队分析发现疑似高频问题：${source.issue}` });
    }
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 可选客户：数开平台、已分配运维的客户，按搜索翻页
  const bulk = useRef<AbortController | null>(null);
  useEffect(() => {
    bulk.current?.abort();
    bulk.current = null;
    setSelectingAll(false);
    let stop = false;
    setCustomerLoading(true);
    setCustomerError("");
    const timer = setTimeout(() => {
      listGovernanceCustomers(query.trim(), page, pageSize)
        .then((d) => {
          if (stop) return;
          setCustomers(d?.items ?? []);
          setTotal(d?.total || 0);
        })
        .catch((e: Error) => {
          if (stop) return;
          setCustomers([]);
          setCustomerError(e.message || "客户加载失败");
        })
        .finally(() => !stop && setCustomerLoading(false));
    }, 250);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [query, page, pageSize]);

  const locked = new Set(targetKeys(record?.targets || []));
  const selectedKeys = new Set(targetKeys(targets));
  const allPage = customers.length > 0 && customers.every((c) => selectedKeys.has(customerTarget(c).key));
  const somePage = customers.some((c) => selectedKeys.has(customerTarget(c).key));
  const adding = busy || selectingAll;
  const addCustomers = (items: GovernanceCustomer[]) => {
    const keys = new Set(targetKeys(targetsRef.current));
    const additions = items.map(customerTarget).filter((t) => {
      if (keys.has(t.key)) return false;
      keys.add(t.key);
      return true;
    });
    if (keys.size > TARGET_LIMIT) return setCustomerError(`一次治理最多选择 ${TARGET_LIMIT} 项，请缩小范围后再选择。`);
    setTargets((rows) => [...rows, ...additions]);
    setCustomerError("");
  };
  const removeCustomers = (keys: string[]) => setTargets((rows) => rows.filter((t) => !keys.includes(t.key) || locked.has(t.key)));
  const selectAll = async () => {
    if (customerLoading || selectingAll || !total) return;
    const c = new AbortController();
    bulk.current = c;
    setSelectingAll(true);
    setCustomerError("");
    try {
      // 一次取全部匹配的客户，不受当前页限制
      const d = await listGovernanceCustomers(query.trim(), 1, TARGET_LIMIT);
      if (c.signal.aborted) return;
      const items = d?.items ?? [];
      if ((d?.total || 0) > TARGET_LIMIT || items.length < (d?.total || 0)) return setCustomerError(`匹配客户超过 ${TARGET_LIMIT} 个，请缩小范围后再全选。`);
      addCustomers(items);
    } catch (e) {
      if (!c.signal.aborted) setCustomerError((e as Error).message || "批量选择失败，请重试");
    } finally {
      if (bulk.current === c) {
        bulk.current = null;
        setSelectingAll(false);
      }
    }
  };
  const updateTarget = (key: string, patch: Partial<GovernanceTarget>) => setTargets((rows) => rows.map((t) => (t.key === key ? { ...t, ...patch } : t)));

  const save = async () => {
    if (busy || selectingAll) return;
    const due = toIsoString(form.due);
    if (!form.title.trim() || !form.problem.trim() || !form.measure.trim() || !form.owner.trim() || !due) return setError("请填写标题、问题、治理措施、负责人和截止时间");
    if (sources.some((s) => s.issue) && !form.confirmation.trim()) return setError("请填写高频问题确认依据");
    if (targets.some((t) => (t.kind === "common" && !t.name.trim()) || (t.excluded && !t.exclusion_reason.trim()))) return setError("请填写成果名称或不适用原因");
    setBusy(true);
    setError("");
    try {
      const body = {
        revision: record?.revision || 0,
        title: form.title.trim(),
        kind: form.kind,
        task_type: form.task_type,
        cause: form.cause.trim(),
        validation: form.validation.trim(),
        problem: form.problem.trim(),
        measure: form.measure.trim(),
        owner: form.owner.trim(),
        due_at: due,
        sources: sources.map((s) => (s.issue ? { ...s, confirmation: form.confirmation.trim() } : s)),
        targets,
      };
      onSaved(await saveGovernance(record?.id || 0, body));
    } catch (e) {
      setError((e as Error).message || "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const efficiency = form.kind === "efficiency";
  const showScope = !efficiency || scopeOpen || targets.length > 0;
  const keyword = scopeQuery.trim().toLowerCase();
  const visible = keyword
    ? targets.filter((t) => [t.customer_name, t.name, t.environment, t.owner, t.kind === "common" ? "通用成果" : "数开平台"].some((v) => (v || "").toLowerCase().includes(keyword)))
    : targets;
  const scopePages = Math.max(1, Math.ceil(visible.length / scopeSize));
  const safeScope = Math.min(scopePage, scopePages);
  const pagedScope = visible.slice((safeScope - 1) * scopeSize, safeScope * scopeSize);
  const customerCount = new Set(targets.filter((t) => t.kind !== "common").map((t) => t.customer_name)).size;
  const commonCount = targets.filter((t) => t.kind === "common").length;

  return (
    <Modal
      title={record ? "编辑治理事项与范围" : "新建运维治理"}
      size="4xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <span className="gv-foot-note">
            已选 {customerCount} 个客户{commonCount > 0 && ` · ${commonCount} 项成果`}
          </span>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy || selectingAll} onClick={() => void save()}>
            {busy ? "保存中…" : "保存治理"}
          </button>
        </>
      }
    >
      <fieldset className="gv-form" disabled={busy}>
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
        <div className="gv-grid4">
          <label className="dt-field gv-span2">
            <span>治理标题 *</span>
            <input aria-label="治理标题" value={form.title} onChange={(e) => set({ title: e.target.value })} />
          </label>
          <div className="dt-field">
            <span>治理负责人 *</span>
            <PeopleInput ariaLabel="治理负责人" value={form.owner} onChange={(v) => set({ owner: v })} placeholder="选择或输入负责人" />
          </div>
          <label className="dt-field">
            <span>治理截止时间 *</span>
            <input aria-label="治理截止时间" type="datetime-local" value={form.due} onChange={(e) => set({ due: e.target.value })} />
          </label>
        </div>
        <div className="gv-grid2">
          <label className="dt-field">
            <span>治理场景</span>
            <select aria-label="治理场景" value={form.kind} onChange={(e) => set({ kind: e.target.value })}>
              <option value="public">公共问题治理</option>
              <option value="efficiency">任务提效治理</option>
            </select>
          </label>
          {efficiency && (
            <label className="dt-field">
              <span>关联任务类型（可选）</span>
              <select aria-label="治理关联任务类型" value={form.task_type} onChange={(e) => set({ task_type: e.target.value })}>
                <option value="">单项任务 / 不限类型</option>
                {types
                  .filter((t) => t.name !== "日常任务")
                  .map((t) => (
                    <option key={t.code} value={t.name}>
                      {t.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
        </div>
        <div className="gv-grid2">
          <label className="dt-field">
            <span>{efficiency ? "耗时问题与现状" : "问题说明"} *</span>
            <textarea aria-label={efficiency ? "耗时问题与现状" : "问题说明"} rows={2} value={form.problem} onChange={(e) => set({ problem: e.target.value })} />
          </label>
          <label className="dt-field">
            <span>治理措施 *</span>
            <textarea aria-label="治理措施" rows={2} value={form.measure} onChange={(e) => set({ measure: e.target.value })} />
          </label>
        </div>
        {efficiency && (
          <>
            <label className="dt-field">
              <span>原因分析</span>
              <textarea
                aria-label="治理原因分析"
                rows={3}
                placeholder="耗时集中在哪个步骤？是重复人工操作、排查困难、等待协作，还是工具或产品问题？"
                value={form.cause}
                onChange={(e) => set({ cause: e.target.value })}
              />
            </label>
            <label className="dt-field">
              <span>效果验证方式</span>
              <textarea
                aria-label="治理效果验证方式"
                rows={2}
                placeholder="例如：选取同类巡检任务，比较自动化前后单次耗时及失败情况，记录任务难度和环境规模变化。"
                value={form.validation}
                onChange={(e) => set({ validation: e.target.value })}
              />
            </label>
            <label className="gv-check">
              <input type="checkbox" checked={scopeOpen || targets.length > 0} onChange={(e) => setScopeOpen(e.target.checked)} />
              指定客户执行范围（可选）
            </label>
          </>
        )}
        {sources.length > 0 && <div className="gv-source-note">关联来源：{sources.map(improvementSourceLabel).join("、")}</div>}
        {sources.some((s) => s.issue) && (
          <label className="dt-field">
            <span>高频问题确认依据 *</span>
            <textarea aria-label="高频问题确认依据" rows={2} value={form.confirmation} onChange={(e) => set({ confirmation: e.target.value })} />
          </label>
        )}

        {showScope && (
          <section className="gv-pick">
            <div className="gv-pick-head">
              <div className="gv-pick-title">
                <h4>批量选择客户</h4>
                <span className="gv-chip">数开平台 · 已分配运维</span>
              </div>
              <a className="gv-link gv-small-link" href="#customers" target="_blank" rel="noreferrer">
                客户环境信息
              </a>
            </div>
            <div className="gv-pick-tools">
              <span className="bc-search-box gv-pick-search">
                <Search size={15} aria-hidden="true" />
                <input
                  aria-label="搜索治理客户"
                  placeholder="搜索客户或运维负责人"
                  value={query}
                  onChange={(e) => {
                    setCustomerLoading(true);
                    setPage(1);
                    setQuery(e.target.value);
                  }}
                />
              </span>
              <button type="button" className="tk-btn" disabled={adding || customerLoading || !customers.length} onClick={() => addCustomers(customers)}>
                选择本页
              </button>
              <button type="button" className="tk-btn" disabled={adding || customerLoading || !total} onClick={() => void selectAll()}>
                {selectingAll ? "选择中…" : "选择全部匹配客户"}
              </button>
              <button
                type="button"
                className="dt-link gv-quiet-link"
                disabled={adding || !targets.some((t) => t.kind === "customer" && !locked.has(t.key))}
                onClick={() => setTargets((rows) => rows.filter((t) => t.kind !== "customer" || locked.has(t.key)))}
              >
                清空新选择
              </button>
            </div>
            {customerError && (
              <p role="alert" className="et-red">
                {customerError}
              </p>
            )}
            <div className="gv-mini-table gv-pick-table">
              <table>
                <thead>
                  <tr>
                    <th className="gv-th-check">
                      <input
                        type="checkbox"
                        aria-label="选择本页全部客户"
                        checked={allPage}
                        ref={(el) => {
                          if (el) el.indeterminate = somePage && !allPage;
                        }}
                        disabled={adding || customerLoading || !customers.length}
                        onChange={(e) => (e.target.checked ? addCustomers(customers) : removeCustomers(customers.map((c) => customerTarget(c).key)))}
                      />
                    </th>
                    <th>客户名称</th>
                    <th>产品类型</th>
                    <th>运维负责人</th>
                  </tr>
                </thead>
                <tbody>
                  {customerLoading ? (
                    <tr>
                      <td colSpan={4} className="gv-td-empty">
                        加载客户…
                      </td>
                    </tr>
                  ) : !customers.length ? (
                    <tr>
                      <td colSpan={4} className="gv-td-empty">
                        {query ? "没有匹配的客户" : "暂无已分配运维的数开平台客户"}
                      </td>
                    </tr>
                  ) : (
                    customers.map((c) => {
                      const key = customerTarget(c).key;
                      const checked = selectedKeys.has(key);
                      return (
                        <tr key={key} className={checked ? "on" : ""}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`选择客户${c.customer_name}`}
                              checked={checked}
                              disabled={adding || locked.has(key)}
                              onChange={(e) => (e.target.checked ? addCustomers([c]) : removeCustomers([key]))}
                            />
                          </td>
                          <td className="gv-strong">{c.customer_name}</td>
                          <td className="gv-muted">{c.product_type}</td>
                          <td>{c.owner}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <SmallPager
              text={`共 ${total} 个客户 · 已选 ${customerCount} 个 · 每页`}
              unit="个"
              label="客户列表"
              page={page}
              pages={Math.max(1, Math.ceil(total / pageSize))}
              size={pageSize}
              sizes={[10, 20, 50]}
              disabled={adding || customerLoading}
              onPage={setPage}
              onSize={(s) => {
                setPageSize(s);
                setPage(1);
              }}
            />
          </section>
        )}
        {showScope && (
          <section className="gv-scope">
            <div className="gv-pick-head">
              <div className="gv-pick-title">
                <h4>执行范围</h4>
                {targets.length > 0 && <span className="gv-chip gray">{keyword ? `匹配 ${visible.length} / 共 ${targets.length} 项` : `共 ${targets.length} 项`}</span>}
              </div>
              <div className="gv-pick-tools">
                {targets.length > 0 && (
                  <span className="bc-search-box gv-scope-search">
                    <Search size={15} aria-hidden="true" />
                    <input
                      aria-label="筛选执行范围"
                      placeholder="筛选客户、成果或负责人"
                      value={scopeQuery}
                      onChange={(e) => {
                        setScopeQuery(e.target.value);
                        setScopePage(1);
                      }}
                    />
                  </span>
                )}
                <button
                  type="button"
                  className="tk-btn"
                  disabled={adding || targets.length >= TARGET_LIMIT}
                  onClick={() =>
                    setTargets((rows) => [
                      ...rows,
                      { key: `common:${newKey()}`, kind: "common", customer_env_id: 0, instance_id: 0, customer_name: "", environment: "", name: "", owner: form.owner, excluded: false, exclusion_reason: "", task_ids: [] },
                    ])
                  }
                >
                  <Plus size={14} aria-hidden="true" />
                  增加通用成果
                </button>
              </div>
            </div>
            {keyword && <p className="gv-muted">筛选只影响显示，保存仍包含全部 {targets.length} 项。</p>}
            {targets.length === 0 ? (
              <p className="gv-muted">选择客户后自动带出运维负责人；保存后发送待确认提醒，负责人确认具体环境后自动创建执行计划。</p>
            ) : (
              <>
                <div className="gv-mini-table gv-scope-table">
                  <table>
                    <thead>
                      <tr>
                        <th>客户 / 成果</th>
                        <th>执行负责人</th>
                        <th>执行截止（默认治理截止）</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {!visible.length ? (
                        <tr>
                          <td colSpan={4} className="gv-td-empty">
                            没有匹配的执行范围，清空筛选可查看全部 {targets.length} 项。
                          </td>
                        </tr>
                      ) : (
                        pagedScope.map((t) => (
                          <tr key={t.key}>
                            <td>
                              <div className="gv-scope-name">
                              {t.kind === "common" ? (
                                <span className="dt-field">
                                  <input aria-label="通用成果名称" placeholder="成果名称 *" value={t.name} disabled={selectingAll} onChange={(e) => updateTarget(t.key, { name: e.target.value })} />
                                </span>
                              ) : (
                                <>
                                  <span className="gv-strong">{t.customer_name}</span>
                                  <span className="gv-muted">{t.kind === "customer" ? "数开平台" : `${t.environment} · ${t.name}`}</span>
                                </>
                              )}
                              </div>
                            </td>
                            <td>
                              <div className="dt-field">
                                <PeopleInput ariaLabel={`执行负责人${t.key}`} value={t.owner} disabled={selectingAll} onChange={(v) => updateTarget(t.key, { owner: v })} placeholder="选择或输入负责人" />
                              </div>
                            </td>
                            <td>
                              <span className="dt-field">
                                <input
                                  aria-label={`执行截止时间${t.key}`}
                                  type="datetime-local"
                                  value={toDatetimeLocal(t.due_at)}
                                  disabled={selectingAll}
                                  onChange={(e) => updateTarget(t.key, { due_at: toIsoString(e.target.value) || undefined })}
                                />
                              </span>
                            </td>
                            <td className="gv-scope-op">
                              {locked.has(t.key) ? (
                                <>
                                  <label className="gv-check">
                                    <input type="checkbox" checked={t.excluded} disabled={selectingAll} onChange={(e) => updateTarget(t.key, { excluded: e.target.checked })} />
                                    不适用
                                  </label>
                                  {t.excluded && (
                                    <span className="dt-field">
                                      <input aria-label={`不适用原因${t.key}`} placeholder="填写原因" value={t.exclusion_reason} onChange={(e) => updateTarget(t.key, { exclusion_reason: e.target.value })} />
                                    </span>
                                  )}
                                </>
                              ) : (
                                <button type="button" className="dt-link gv-danger-link" disabled={selectingAll} onClick={() => setTargets((rows) => rows.filter((x) => x.key !== t.key))}>
                                  移除
                                </button>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {visible.length > 0 && (
                  <SmallPager
                    text={`${keyword ? `匹配 ${visible.length} / 共 ${targets.length} 项` : `共 ${visible.length} 项`}，每页`}
                    unit="项"
                    label="执行范围"
                    page={safeScope}
                    pages={scopePages}
                    size={scopeSize}
                    sizes={[10, 20, 50, 100]}
                    onPage={setScopePage}
                    onSize={(s) => {
                      setScopeSize(s);
                      setScopePage(1);
                    }}
                  />
                )}
              </>
            )}
          </section>
        )}
      </fieldset>
    </Modal>
  );
}

/* ---------- 关联已完成工单 ---------- */

export function TaskLinkModal({ record, customer, me, onClose, onSaved }: { record: Governance; customer: string; me: PortalUser; onClose: () => void; onSaved: (g: Governance, partial: boolean) => void }) {
  const [query, setQuery] = useState("");
  const [client, setClient] = useState(customer);
  const [environment, setEnvironment] = useState("");
  const [mine, setMine] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [items, setItems] = useState<WorkTask[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let stop = false;
    setLoading(true);
    const timer = setTimeout(() => {
      const params: Record<string, string | number> = { status: "completed", product_type: "ED平台", q: query.trim(), customer_name: client.trim(), environment, page, page_size: pageSize };
      if (mine && me.name) Object.assign(params, { assignee: me.name, assignee_exact: "1" });
      portalGet<{ items: WorkTask[] | null; total: number }>("ops/work-tasks", params)
        .then((d) => {
          if (stop) return;
          setItems((d?.items ?? []).filter((t) => !record.sources?.some((s) => s.task_id === t.id)));
          setTotal(d?.total || 0);
          setError("");
        })
        .catch((e: Error) => {
          if (stop) return;
          setItems([]);
          setError(e.message || "工单加载失败");
        })
        .finally(() => !stop && setLoading(false));
    }, 250);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [record, query, client, environment, mine, page, pageSize, me.name]);
  const linked = new Set(record.targets.flatMap((t) => t.task_ids));
  const save = async () => {
    if (busy || !selected.length) return;
    setBusy(true);
    setError("");
    let latest = record;
    const done: number[] = [];
    try {
      for (const id of selected) {
        latest = await linkCompletedTask(record.id, id);
        done.push(id);
      }
      onSaved(latest, false);
      onClose();
    } catch (e) {
      setSelected((ids) => ids.filter((id) => !done.includes(id)));
      if (done.length) onSaved(latest, true);
      setError(`${done.length ? `已关联 ${done.length} 条；` : ""}${(e as Error).message || "关联失败"}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="关联已完成治理工单"
      description={record.title}
      size="4xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <span className="gv-foot-note">已选 {selected.length} 条</span>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy || !selected.length} onClick={() => void save()}>
            {busy ? "关联中…" : "关联工单"}
          </button>
        </>
      }
    >
      <fieldset className="gv-form" disabled={busy}>
        <div className="gv-grid3">
          <label className="dt-field">
            <input
              aria-label="搜索已完成治理工单"
              placeholder="搜索工单标题"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label className="dt-field">
            <input
              aria-label="筛选关联工单客户"
              placeholder="客户名称"
              value={client}
              onChange={(e) => {
                setClient(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label className="dt-field">
            <select
              aria-label="筛选关联工单环境"
              value={environment}
              onChange={(e) => {
                setEnvironment(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部环境类型</option>
              {ENVIRONMENT_OPTIONS.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="gv-check">
          <input
            type="checkbox"
            checked={mine}
            onChange={(e) => {
              setMine(e.target.checked);
              setPage(1);
            }}
          />
          只看我负责的已完成工单
        </label>
        {error && (
          <p role="alert" className="et-red">
            {error}
          </p>
        )}
        <div className="gv-mini-table">
          <table>
            <thead>
              <tr>
                {["选择", "工单", "客户", "环境类型", "运维人员", "工时"].map((v) => (
                  <th key={v}>{v}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="gv-td-empty">
                    加载工单…
                  </td>
                </tr>
              ) : !items.length ? (
                <tr>
                  <td colSpan={6} className="gv-td-empty">
                    暂无匹配的已完成工单
                  </td>
                </tr>
              ) : (
                items.map((t) => (
                  <tr key={t.id}>
                    <td>
                      {linked.has(t.id) ? (
                        <span className="gv-ok">已关联</span>
                      ) : (
                        <input
                          type="checkbox"
                          aria-label={`关联工单${t.id}`}
                          checked={selected.includes(t.id)}
                          onChange={(e) => setSelected((ids) => (e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id)))}
                        />
                      )}
                    </td>
                    <td>
                      #{t.id} {t.title}
                    </td>
                    <td>{t.customer_name}</td>
                    <td>{t.environment}</td>
                    <td>{t.assignee}</td>
                    <td>{hours2(t.actual_hours)}h</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <SmallPager
          text={`共 ${total} 条，每页`}
          unit="条"
          label="关联工单"
          page={page}
          pages={Math.max(1, Math.ceil(total / pageSize))}
          size={pageSize}
          sizes={[10, 20, 50]}
          disabled={loading}
          onPage={setPage}
          onSize={(s) => {
            setPageSize(s);
            setPage(1);
          }}
        />
      </fieldset>
    </Modal>
  );
}

/* ---------- 直接登记治理完成结果 ---------- */

export function ResultModal({ record, target, onClose, onSaved }: { record: Governance; target: TargetDetail; onClose: () => void; onSaved: (g: Governance) => void }) {
  const [environment, setEnvironment] = useState(target.environment || "");
  const [result, setResult] = useState("");
  const [hours, setHours] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return;
    const h = Number(hours);
    if (!result.trim() || (target.kind !== "common" && !environment) || !Number.isFinite(h) || h < 0) return setError("请填写环境类型、完成结果和有效工时");
    setBusy(true);
    setError("");
    try {
      onSaved(await recordResult(record.id, { revision: record.revision, target_key: target.key, environment, hours: h, result: result.trim() }));
      onClose();
    } catch (e) {
      setError((e as Error).message || "保存失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="直接登记治理完成结果"
      description={target.customer_name || target.name}
      size="md"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void save()}>
            保存结果
          </button>
        </>
      }
    >
      <fieldset className="gv-form" disabled={busy}>
        {target.kind !== "common" && (
          <label className="dt-field">
            <span>环境类型 *</span>
            <select aria-label="直接治理环境类型" value={environment} disabled={target.kind === "environment"} onChange={(e) => setEnvironment(e.target.value)}>
              <option value="">请选择环境</option>
              {ENVIRONMENT_OPTIONS.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        )}
        <label className="dt-field">
          <span>完成结果 *</span>
          <textarea aria-label="直接治理完成结果" rows={3} value={result} onChange={(e) => setResult(e.target.value)} />
        </label>
        <label className="dt-field">
          <span>治理工时（小时，可选）</span>
          <input aria-label="直接治理工时" type="number" min="0" step="0.5" value={hours} onChange={(e) => setHours(e.target.value)} />
        </label>
        {error && (
          <p role="alert" className="et-red">
            {error}
          </p>
        )}
        <p className="gv-muted">执行人员记录为当前用户。同一环境再次登记会更新直接结果；已有工单时可关联工单。</p>
      </fieldset>
    </Modal>
  );
}

/* ---------- 确认适用环境并创建计划 ---------- */

export function EnvironmentConfirmModal({ record, target, types, onClose, onSaved }: { record: Governance; target: TargetDetail; types: WorkTaskType[]; onClose: () => void; onSaved: (g: Governance) => void }) {
  const [options, setOptions] = useState<GovernanceEnvironment[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [type, setType] = useState(record.task_type || "");
  const [due, setDue] = useState(toDatetimeLocal(target.due_at || record.due_at));
  const [fields, setFields] = useState<Record<number, Record<string, string>>>({});
  const [note, setNote] = useState("");
  const [notApplicable, setNotApplicable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [envPage, setEnvPage] = useState(1);
  const [envSize, setEnvSize] = useState(6);
  const [specPage, setSpecPage] = useState(1);
  const [specSize, setSpecSize] = useState(5);
  // 同一次填写重复点保存不重复建任务；改了内容就换一个
  const key = useRef(newKey());
  const changed = () => (key.current = newKey());
  useEffect(() => {
    let stop = false;
    setLoading(true);
    setError("");
    environmentOptions(record.id, target.key)
      .then((v) => !stop && setOptions(v))
      .catch((e: Error) => !stop && setError(e.message || "读取环境失败"))
      .finally(() => !stop && setLoading(false));
    return () => {
      stop = true;
    };
  }, [record.id, target.key, retry]);
  const code = typeCode(type, types);
  const upgrade = code === "version_upgrade";
  const versions = useVersions(upgrade);
  const taskFields = (id: number): Record<string, string> => ({ ...(upgrade ? { current_version: options.find((e) => e.instance_id === id)?.version || "" } : {}), ...fields[id] });
  const selectable = options.filter((e) => !e.unavailable_reason);
  const specs = typeFieldSpecs(code);
  const envPages = Math.max(1, Math.ceil(options.length / envSize));
  const safeEnv = Math.min(envPage, envPages);
  const pagedOptions = options.slice((safeEnv - 1) * envSize, safeEnv * envSize);
  const specPages = Math.max(1, Math.ceil(selected.length / specSize));
  const safeSpec = Math.min(specPage, specPages);
  const pagedSelected = selected.slice((safeSpec - 1) * specSize, safeSpec * specSize);
  const nameOf = (id: number) => options.find((e) => e.instance_id === id)?.name || "";

  const save = async () => {
    if (busy || loading) return;
    if (notApplicable && !note.trim()) return setError("请填写客户不适用的原因");
    if (!notApplicable) {
      if (!selected.length || !type) return setError("请选择适用环境和执行任务类型");
      if (selected.length < options.length && !note.trim()) return setError("请说明未选择环境不纳入本次治理的原因");
      if (!toIsoString(due)) return setError("请选择执行截止时间");
      for (const id of selected) {
        const reason = requiredTypeFieldsError(type, taskFields(id), code);
        if (reason) return setError(reason);
      }
    }
    setBusy(true);
    setError("");
    try {
      const g = await confirmEnvironments(record.id, {
        revision: record.revision,
        request_key: key.current,
        target_key: target.key,
        scope_note: note.trim(),
        not_applicable: notApplicable,
        items: notApplicable ? [] : selected.map((id) => ({ instance_id: id, plan: { task_type: type, due_at: toIsoString(due), type_fields: taskFields(id) } })),
      });
      onSaved(g);
      onClose();
    } catch (e) {
      setError((e as Error).message || "确认失败，填写内容已保留");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="确认适用环境并创建计划"
      description={`${target.customer_name} · ${target.owner || record.owner}`}
      size="3xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <span className="gv-foot-note">{notApplicable ? "记录不适用原因，不创建任务" : `将创建 ${selected.length} 条计划任务`}</span>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy || loading || (!notApplicable && (!selected.length || !type))} onClick={() => void save()}>
            {busy ? "保存中…" : notApplicable ? "确认不适用" : `确认并创建 ${selected.length || ""} 条计划`}
          </button>
        </>
      }
    >
      <fieldset className="gv-form gv-confirm" disabled={busy}>
        <a className="gv-link gv-small-link" href="#customers" target="_blank" rel="noreferrer">
          查看该客户的环境资料与文档 ↗
        </a>
        <div className="gv-info">根据环境文档确认本次治理范围。每个选中的具体环境生成一条计划任务，负责人和治理措施自动带入；完成任务后，结果和工时自动回写到治理事项。</div>
        {error && (
          <div role="alert" className="dt-err gv-err-row">
            <span>{error}</span>
            {!options.length && (
              <button type="button" className="dt-link" onClick={() => setRetry((n) => n + 1)}>
                重试读取
              </button>
            )}
          </div>
        )}
        <label className="gv-check gv-check-lg">
          <input
            type="checkbox"
            checked={notApplicable}
            onChange={(e) => {
              changed();
              setNotApplicable(e.target.checked);
            }}
          />
          该客户本次不适用
        </label>
        {!notApplicable && (
          <>
            <section className="gv-envs">
              <div className="gv-pick-head">
                <h4>选择本次适用的具体环境</h4>
                <button
                  type="button"
                  className="dt-link gv-small-link"
                  disabled={loading || !options.length}
                  onClick={() => {
                    changed();
                    setSelected(selected.length === selectable.length ? [] : selectable.map((e) => e.instance_id));
                  }}
                >
                  {selected.length === selectable.length && options.length ? "取消全选" : "选择全部环境"}
                </button>
              </div>
              {loading ? (
                <p className="gv-muted">读取客户环境…</p>
              ) : !options.length ? (
                <div className="gv-box dashed">
                  尚无可确认的具体环境，请先在
                  <a className="gv-link" href="#customers" target="_blank" rel="noreferrer">
                    客户环境信息
                  </a>
                  补充生产、测试等环境，再重新读取。
                </div>
              ) : (
                <>
                  <div className="gv-env-grid">
                    {pagedOptions.map((e) => {
                      const on = selected.includes(e.instance_id);
                      return (
                        <label key={e.instance_id} className={`gv-env ${on ? "on" : ""} ${e.unavailable_reason ? "off" : ""}`}>
                          <input
                            type="checkbox"
                            aria-label={`适用环境：${e.name}`}
                            disabled={Boolean(e.unavailable_reason)}
                            checked={on}
                            onChange={(ev) => {
                              changed();
                              setSelected((ids) => (ev.target.checked ? [...ids, e.instance_id] : ids.filter((id) => id !== e.instance_id)));
                            }}
                          />
                          <span>
                            <b>{e.name}</b>
                            <span className="gv-muted">
                              {e.environment} · {e.version || "版本未登记"}
                            </span>
                            {e.unavailable_reason && <span className="gv-amber">{e.unavailable_reason}</span>}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  <SmallPager
                    text={`共 ${options.length} 套环境 · 已选 ${selected.length} 套 · 每页`}
                    unit="套"
                    label="适用环境"
                    page={safeEnv}
                    pages={envPages}
                    size={envSize}
                    sizes={[6, 12, 24]}
                    onPage={setEnvPage}
                    onSize={(s) => {
                      setEnvSize(s);
                      setEnvPage(1);
                    }}
                  />
                </>
              )}
            </section>
            <div className="gv-grid2">
              <label className="dt-field">
                <span>执行任务类型 *</span>
                <select
                  aria-label="环境确认执行任务类型"
                  value={type}
                  onChange={(e) => {
                    changed();
                    setType(e.target.value);
                    setFields({});
                  }}
                >
                  <option value="">请选择任务类型</option>
                  {usableTypes(types).map((t) => (
                    <option key={t.code} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="dt-field">
                <span>执行截止时间 *</span>
                <input
                  aria-label="环境确认执行截止时间"
                  type="datetime-local"
                  value={due}
                  onChange={(e) => {
                    changed();
                    setDue(e.target.value);
                  }}
                />
              </label>
            </div>
            {selected.length > 0 && specs.length > 0 && (
              <div className="gv-specs">
                {pagedSelected.map((id) => (
                  <section key={id} className="gv-spec">
                    <h5>{nameOf(id)} · 任务专属信息</h5>
                    {specs.map((spec) => (
                      <div key={spec.key} className="dt-field">
                        <span>
                          {spec.label}
                          {spec.required ? " *" : ""}
                        </span>
                        <TypeField
                          spec={spec}
                          ariaLabel={`${nameOf(id)}${spec.label}`}
                          value={taskFields(id)[spec.key] || ""}
                          versions={upgrade ? versions : undefined}
                          historical
                          onChange={(v) => {
                            changed();
                            setFields((all) => ({ ...all, [id]: { ...all[id], [spec.key]: v } }));
                          }}
                        />
                      </div>
                    ))}
                  </section>
                ))}
                <SmallPager
                  text={`共 ${selected.length} 套环境专属配置，每页`}
                  unit="套"
                  label="环境专属信息"
                  page={safeSpec}
                  pages={specPages}
                  size={specSize}
                  sizes={[5, 10, 20]}
                  onPage={setSpecPage}
                  onSize={(s) => {
                    setSpecSize(s);
                    setSpecPage(1);
                  }}
                />
              </div>
            )}
          </>
        )}
        <label className="dt-field">
          <span>{notApplicable ? "不适用原因 *" : selected.length < options.length ? "未纳入环境的原因 *" : "范围确认说明（可选）"}</span>
          <textarea
            aria-label="环境范围确认说明"
            rows={3}
            maxLength={2000}
            value={note}
            placeholder={notApplicable ? "说明该客户不受此问题影响的原因" : "例如：本次仅涉及生产集群，测试环境未启用相关功能。"}
            onChange={(e) => {
              changed();
              setNote(e.target.value);
            }}
          />
        </label>
      </fieldset>
    </Modal>
  );
}

/* ---------- 批量安排治理任务 ---------- */

type PlanRow = { key: string; name: string; title: string; task_type: string; assignee: string; customer_name: string; environment: string; due: string; type_fields: Record<string, string> };

export function AssignmentModal({ record, targetKeys: keys, types, onClose, onSaved }: { record: Governance; targetKeys: string[]; types: WorkTaskType[]; onClose: () => void; onSaved: (g: Governance) => void }) {
  const [rows, setRows] = useState<PlanRow[]>(() =>
    record.targets
      .filter((t) => keys.includes(t.key))
      .map((t) => ({
        key: t.key,
        name: t.name,
        title: `${record.title} · ${t.name}`,
        task_type: "",
        assignee: t.owner || record.owner,
        customer_name: t.customer_name,
        environment: t.environment,
        due: toDatetimeLocal(t.due_at || record.due_at),
        type_fields: {},
      })),
  );
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestKey = useRef(newKey());
  const anyUpgrade = rows.some((r) => typeCode(r.task_type, types) === "version_upgrade");
  const versions = useVersions(anyUpgrade);
  const update = (key: string, patch: Partial<PlanRow>) => {
    requestKey.current = newKey();
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  const save = async () => {
    if (busy) return;
    for (const r of rows) {
      if (!r.title.trim() || !r.task_type || !r.assignee.trim() || !r.customer_name.trim() || !r.environment || !toIsoString(r.due)) return setError("请填写每条任务的标题、类型、负责人、客户、环境和截止时间");
      const msg = requiredTypeFieldsError(r.task_type, r.type_fields, typeCode(r.task_type, types));
      if (msg) return setError(msg);
    }
    setBusy(true);
    setError("");
    try {
      const g = await assignPlans(record.id, {
        revision: record.revision,
        request_key: requestKey.current,
        items: rows.map((r) => ({
          target_key: r.key,
          plan: { title: r.title.trim(), description: record.measure, task_type: r.task_type, assignee: r.assignee.trim(), customer_name: r.customer_name.trim(), environment: r.environment, due_at: toIsoString(r.due), type_fields: r.type_fields },
        })),
      });
      onSaved(g);
      onClose();
    } catch (e) {
      setError((e as Error).message || "安排失败");
    } finally {
      setBusy(false);
    }
  };
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const safe = Math.min(page, pages);
  return (
    <Modal
      title={`安排 ${rows.length} 项治理任务`}
      size="4xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? "保存中…" : "创建计划任务"}
          </button>
        </>
      }
    >
      <fieldset className="gv-form" disabled={busy}>
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
        {rows.slice((safe - 1) * size, safe * size).map((r) => {
          const code = typeCode(r.task_type, types);
          return (
            <article key={r.key} className="gv-plan-row">
              <h5>{r.name}</h5>
              <div className="gv-grid4">
                <label className="dt-field gv-span2">
                  <span>任务标题 *</span>
                  <input aria-label={`治理任务标题${r.key}`} value={r.title} onChange={(e) => update(r.key, { title: e.target.value })} />
                </label>
                <label className="dt-field">
                  <span>任务类型 *</span>
                  <select aria-label={`治理任务类型${r.key}`} value={r.task_type} onChange={(e) => update(r.key, { task_type: e.target.value, type_fields: {} })}>
                    <option value="">请选择类型</option>
                    {usableTypes(types).map((t) => (
                      <option key={t.code} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="dt-field">
                  <span>负责人 *</span>
                  <PeopleInput ariaLabel={`治理任务负责人${r.key}`} value={r.assignee} onChange={(v) => update(r.key, { assignee: v })} placeholder="选择或输入负责人" />
                </div>
                <label className="dt-field">
                  <span>客户 *</span>
                  <input
                    aria-label={`治理任务客户${r.key}`}
                    disabled={r.key.startsWith("env:") || r.key.startsWith("customer:")}
                    value={r.customer_name}
                    onChange={(e) => update(r.key, { customer_name: e.target.value })}
                  />
                </label>
                <label className="dt-field">
                  <span>环境 *</span>
                  <select aria-label={`治理任务环境${r.key}`} disabled={r.key.startsWith("env:")} value={r.environment} onChange={(e) => update(r.key, { environment: e.target.value })}>
                    <option value="">请选择环境</option>
                    {ENVIRONMENT_OPTIONS.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label className="dt-field">
                  <span>截止时间 *</span>
                  <input aria-label={`治理任务截止时间${r.key}`} type="datetime-local" value={r.due} onChange={(e) => update(r.key, { due: e.target.value })} />
                </label>
              </div>
              {typeFieldSpecs(code).map((spec) => (
                <div key={spec.key} className="dt-field">
                  <span>
                    {spec.label}
                    {spec.required ? " *" : ""}
                  </span>
                  <TypeField
                    spec={spec}
                    ariaLabel={`${spec.label}${r.key}`}
                    value={r.type_fields[spec.key] || ""}
                    versions={code === "version_upgrade" ? versions : undefined}
                    historical
                    onChange={(v) => update(r.key, { type_fields: { ...r.type_fields, [spec.key]: v } })}
                  />
                </div>
              ))}
            </article>
          );
        })}
        {rows.length > 0 && (
          <SmallPager
            text={`共 ${rows.length} 项计划，每页`}
            unit="项"
            label="计划安排"
            page={safe}
            pages={pages}
            size={size}
            sizes={[5, 10, 20]}
            onPage={setPage}
            onSize={(s) => {
              setSize(s);
              setPage(1);
            }}
          />
        )}
      </fieldset>
    </Modal>
  );
}
