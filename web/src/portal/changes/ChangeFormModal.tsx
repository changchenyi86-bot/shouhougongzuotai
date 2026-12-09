// 新建、编辑 BI 运维任务：字段、必填、环境选择、历史版本推荐、排期冲突检查、草稿都照旧系统
import { useEffect, useMemo, useRef, useState } from "react";
import Modal from "../duty/Modal";
import PeopleInput from "../PeopleInput";
import { envLabel, instanceLabel, listCustomers, normProduct, productDocs, safeURL, type ProductSummary } from "../customers/api";
import { ReloadHint } from "./ChangeDialogs";
import {
  PROGRESS_OPTIONS,
  RISK_LABELS,
  biChangeEnvironment,
  buildChangeBody,
  displayTime,
  schedulingConflicts,
  validateChangeForm,
  type Change,
  type ChangeForm,
} from "./api";

type Env = ProductSummary;
type Candidate = { id: number; customer_env_id: number; business_line?: string; name: string; environment_type: string };

/** 这家客户 BI 产品下、指定环境类型、没归档的具体环境 */
function candidatesOf(envs: Env[], environment: string): Candidate[] {
  const found = new Map<number, Candidate>();
  for (const env of envs)
    for (const i of env.workspace?.instances ?? [])
      if (!i.archived && envLabel(i.environment_type) === environment) found.set(i.id, { ...i, customer_env_id: env.id });
  return [...found.values()];
}

export default function ChangeFormModal({
  initial,
  editingID,
  draftKey,
  customers,
  records,
  scheduleError,
  submitting,
  error,
  onReload,
  onClose,
  onSubmit,
}: {
  initial: ChangeForm;
  editingID: number | null;
  draftKey: string;
  customers: { id: number; name: string }[];
  records: Change[];
  scheduleError: string;
  submitting: boolean;
  error: string;
  onReload?: () => void;
  onClose: () => void;
  onSubmit: (body: ReturnType<typeof buildChangeBody>) => void;
}) {
  const [form, setForm] = useState(initial);
  const [localError, setLocalError] = useState("");
  const [envs, setEnvs] = useState<Env[]>([]);
  const [envError, setEnvError] = useState("");
  const [envRefresh, setEnvRefresh] = useState(0);
  const [acknowledged, setAcknowledged] = useState(false);
  const [draftFailed, setDraftFailed] = useState(false);
  const ownerEdited = useRef(false),
    versionEdited = useRef(false);
  const patch = (p: Partial<ChangeForm>) => setForm((prev) => ({ ...prev, ...p }));
  // 保存时报错，把提示滚到眼前
  const alertRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (localError || error) alertRef.current?.scrollIntoView({ block: "nearest" });
  }, [localError, error]);

  // 重新载入最新记录时换成新内容
  useEffect(() => {
    setForm(initial);
    setLocalError("");
    setAcknowledged(false);
    ownerEdited.current = false;
    versionEdited.current = false;
  }, [initial]);

  // 新建时边填边存草稿
  useEffect(() => {
    if (editingID) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ version: 1, form, savedAt: new Date().toISOString() }));
      setDraftFailed(false);
    } catch {
      setDraftFailed(true);
    }
  }, [form, editingID, draftKey]);

  // 选了客户就读这家客户的 BI 环境
  useEffect(() => {
    let cancelled = false;
    setEnvs([]);
    setEnvError("");
    const name = form.customer_name.trim();
    if (!name) return;
    const timer = setTimeout(async () => {
      try {
        const d = await listCustomers({ customer_name: name, product_type: "有数BI" }, 1, 100);
        const list = (d?.items ?? [])
          .filter((row) => row.customer_name === name)
          .flatMap((row) => (row.details ?? []).filter((x) => normProduct(x.product_type) === "有数BI"));
        if (!cancelled) setEnvs(list);
      } catch {
        if (!cancelled) setEnvError("客户具体环境读取失败，请重试后选择业务线及环境。");
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [form.customer_name, envRefresh]);

  const candidates = useMemo(() => candidatesOf(envs, form.environment), [envs, form.environment]);
  const selected = candidates.find((c) => c.id === form.environment_instance_id);
  // 只有一套对应环境时自动选上
  useEffect(() => {
    const c = selected || (!form.environment_instance_id && candidates.length === 1 ? candidates[0] : undefined);
    if (
      c &&
      (form.environment_instance_id !== c.id || form.business_line !== (c.business_line || "") || form.environment_name !== c.name || form.customer_env_id !== c.customer_env_id)
    )
      patch({ environment_instance_id: c.id, customer_env_id: c.customer_env_id, business_line: c.business_line || "", environment_name: c.name });
  }, [selected, candidates, form.environment_instance_id, form.business_line, form.environment_name, form.customer_env_id]);

  const docs = useMemo(() => envs.flatMap((e) => productDocs(e.env_address, e.documents).map((d) => safeURL(d.url)).filter(Boolean)), [envs]);

  // 同一客户、同一套环境最近一次登记或核实的版本
  const suggested = useMemo(
    () =>
      records
        .filter(
          (r) =>
            r.customer_name === form.customer_name.trim() &&
            !!biChangeEnvironment(form.environment) &&
            biChangeEnvironment(r.environment || "") === biChangeEnvironment(form.environment) &&
            r.system_name === form.system_name &&
            (form.environment_instance_id
              ? r.environment_instance_id === form.environment_instance_id || (!r.environment_instance_id && !form.business_line && candidates.length === 1)
              : !r.environment_instance_id && (r.business_line || "") === (form.business_line || "")),
        )
        .sort(
          (a, b) =>
            Date.parse(b.version_confirmed_at || b.actual_end_time || b.updated_at || "") - Date.parse(a.version_confirmed_at || a.actual_end_time || a.updated_at || ""),
        )[0],
    [records, form.customer_name, form.environment, form.system_name, form.environment_instance_id, form.business_line, candidates.length],
  );
  const suggestedVersion = suggested?.confirmed_version || (suggested?.status === "completed" ? suggested.target_version : suggested?.current_version) || "";
  useEffect(() => {
    if (suggestedVersion && !versionEdited.current) setForm((prev) => (prev.current_version.trim() ? prev : { ...prev, current_version: suggestedVersion }));
  }, [suggestedVersion, form.customer_name, form.environment]);

  const conflicts = useMemo(() => schedulingConflicts(form, records, editingID || undefined), [form, records, editingID]);
  useEffect(() => {
    setAcknowledged(false);
  }, [form.customer_name, form.environment, form.environment_instance_id, form.system_name, form.executors, form.plan_start_time, form.plan_end_time]);

  const field = (key: keyof ChangeForm, label: string, opts: { type?: string; required?: boolean; textarea?: boolean; placeholder?: string } = {}) => (
    <label className={`dt-field ${opts.textarea ? "bc-span2" : ""}`}>
      <span>
        {label}
        {opts.required ? " *" : ""}
      </span>
      {opts.textarea ? (
        <textarea rows={3} value={String(form[key])} placeholder={opts.placeholder} onChange={(e) => patch({ [key]: e.target.value })} />
      ) : (
        <input
          type={opts.type || "text"}
          value={String(form[key])}
          placeholder={opts.placeholder}
          onChange={(e) => {
            if (key === "current_version") versionEdited.current = true;
            patch({ [key]: e.target.value });
          }}
        />
      )}
    </label>
  );

  const submit = () => {
    if (submitting) return;
    const err = validateChangeForm(form);
    if (err) return setLocalError(err);
    if (conflicts.length && !acknowledged) return setLocalError("存在排期冲突，请确认后再保存");
    setLocalError("");
    onSubmit(buildChangeBody(form, customers));
  };

  return (
    <Modal
      title={editingID ? "编辑BI运维任务" : "新建BI运维任务"}
      description="明确选择生产、测试或灾备环境。已完成或人工确认的版本将同步到对应的客户环境。"
      size="4xl"
      busy={submitting}
      onClose={onClose}
      footer={
        <>
          <span role="status" className="bc-foot-status">
            {!editingID ? (draftFailed ? "草稿保存失败，请勿关闭页面" : "草稿自动保存到当前浏览器") : "保存后记录修改人和修改内容"}
          </span>
          <button type="button" className="tk-btn" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={submitting} onClick={submit}>
            {submitting ? "保存中…" : "保存记录"}
          </button>
        </>
      }
    >
      {(localError || error) && (
        <p ref={alertRef} role="alert" className="dt-err bc-gap">
          {localError || error}
        </p>
      )}
      <ReloadHint onReload={onReload} kept />
      <fieldset disabled={submitting} className="bc-form">
        <section className="bc-grid" aria-label="变更信息">
          <label className="dt-field">
            <span>客户名称 *</span>
            <input
              type="text"
              list="bc-customers"
              aria-label="客户名称"
              placeholder="搜索或选择客户"
              value={form.customer_name}
              onChange={(e) => {
                const v = e.target.value;
                setForm((prev) =>
                  v.trim() === prev.customer_name.trim()
                    ? { ...prev, customer_name: v }
                    : {
                        ...prev,
                        customer_id: 0,
                        customer_name: v,
                        environment: "",
                        customer_env_id: 0,
                        environment_instance_id: 0,
                        environment_name: "",
                        business_line: "",
                        current_version: !editingID && !versionEdited.current ? "" : prev.current_version,
                      },
                );
              }}
            />
            <datalist id="bc-customers">
              {customers.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>
          </label>
          <label className="dt-field">
            <span>环境类型 *</span>
            <select
              aria-label="BI运维任务环境类型"
              value={biChangeEnvironment(form.environment)}
              onChange={(e) => {
                const v = e.target.value;
                const owner = envs[0]?.ops_support;
                setLocalError("");
                setForm((prev) => ({
                  ...prev,
                  environment: v,
                  customer_env_id: 0,
                  environment_instance_id: 0,
                  environment_name: "",
                  business_line: "",
                  current_version: !editingID && !versionEdited.current ? "" : prev.current_version,
                  executors: !ownerEdited.current && !prev.executors.trim() && owner ? owner : prev.executors,
                }));
              }}
            >
              <option value="">请选择生产、测试或灾备环境</option>
              <option value="生产环境">生产环境</option>
              <option value="测试环境">测试环境</option>
              <option value="灾备环境">灾备环境</option>
            </select>
            {form.environment && !biChangeEnvironment(form.environment) && <span className="dt-amber">原登记：{form.environment}；请明确选择环境类型后保存。</span>}
            {docs.length > 0 && (
              <span className="bc-doc-links">
                {docs.map((url, i) => (
                  <a key={url} href={url} target="_blank" rel="noreferrer">
                    BI 环境文档{docs.length > 1 ? ` ${i + 1}` : ""} ↗
                  </a>
                ))}
              </span>
            )}
          </label>
          {form.customer_name.trim() && form.environment && (
            <label className="dt-field bc-span2 bc-env-box">
              <span>具体环境{candidates.length > 1 ? " *" : ""}</span>
              <select
                aria-label="BI运维任务具体环境"
                value={form.environment_instance_id || ""}
                onChange={(e) => {
                  const c = candidates.find((x) => x.id === Number(e.target.value));
                  patch(
                    c
                      ? { environment_instance_id: c.id, customer_env_id: c.customer_env_id, business_line: c.business_line || "", environment_name: c.name }
                      : { environment_instance_id: 0, customer_env_id: 0, business_line: "", environment_name: "" },
                  );
                }}
              >
                <option value="">{candidates.length ? "请选择业务线及具体环境" : "尚无对应环境，先保留环境类型"}</option>
                {!selected && form.environment_instance_id > 0 && (
                  <option value={form.environment_instance_id} disabled>
                    已绑定：{[form.business_line, form.environment_name].filter(Boolean).join(" · ") || `环境 #${form.environment_instance_id}`}
                  </option>
                )}
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {instanceLabel(c)} · #{c.id}
                  </option>
                ))}
              </select>
              <span className="dt-foot-hint">
                {selected ? `业务线：${selected.business_line || "未填写"}；版本只关联到这套环境。` : "多套同类型环境需要明确选择；业务线在客户环境资料中维护，可留空。"}
              </span>
            </label>
          )}
          {field("title", "标题", { placeholder: "留空按客户生成" })}
          {field("system_name", "系统 / 项目")}
          {field("current_version", "当前版本", { required: true })}
          {field("target_version", "目标版本", { required: true })}
          {(suggestedVersion || envError) && (
            <p className="bc-span2 bc-hint-row">
              {envError || `环境历史登记版本：${suggestedVersion}（${suggested?.confirmed_version ? "已核实" : "记录推定"}）`}
              {envError && (
                <button type="button" className="dt-link" onClick={() => setEnvRefresh((n) => n + 1)}>
                  重试环境
                </button>
              )}
              {suggestedVersion && (
                <button
                  type="button"
                  className="dt-link"
                  onClick={() => {
                    versionEdited.current = true;
                    patch({ current_version: suggestedVersion });
                  }}
                >
                  使用该版本
                </button>
              )}
            </p>
          )}
          {field("plan_start_time", "计划开始", { type: "datetime-local", required: true })}
          {field("plan_end_time", "计划结束", { type: "datetime-local", required: true })}
          {field("time_note", "时间说明", { placeholder: "如：客户确认的维护窗口" })}
          <label className="dt-field">
            <span>进度</span>
            <select value={form.progress} onChange={(e) => patch({ progress: e.target.value })}>
              {PROGRESS_OPTIONS.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <div className="dt-field">
            <span>执行人</span>
            <PeopleInput
              multiple
              ariaLabel="执行人"
              value={form.executors}
              placeholder="多人用顿号或逗号分隔"
              onChange={(v) => {
                ownerEdited.current = true;
                patch({ executors: v });
              }}
            />
          </div>
          <label className="dt-field">
            <span>脚本升级</span>
            <select value={form.script_upgrade} onChange={(e) => patch({ script_upgrade: e.target.value })}>
              <option>否</option>
              <option>是</option>
            </select>
          </label>
          {field("detail", "变更内容", { required: true, textarea: true })}
          {field("change_background", "变更背景", { textarea: true })}
          {field("attention_items", "注意事项", { textarea: true })}
          {field("remark", "备注", { textarea: true })}
        </section>
        <section className="bc-grid bc-risk" aria-label="风险与执行方案">
          <h4 className="bc-span2">风险与执行方案</h4>
          <label className="dt-field">
            <span>风险等级 *</span>
            <select value={form.risk_level} onChange={(e) => patch({ risk_level: e.target.value })}>
              {Object.entries(RISK_LABELS).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {field("impact_scope", "影响范围")}
          {field("risk_assessment", "风险评估", { textarea: true })}
          {field("risk_points", "风险点", { textarea: true })}
          {field("risk_control", "风险控制措施", { required: form.risk_level === "high", textarea: true })}
          {field("execute_steps", "执行步骤", { required: true, textarea: true })}
          {field("rollback_condition", "回滚条件", { required: true, textarea: true })}
          {field("rollback_plan", "回滚方案", { required: true, textarea: true })}
          {field("verify_method", "验证方法", { required: true, textarea: true })}
        </section>
        <section aria-label="排期冲突检查" className={`bc-conflicts ${conflicts.length ? "warn" : ""}`}>
          <h4>排期冲突检查</h4>
          {scheduleError ? (
            <p role="alert" className="dt-amber">
              {scheduleError}
            </p>
          ) : conflicts.length ? (
            <>
              <ul>
                {conflicts.map(({ record, sameEnvironment, sharedOwners }) => (
                  <li key={record.id}>
                    {record.customer_name} · {record.change_id}
                    <small>
                      {displayTime(record.plan_start_time)} 至 {displayTime(record.plan_end_time)} · {sameEnvironment ? "同一环境 " : ""}
                      {sharedOwners.length ? "执行人重叠：" + sharedOwners.join("、") : ""}
                    </small>
                  </li>
                ))}
              </ul>
              <label className="dt-check top">
                <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
                我已确认以上冲突，仍需记录此次变更
              </label>
            </>
          ) : (
            <p>{form.plan_start_time && form.plan_end_time ? "当前记录中未发现环境或执行人排期重叠。" : "选择计划窗口后检查环境和执行人冲突。"}</p>
          )}
        </section>
      </fieldset>
    </Modal>
  );
}
