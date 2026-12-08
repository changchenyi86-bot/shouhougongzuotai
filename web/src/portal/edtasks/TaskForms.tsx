// ED运维任务的三张表：编辑任务、新建运维计划任务（可批量）、日常任务填报。字段、必填、草稿、Excel 粘贴都照旧系统
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Copy, Plus, Trash2 } from "lucide-react";
import Modal from "../duty/Modal";
import PeopleInput from "../PeopleInput";
import {
  ENVIRONMENT_OPTIONS,
  PRIORITY_OPTIONS,
  PRODUCT_TYPE_OPTIONS,
  customerOwners,
  fmtDateTime,
  requiredTypeFieldsError,
  todayBJ,
  typeCode,
  typeFieldSpecs,
  usesEDVersions,
  type DailyReportResult,
  type WorkTaskType,
} from "./api";
import { CustomerRemarkHint, EnvironmentField, GovernancePicker, TypeField, useVersions } from "./fields";
import {
  applyReportResult,
  buildPlanBatch,
  buildReportPayload,
  completionTimeForDate,
  completionTimeISO,
  defaultPlanCommon,
  emptyPlanRow,
  emptyReportRow,
  environmentBindingError,
  formatHours,
  isActualHoursValid,
  matchEnvironment,
  parseReportPaste,
  readPref,
  restorePlanDraft,
  restoreReportDraft,
  savePref,
  totalReportHours,
  validatePlanRows,
  validateReportRows,
  versionSelectionError,
  type PlanCommon,
  type PlanRow,
  type ReportCommon,
  type ReportRow,
  type TaskFormValues,
} from "./logic";

export const CUSTOMER_LIST = "et-customers";

const Field = ({ label, children, className = "" }: { label: ReactNode; children: ReactNode; className?: string }) => (
  <label className={`dt-field ${className}`}>
    <span>{label}</span>
    {children}
  </label>
);
const EnvSelect = ({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) => (
  <select aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)}>
    <option value="">请选择环境</option>
    {ENVIRONMENT_OPTIONS.map((v) => (
      <option key={v}>{v}</option>
    ))}
  </select>
);

/* ---------- 编辑ED运维任务 ---------- */

export function EditTaskModal({
  initial,
  completed,
  types,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  initial: TaskFormValues;
  completed: boolean;
  types: WorkTaskType[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (v: TaskFormValues) => void;
}) {
  const [v, setV] = useState<TaskFormValues>(initial);
  const [localError, setLocalError] = useState("");
  const [ownerHint, setOwnerHint] = useState("");
  const ownerEdited = useRef(false);
  const assigneeLocked = completed;
  const set = (patch: Partial<TaskFormValues>) => setV((p) => ({ ...p, ...patch }));

  // 换了客户或产品才按该产品档带出客户环境里的运维负责人，没改就不动已填的
  useEffect(() => {
    const customer = v.customer_name.trim();
    const product = v.product_type;
    if (!customer || !product || assigneeLocked || (customer === initial.customer_name.trim() && product === initial.product_type)) return;
    let stop = false;
    const t = setTimeout(async () => {
      const owners = await customerOwners(customer, product);
      if (stop) return;
      if (!owners) return setOwnerHint(`未找到「${customer}」在 ${product} 下维护的运维负责人，可自行填写`);
      if (ownerEdited.current) return setOwnerHint(`客户推荐负责人：${owners}；已保留你填写的负责人`);
      setV((p) => ({ ...p, assignee: owners }));
      setOwnerHint(`已按 ${product} 带出客户环境运维负责人：${owners}`);
    }, 400);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [v.customer_name, v.product_type, assigneeLocked, initial.customer_name, initial.product_type]);

  const code = typeCode(v.task_type, types);
  const specs = typeFieldSpecs(code);
  const useVer = usesEDVersions(v.product_type, v.task_type, types);
  const versions = useVersions(useVer);
  const retained = usesEDVersions(initial.product_type, initial.task_type, types) ? initial.type_fields : {};
  const bound = Boolean(initial.type_fields.environment_instance_id);
  const onEnv = useCallback((type_fields: Record<string, string>) => setV((p) => ({ ...p, type_fields })), []);

  const submit = () => {
    if (busy) return;
    const fail = (m: string) => setLocalError(m);
    if (!v.title.trim()) return fail("请填写任务标题");
    if (!v.task_type.trim() || v.task_type === "日常任务") return fail("请选择任务类型");
    if (!v.environment.trim()) return fail("请选择任务环境");
    if (!v.customer_name.trim()) return fail("请选择或填写关联客户");
    const fe = requiredTypeFieldsError(v.task_type, v.type_fields, code);
    if (fe) return fail(fe);
    if (useVer) {
      const ve = versionSelectionError(v.type_fields, versions, retained, completed);
      if (ve) return fail(ve);
    }
    if (v.product_type === "ED平台" && bound) {
      const be = environmentBindingError(v.type_fields);
      if (be) return fail(be);
    }
    if (v.due_at && !Number.isFinite(new Date(v.due_at).getTime())) return fail("截止时间格式无效");
    if (!isActualHoursValid(v.actual_hours)) return fail("实际工时应为不小于 0 的数字（留空表示不修改）");
    if (v.due_at !== initial.due_at && !v.due_change_reason?.trim()) return fail("调整截止时间时请填写原因");
    if (completed) {
      if (v.completed_at !== initial.completed_at) {
        const at = completionTimeISO(v.completed_at || "");
        if (!at) return fail("请填写有效的完成日期");
        if (Date.parse(at) > Date.now()) return fail("完成日期不能晚于今天");
      }
      if (v.outcome_note !== initial.outcome_note && !v.outcome_note?.trim()) return fail("请填写具体内容 / 完成结果");
      if (v.customer_complaint && !v.complaint_note?.trim()) return fail("请填写客户投诉说明");
    }
    setLocalError("");
    onSubmit({ ...v, title: v.title.trim() });
  };

  return (
    <Modal
      title="编辑ED运维任务"
      description={completed ? "可更正任务信息、具体内容及完成日期，保存后保留操作记录。" : "标题、任务类型、关联客户与环境必填，其余可稍后补充。"}
      size="3xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "提交中..." : "提交"}
          </button>
        </>
      }
    >
      <div className="et-grid3">
        <Field label="标题 *" className="et-span2">
          <input value={v.title} placeholder="如：XX客户生产环境巡检" onChange={(e) => set({ title: e.target.value })} />
        </Field>
        <Field label="任务类型 *">
          <select aria-label="任务类型" value={v.task_type === "日常任务" ? "" : v.task_type} onChange={(e) => set({ task_type: e.target.value, type_fields: {} })}>
            <option value="">请选择任务类型</option>
            {v.task_type && v.task_type !== "日常任务" && !types.some((t) => t.name === v.task_type) && <option value={v.task_type}>{v.task_type}（历史类型）</option>}
            {types.map((t) => (
              <option key={t.code} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="优先级">
          <select value={v.priority} onChange={(e) => set({ priority: e.target.value })}>
            {PRIORITY_OPTIONS.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </Field>
        <Field label="关联客户 *">
          <input list={CUSTOMER_LIST} value={v.customer_name} placeholder="选择或输入客户名称" onChange={(e) => set({ customer_name: e.target.value })} />
        </Field>
        <div className="dt-field">
          <span>{assigneeLocked ? "负责人（已完成任务不可更改）" : "负责人（留空 = 待认领）"}</span>
          <PeopleInput
            ariaLabel="负责人"
            multiple
            disabled={assigneeLocked}
            value={v.assignee}
            placeholder="选择客户后自动带出该产品档的运维负责人"
            onChange={(assignee) => {
              ownerEdited.current = true;
              set({ assignee });
            }}
          />
          {ownerHint && <span className="dt-foot-hint">{ownerHint}</span>}
        </div>
        <Field label="环境 *">
          <EnvSelect ariaLabel="环境" value={v.environment} onChange={(environment) => set({ environment })} />
        </Field>
        <Field label="产品类型">
          <select value={v.product_type} onChange={(e) => set({ product_type: e.target.value })}>
            {PRODUCT_TYPE_OPTIONS.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </Field>
        <Field label="截止时间">
          <input type="datetime-local" value={v.due_at} onChange={(e) => set({ due_at: e.target.value })} />
        </Field>
        {(!completed || v.due_at !== initial.due_at) && (
          <Field label="截止时间调整原因（修改或清空截止时间时必填）" className="et-span3">
            <input value={v.due_change_reason || ""} placeholder="如：客户调整窗口、外部依赖延期" onChange={(e) => set({ due_change_reason: e.target.value })} />
          </Field>
        )}
        <Field label={completed ? "任务描述（计划内容）" : "描述"} className="et-span3">
          <textarea rows={2} value={v.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <Field label="实际工时（小时，留空 = 不修改）">
          <input type="number" min="0" step="0.5" value={v.actual_hours} placeholder="如 2.5" onChange={(e) => set({ actual_hours: e.target.value })} />
        </Field>
        {completed && (
          <>
            <div className="dt-field et-span2">
              <span>完成日期（北京时间）</span>
              <input
                type="date"
                aria-label="完成日期（北京时间）"
                max={fmtDateTime(new Date().toISOString()).slice(0, 10)}
                value={v.completed_at?.slice(0, 10) || ""}
                onChange={(e) => set({ completed_at: completionTimeForDate(e.target.value, initial.completed_at || "") })}
              />
              <span className="dt-foot-hint">按实际完成日期更正；未修改时保留原记录。</span>
            </div>
            <Field label="具体内容 / 完成结果" className="et-span3">
              <textarea aria-label="具体内容 / 完成结果" rows={3} value={v.outcome_note || ""} onChange={(e) => set({ outcome_note: e.target.value })} />
            </Field>
            <Field label="产出链接" className={v.product_type === "ED平台" ? "" : "et-span3"}>
              <input aria-label="编辑产出链接" value={v.outcome_url || ""} placeholder="https://" onChange={(e) => set({ outcome_url: e.target.value })} />
            </Field>
            {v.product_type === "ED平台" && (
              <div className="et-span2">
                <GovernancePicker
                  value={v.governance_id || 0}
                  customerName={v.customer_name}
                  environment={v.environment}
                  onChange={(governance_id) => {
                    set({ governance_id });
                    setLocalError("");
                  }}
                />
              </div>
            )}
            <div className="et-span3 et-form">
              <label className="dt-check">
                <input
                  type="checkbox"
                  checked={Boolean(v.customer_complaint)}
                  onChange={(e) => set({ customer_complaint: e.target.checked, complaint_note: e.target.checked ? v.complaint_note : "" })}
                />
                存在客户投诉
              </label>
              {v.customer_complaint && (
                <Field label="客户投诉说明 *">
                  <textarea aria-label="编辑客户投诉说明" rows={2} maxLength={4000} value={v.complaint_note || ""} onChange={(e) => set({ complaint_note: e.target.value })} />
                </Field>
              )}
            </div>
          </>
        )}
        {v.product_type === "ED平台" && (
          <div className="et-span3">
            <EnvironmentField
              versioned={useVer}
              active
              customer={v.customer_name}
              environment={v.environment}
              fields={v.type_fields}
              historical={completed}
              locked={completed && useVer && bound}
              autoMatch={bound}
              onChange={onEnv}
            />
          </div>
        )}
        {specs.map((s) => (
          <div key={s.key} className={`dt-field ${s.type === "textarea" ? "et-span3" : ""}`}>
            <span>
              {s.label}
              {s.required ? " *" : ""}
            </span>
            <TypeField
              customerID={Number(v.type_fields.customer_id || 0)}
              spec={s}
              value={v.type_fields[s.key] || ""}
              onChange={(val) => setV((p) => ({ ...p, type_fields: { ...p.type_fields, [s.key]: val } }))}
              historical={completed}
              locked={completed && useVer && Boolean(initial.type_fields[s.key])}
              versions={useVer ? versions : undefined}
              retainedValue={retained[s.key]}
            />
          </div>
        ))}
      </div>
      {(localError || error) && (
        <p role="alert" className="dt-err et-gap-top">
          {localError || error}
        </p>
      )}
    </Modal>
  );
}

/* ---------- 新建运维计划任务 ---------- */

export function PlanBatchModal({
  initialDraft,
  draftKey,
  types,
  customerIDs,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  initialDraft?: { common: PlanCommon; rows: PlanRow[] };
  draftKey: string;
  types: WorkTaskType[];
  customerIDs: Record<string, number>;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (payload: ReturnType<typeof buildPlanBatch>) => Promise<boolean>;
}) {
  const [start] = useState(() => initialDraft || restorePlanDraft(readPref(draftKey, null)));
  const [common, setCommon] = useState<PlanCommon>(start?.common || defaultPlanCommon());
  const [rows, setRows] = useState<PlanRow[]>(start?.rows || [emptyPlanRow()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [localError, setLocalError] = useState("");
  const ownerEdited = useRef(Boolean(start?.common.assignee?.trim()));
  const submitting = useRef(false);
  const kept = useRef(true);
  const versions = useVersions(rows.some((r) => usesEDVersions(common.productType, r.taskType, types)));

  useEffect(() => {
    const customer = common.customer.trim();
    if (!customer || ownerEdited.current) return;
    let stop = false;
    const t = setTimeout(() => {
      void customerOwners(customer, common.productType).then((owners) => {
        if (!stop && !ownerEdited.current && owners) setCommon((c) => ({ ...c, assignee: owners }));
      });
    }, 400);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [common.customer, common.productType]);
  useEffect(() => {
    if (kept.current) savePref(draftKey, { version: 1, common, rows });
  }, [draftKey, common, rows]);

  const update = (key: string, patch: Partial<PlanRow>) => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setErrors((e) => {
      const n = { ...e };
      delete n[key];
      return n;
    });
  };
  const submit = async () => {
    if (busy || submitting.current) return;
    if (!ENVIRONMENT_OPTIONS.includes(common.environment)) return setLocalError("请选择本批任务的环境");
    if (!common.customer.trim()) return setLocalError("请选择或填写本批任务的关联客户");
    const checked = validatePlanRows(rows, common, types);
    if (common.productType === "ED平台")
      for (const r of rows)
        if (!checked[r.key]) {
          const e = (usesEDVersions(common.productType, r.taskType, types) ? versionSelectionError(r.typeFields, versions) : "") || environmentBindingError(r.typeFields);
          if (e) checked[r.key] = e;
        }
    setErrors(checked);
    if (Object.keys(checked).length) return setLocalError("请修正标记的任务后提交，本批次尚未创建。");
    setLocalError("");
    submitting.current = true;
    try {
      if (await onSubmit(buildPlanBatch(common, rows, types))) {
        kept.current = false;
        try {
          localStorage.removeItem(draftKey);
        } catch {
          /* 已建好的任务在列表里，草稿删不掉也不要紧 */
        }
        onClose();
      }
    } finally {
      submitting.current = false;
    }
  };

  return (
    <Modal
      title="新建运维计划任务"
      description="默认填写一条，点击增加任务可批量安排；客户、环境和负责人共用，最多50条。"
      size="4xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <span className="bc-foot-status">{rows.length}/50 条 · 草稿自动保存</span>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            关闭并保留草稿
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void submit()}>
            {busy ? "创建中..." : `创建 ${rows.length} 条计划任务`}
          </button>
        </>
      }
    >
      <div className="et-form">
        {(localError || error) && (
          <p role="alert" className="dt-err">
            {localError || error}
          </p>
        )}
        <fieldset disabled={busy} className="et-form">
          <div className="et-grid3 et-common">
            <Field label="关联客户 *（本批共用）">
              <input list={CUSTOMER_LIST} aria-label="批量任务客户" value={common.customer} placeholder="选择或填写客户" onChange={(e) => setCommon({ ...common, customer: e.target.value })} />
            </Field>
            <Field label="环境 *">
              <EnvSelect ariaLabel="批量任务环境" value={common.environment} onChange={(environment) => setCommon({ ...common, environment })} />
            </Field>
            <div className="dt-field">
              <span>负责人（留空待认领）</span>
              <PeopleInput
                ariaLabel="批量任务负责人"
                multiple
                value={common.assignee}
                placeholder="选择或输入姓名"
                onChange={(assignee) => {
                  ownerEdited.current = true;
                  setCommon({ ...common, assignee });
                }}
              />
            </div>
            <Field label="产品类型">
              <select aria-label="批量任务产品" value={common.productType} onChange={(e) => setCommon({ ...common, productType: e.target.value })}>
                {PRODUCT_TYPE_OPTIONS.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </Field>
            <Field label="优先级">
              <select aria-label="批量任务优先级" value={common.priority} onChange={(e) => setCommon({ ...common, priority: e.target.value })}>
                {PRIORITY_OPTIONS.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </Field>
          </div>
          <CustomerRemarkHint active customerID={customerIDs[common.customer.trim()] || 0} customerName={common.customer.trim()} productType={common.productType} />
          <div className="et-row-tools">
            <button type="button" className="tk-btn" disabled={rows.length >= 50} onClick={() => setRows((rs) => [...rs, emptyPlanRow()])}>
              <Plus size={14} aria-hidden="true" />
              增加任务
            </button>
            <button
              type="button"
              className="dt-link quiet"
              onClick={() => {
                setRows([emptyPlanRow()]);
                setErrors({});
                setLocalError("");
              }}
            >
              清空任务
            </button>
          </div>
          {rows.map((row, i) => (
            <PlanRowCard
              key={row.key}
              row={row}
              index={i}
              common={common}
              types={types}
              versions={versions}
              error={errors[row.key]}
              full={rows.length >= 50}
              onUpdate={update}
              onCopy={() =>
                setRows((rs) => {
                  const n = [...rs];
                  n.splice(i + 1, 0, { ...row, key: emptyPlanRow().key, taskType: "", typeFields: {} });
                  return n;
                })
              }
              onRemove={() => setRows((rs) => (rs.length === 1 ? [emptyPlanRow()] : rs.filter((r) => r.key !== row.key)))}
            />
          ))}
        </fieldset>
      </div>
    </Modal>
  );
}

function RowHead({ title, n, full, onCopy, onRemove }: { title: string; n: number; full: boolean; onCopy: () => void; onRemove: () => void }) {
  return (
    <div className="et-row-head">
      <strong>{title}</strong>
      <div>
        <button type="button" className="et-row-btn" aria-label={`复制${title}`} disabled={full} onClick={onCopy}>
          <Copy size={14} aria-hidden="true" />
          复制
        </button>
        <button type="button" className="et-row-btn danger" aria-label={`删除${title}`} data-n={n} onClick={onRemove}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function PlanRowCard({
  row,
  index,
  common,
  types,
  versions,
  error,
  full,
  onUpdate,
  onCopy,
  onRemove,
}: {
  row: PlanRow;
  index: number;
  common: PlanCommon;
  types: WorkTaskType[];
  versions: ReturnType<typeof useVersions>;
  error?: string;
  full: boolean;
  onUpdate: (key: string, patch: Partial<PlanRow>) => void;
  onCopy: () => void;
  onRemove: () => void;
}) {
  const n = index + 1;
  const useVer = usesEDVersions(common.productType, row.taskType, types);
  const specs = typeFieldSpecs(typeCode(row.taskType, types));
  const onEnv = useCallback((typeFields: Record<string, string>) => onUpdate(row.key, { typeFields }), [onUpdate, row.key]);
  return (
    <section className={`et-row ${error ? "bad" : ""}`}>
      <RowHead title={`任务 ${n}`} n={n} full={full} onCopy={onCopy} onRemove={onRemove} />
      <div className="et-row-body">
        <div className="et-grid4">
          <Field label="标题 *" className="et-span2">
            <input aria-label={`计划任务${n}标题`} value={row.title} onChange={(e) => onUpdate(row.key, { title: e.target.value })} />
          </Field>
          <Field label="任务类型 *">
            <select aria-label={`计划任务${n}类型`} value={row.taskType} onChange={(e) => onUpdate(row.key, { taskType: e.target.value, typeFields: {} })}>
              <option value="">请选择任务类型</option>
              {types.map((t) => (
                <option key={t.code} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="截止时间 *">
            <input required aria-label={`计划任务${n}截止时间`} type="datetime-local" value={row.dueAt} onChange={(e) => onUpdate(row.key, { dueAt: e.target.value })} />
          </Field>
        </div>
        {common.productType === "ED平台" && (
          <EnvironmentField active versioned={useVer} customer={common.customer} environment={common.environment} fields={row.typeFields} ariaLabel={`计划任务${n}具体环境`} onChange={onEnv} />
        )}
        {specs.length > 0 && (
          <div className="bc-grid">
            {specs.map((s) => (
              <div key={s.key} className="dt-field">
                <span>
                  {s.label}
                  {s.required ? " *" : ""}
                </span>
                <TypeField
                  customerID={Number(row.typeFields.customer_id || 0)}
                  spec={s}
                  ariaLabel={`计划任务${n}${s.label}`}
                  value={row.typeFields[s.key] || ""}
                  onChange={(val) => onUpdate(row.key, { typeFields: { ...row.typeFields, [s.key]: val } })}
                  versions={useVer ? versions : undefined}
                />
              </div>
            ))}
          </div>
        )}
        <Field label="任务说明">
          <textarea aria-label={`计划任务${n}说明`} rows={2} value={row.description} onChange={(e) => onUpdate(row.key, { description: e.target.value })} />
        </Field>
        {common.productType === "ED平台" && (
          <GovernancePicker
            value={row.governanceId || 0}
            customerName={common.customer}
            environment={common.environment}
            label={`任务${n}关联运维治理（可选）`}
            onChange={(governanceId) => onUpdate(row.key, { governanceId })}
          />
        )}
        {error && (
          <p role="alert" className="dt-err">
            第 {n} 行：{error}
          </p>
        )}
      </div>
    </section>
  );
}

/* ---------- 日常任务填报 ---------- */

const emptyCommon = (): ReportCommon => ({ completedDate: todayBJ(), productType: "ED平台" });

export function DailyReportModal({
  types,
  assigneeName,
  draftKey,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  types: WorkTaskType[];
  assigneeName: string;
  draftKey: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (payload: ReturnType<typeof buildReportPayload>) => Promise<DailyReportResult | null>;
}) {
  const [start] = useState(() => {
    const draft = restoreReportDraft(readPref(draftKey, null));
    const common = { ...(draft?.common || emptyCommon()), completedDate: todayBJ() };
    const blank = (r: ReportRow) =>
      ![r.title, r.hours, r.taskType, r.customerName, r.environment, r.outcomeNote, r.outcomeUrl].some((x) => x.trim()) && !r.governanceId && !Object.keys(r.typeFields).length;
    return {
      common,
      rows: draft?.rows.map((r) => (blank(r) ? { ...r, completedDate: common.completedDate } : r)) || [emptyReportRow({ completedDate: common.completedDate })],
      notice: draft ? "已恢复上次未提交的草稿" : "",
    };
  });
  const [common, setCommon] = useState<ReportCommon>(start.common);
  const [rows, setRows] = useState<ReportRow[]>(start.rows);
  const [localError, setLocalError] = useState("");
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState(start.notice);
  const [draftNotice, setDraftNotice] = useState("");
  const [paste, setPaste] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const versions = useVersions(rows.some((r) => usesEDVersions(common.productType, r.taskType, types)));
  const typeNames = useMemo(() => types.map((t) => t.name), [types]);
  const today = todayBJ();

  useEffect(() => {
    setDraftNotice(savePref(draftKey, { version: 2, common, rows }) ? "草稿已自动保存到当前浏览器" : "草稿保存失败，请保留本页内容");
  }, [draftKey, common, rows]);

  const updateRow = useCallback((key: string, patch: Partial<ReportRow>) => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setRowErrors((e) => {
      const n = { ...e };
      delete n[key];
      return n;
    });
  }, []);
  const addRow = () =>
    setRows((rs) => (rs.length >= 50 ? rs : [emptyReportRow({ completedDate: common.completedDate, customerName: rs[0]?.customerName, environment: rs[0]?.environment }), ...rs]));
  const importPaste = () => {
    try {
      const imported = parseReportPaste(paste, common.completedDate);
      const keep = rows.filter((r) => r.title.trim() || r.outcomeNote.trim() || r.hours.trim());
      if (!imported.length) throw new Error("请先粘贴至少一行数据");
      if (keep.length + imported.length > 50) throw new Error("单次最多 50 行，请分批粘贴");
      setRows([...keep, ...imported]);
      setLocalError("");
      setPaste("");
      setPasteOpen(false);
      setNotice(`已加入 ${imported.length} 行，请检查内容后提交`);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "粘贴内容无法解析");
    }
  };
  const submit = async () => {
    if (busy) return;
    const errors = validateReportRows(rows, todayBJ(), typeNames);
    if (common.productType === "ED平台")
      for (const r of rows)
        if (!errors[r.key]) {
          const e = (usesEDVersions(common.productType, r.taskType, types) ? versionSelectionError(r.typeFields, versions, {}, true) : "") || environmentBindingError(r.typeFields);
          if (e) errors[r.key] = e;
        }
    setRowErrors(errors);
    if (Object.keys(errors).length) {
      setLocalError(`有 ${Object.keys(errors).length} 行需要修正`);
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('[data-report-error="true"]')?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
      return;
    }
    setLocalError("");
    const sent = rows;
    const result = await onSubmit(buildReportPayload(common, sent.map((r) => (common.productType === "ED平台" ? r : { ...r, governanceId: undefined }))));
    if (!result) return;
    const applied = applyReportResult(sent, result);
    setRows(applied.rows.length ? applied.rows : [emptyReportRow({ completedDate: common.completedDate })]);
    const byKey: Record<string, string> = {};
    for (const item of result.items || []) if (!item.ok && sent[item.row - 1]) byKey[sent[item.row - 1].key] = item.error || "提交失败";
    setRowErrors(byKey);
    setNotice(applied.message);
  };

  return (
    <Modal
      title="日常任务填报"
      description="补录已完成的工作，支持草稿恢复与 Excel 多行粘贴。"
      size="4xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <div className="bc-foot-status">
            <div>
              {rows.length}/50 行 · 合计 {formatHours(totalReportHours(rows))} 小时
            </div>
            <div aria-live="polite">{draftNotice}</div>
          </div>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            关闭并保留草稿
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void submit()}>
            {busy ? "提交中..." : `提交 ${rows.length} 行`}
          </button>
        </>
      }
    >
      <div className="et-form">
        {(localError || error) && (
          <p role="alert" className="dt-err">
            {localError || error}
          </p>
        )}
        {notice && (
          <p role="status" className="dt-small dt-muted">
            {notice}
          </p>
        )}
        <fieldset disabled={busy} className="et-form">
          <div className="et-grid3 et-common">
            <div className="dt-field">
              <span>默认完成日期</span>
              <div className="et-inline-row">
                <input type="date" aria-label="默认完成日期" max={today} value={common.completedDate} onChange={(e) => setCommon({ ...common, completedDate: e.target.value })} />
                <button
                  type="button"
                  className="tk-btn"
                  disabled={!common.completedDate || common.completedDate > today}
                  onClick={() => {
                    setRows((rs) => rs.map((r) => ({ ...r, completedDate: common.completedDate })));
                    setRowErrors((e) => Object.fromEntries(Object.entries(e).filter(([, m]) => !m.includes("完成日期"))));
                  }}
                >
                  应用到全部行
                </button>
              </div>
            </div>
            <Field label="产品类型">
              <select value={common.productType} onChange={(e) => setCommon({ ...common, productType: e.target.value })}>
                {PRODUCT_TYPE_OPTIONS.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </Field>
            <Field label="负责人">
              <input readOnly value={assigneeName} className="et-readonly" />
            </Field>
          </div>
          <div className="et-row-tools">
            <button type="button" className="tk-btn" disabled={rows.length >= 50} onClick={addRow}>
              <Plus size={14} aria-hidden="true" />
              增加一行
            </button>
            <button type="button" className="tk-btn" aria-expanded={pasteOpen} onClick={() => setPasteOpen(!pasteOpen)}>
              粘贴 Excel 数据
            </button>
            <button
              type="button"
              className="dt-link quiet"
              onClick={() => {
                setRows([emptyReportRow({ completedDate: common.completedDate })]);
                setRowErrors({});
                setLocalError("");
                setNotice("草稿已清空");
              }}
            >
              清空草稿
            </button>
          </div>
          {pasteOpen && (
            <div className="et-paste">
              <p className="dt-small dt-muted">
                从 Excel 复制：客户、环境、任务类型、标题、具体内容、工时、产出链接（旧7列）；或在首列增加完成日期（8列）。支持带“完成日期”表头及 YYYY-MM-DD、YYYY/M/D
                日期；未提供日期列沿用默认日期，明确空或非法日期需修正。任务类型未填写或已删除时，须逐行手动选择。
              </p>
              <textarea aria-label="Excel粘贴内容" rows={4} value={paste} placeholder="在这里粘贴多行数据" onChange={(e) => setPaste(e.target.value)} />
              <button type="button" className="tk-btn" onClick={importPaste}>
                加入填报
              </button>
            </div>
          )}
          {rows.map((row, i) => (
            <ReportRowCard
              key={row.key}
              row={row}
              index={i}
              productType={common.productType}
              types={types}
              versions={versions}
              today={today}
              error={rowErrors[row.key]}
              full={rows.length >= 50}
              onUpdate={updateRow}
              onCopy={() =>
                setRows((rs) => {
                  if (rs.length >= 50) return rs;
                  const n = [...rs];
                  n.splice(i + 1, 0, { ...rs[i], taskType: "", key: emptyReportRow().key, typeFields: {} });
                  return n;
                })
              }
              onRemove={() => setRows((rs) => (rs.length === 1 ? [emptyReportRow({ completedDate: common.completedDate })] : rs.filter((r) => r.key !== row.key)))}
            />
          ))}
        </fieldset>
      </div>
    </Modal>
  );
}

function ReportRowCard({
  row,
  index,
  productType,
  types,
  versions,
  today,
  error,
  full,
  onUpdate,
  onCopy,
  onRemove,
}: {
  row: ReportRow;
  index: number;
  productType: string;
  types: WorkTaskType[];
  versions: ReturnType<typeof useVersions>;
  today: string;
  error?: string;
  full: boolean;
  onUpdate: (key: string, patch: Partial<ReportRow>) => void;
  onCopy: () => void;
  onRemove: () => void;
}) {
  const n = index + 1;
  const useVer = usesEDVersions(productType, row.taskType, types);
  const specs = typeFieldSpecs(typeCode(row.taskType, types));
  const onEnv = useCallback((typeFields: Record<string, string>) => onUpdate(row.key, { typeFields }), [onUpdate, row.key]);
  const set = (patch: Partial<ReportRow>) => onUpdate(row.key, patch);
  return (
    <section className={`et-row ${error ? "bad" : ""}`} data-report-error={Boolean(error)}>
      <RowHead title={`第 ${n} 行`} n={n} full={full} onCopy={onCopy} onRemove={onRemove} />
      <div className="et-row-body">
        <div className="et-grid4">
          <Field label="完成日期 *">
            <input type="date" aria-label={`第${n}行完成日期`} max={today} value={row.completedDate} onChange={(e) => set({ completedDate: e.target.value })} />
          </Field>
          <Field label="客户 *">
            <input list={CUSTOMER_LIST} aria-label={`第${n}行客户`} value={row.customerName} placeholder="选择或填写客户" onChange={(e) => set({ customerName: e.target.value })} />
          </Field>
          <Field label="环境 *">
            <EnvSelect ariaLabel={`第${n}行环境`} value={matchEnvironment(row.environment)} onChange={(environment) => set({ environment })} />
          </Field>
          <Field label="任务类型 *">
            <select aria-label={`第${n}行任务类型`} value={types.some((t) => t.name === row.taskType) ? row.taskType : ""} onChange={(e) => set({ taskType: e.target.value, typeFields: {} })}>
              <option value="">请选择任务类型</option>
              {types.map((t) => (
                <option key={t.code} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="标题 *">
          <input aria-label={`第${n}行标题`} value={row.title} placeholder="简要描述本次完成的事项" onChange={(e) => set({ title: e.target.value })} />
        </Field>
        {productType === "ED平台" && (
          <EnvironmentField active versioned={useVer} customer={row.customerName} environment={row.environment} fields={row.typeFields} historical ariaLabel={`第${n}行具体环境`} onChange={onEnv} />
        )}
        {specs.length > 0 && (
          <div className="bc-grid">
            {specs.map((s) => (
              <div key={s.key} className="dt-field">
                <span>
                  {s.label}
                  {s.required ? " *" : ""}
                </span>
                <TypeField
                  customerID={Number(row.typeFields.customer_id || 0)}
                  spec={s}
                  ariaLabel={`第${n}行${s.label}`}
                  value={row.typeFields[s.key] || ""}
                  onChange={(val) => set({ typeFields: { ...row.typeFields, [s.key]: val } })}
                  versions={useVer ? versions : undefined}
                  historical
                />
              </div>
            ))}
          </div>
        )}
        <Field label="具体内容 *">
          <textarea aria-label={`第${n}行具体内容`} rows={3} value={row.outcomeNote} placeholder="记录处理过程、沟通结论或交付结果" onChange={(e) => set({ outcomeNote: e.target.value })} />
        </Field>
        <div className="et-grid4">
          <Field label="工时（小时）*">
            <input aria-label={`第${n}行工时`} inputMode="decimal" value={row.hours} placeholder="如 1.5" onChange={(e) => set({ hours: e.target.value })} />
          </Field>
          <Field label="产出链接" className="et-span3">
            <input aria-label={`第${n}行产出链接`} value={row.outcomeUrl} placeholder="https://" onChange={(e) => set({ outcomeUrl: e.target.value })} />
          </Field>
        </div>
        {productType === "ED平台" && (
          <GovernancePicker
            value={row.governanceId || 0}
            customerName={row.customerName}
            environment={row.environment}
            label={`第${n}行关联运维治理（可选）`}
            onChange={(governanceId) => set({ governanceId })}
          />
        )}
        {error && (
          <p role="alert" className="dt-err">
            第 {n} 行：{error}
          </p>
        )}
      </div>
    </section>
  );
}
