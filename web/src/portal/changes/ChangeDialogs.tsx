// BI 运维任务的详情、更新进度、核实环境版本三个弹窗，字段和校验照旧系统
import { useState } from "react";
import Modal from "../duty/Modal";
import {
  FIELD_LABELS,
  PROGRESS_OPTIONS,
  RISK_LABELS,
  datetimeISO,
  datetimeInput,
  displayTime,
  isScriptUpgrade,
  type Change,
} from "./api";

export function ProgressTag({ progress }: { progress?: string }) {
  const tone = progress === "已完成" ? "done" : progress === "回滚" ? "danger" : progress === "暂停" ? "paused" : "doing";
  return <span className={`bc-tag ${tone}`}>{progress || "准备中"}</span>;
}

export const envText = (r: Pick<Change, "business_line" | "environment" | "environment_name">) =>
  [r.business_line, r.environment, r.environment_name !== r.environment ? r.environment_name : ""].filter(Boolean).join(" · ") || "环境未标注";

function ReloadHint({ onReload, kept }: { onReload?: () => void; kept?: boolean }) {
  if (!onReload) return null;
  return (
    <p className="bc-reload">
      {kept ? "当前输入已保留。重新载入会替换为最新内容。" : "重新载入将使用最新内容。"}
      <button type="button" className="dt-link" onClick={onReload}>
        重新载入最新记录
      </button>
    </p>
  );
}

export function ChangeDetail({
  record,
  loading,
  error,
  canEdit,
  canCreate,
  onClose,
  onProgress,
  onEdit,
  onCopy,
  onConfirm,
}: {
  record: Change;
  loading: boolean;
  error: string;
  canEdit: boolean;
  canCreate: boolean;
  onClose: () => void;
  onProgress: (r: Change) => void;
  onEdit: (r: Change) => void;
  onCopy: (r: Change) => void;
  onConfirm: (r: Change) => void;
}) {
  const logs = (record.progress_logs || []).slice().reverse();
  return (
    <Modal
      title={record.customer_name || record.title || "BI运维任务详情"}
      description={record.change_id}
      size="3xl"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={loading || !canCreate} onClick={() => onCopy(record)}>
            复制记录
          </button>
          {canEdit && (
            <button type="button" className="tk-btn" disabled={loading} onClick={() => onEdit(record)}>
              编辑
            </button>
          )}
          <button type="button" className="tk-btn" disabled={loading || !record.can_update} onClick={() => onConfirm(record)}>
            核实环境版本
          </button>
          <button type="button" className="tk-btn primary" disabled={loading || !record.can_update} onClick={() => onProgress(record)}>
            更新进度
          </button>
        </>
      }
    >
      {error && (
        <p role="alert" className="dt-err bc-gap">
          {error}
        </p>
      )}
      {loading && (
        <p role="status" className="dt-foot-hint bc-gap">
          正在读取最新记录…
        </p>
      )}
      <div className="bc-detail">
        <div className="bc-detail-tags">
          <ProgressTag progress={record.progress} />
          <span>{RISK_LABELS[record.risk_level] || record.risk_level}</span>
          <span>{envText(record)}</span>
        </div>
        <h4 className="bc-detail-title">{record.title}</h4>
        <dl className="bc-kv">
          {(
            [
              ["版本", `${record.current_version || "-"} → ${record.target_version || "-"}`],
              ["系统", record.system_name],
              ["计划开始", displayTime(record.plan_start_time)],
              ["计划结束", displayTime(record.plan_end_time)],
              ["实际开始", displayTime(record.actual_start_time)],
              ["实际完成", displayTime(record.actual_end_time)],
              ["执行人", (record.executors || []).join("、")],
              ["申请人", record.applicant_name],
              ["时间说明", record.time_note],
              ["验证结论", record.verify_result],
            ] as [string, string | null | undefined][]
          ).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value || "未登记"}</dd>
            </div>
          ))}
        </dl>
        {record.confirmed_version && (
          <section className="bc-confirmed">
            <strong>已核实环境版本：{record.confirmed_version}</strong>
            <p>
              {record.version_confirmed_by} · {displayTime(record.version_confirmed_at)}
            </p>
            <p className="dt-pre">{record.version_confirmation_note}</p>
          </section>
        )}
        <dl className="bc-blocks">
          {(
            [
              ["变更内容", record.detail],
              ["变更背景", record.change_background || record.issue],
              ["影响范围", record.impact_scope],
              ["风险控制", record.risk_control],
              ["执行步骤", record.execute_steps],
              ["回滚条件", record.rollback_condition],
              ["回滚方案", record.rollback_plan],
              ["验证方法", record.verify_method],
              ["注意事项", record.attention_items],
              ["备注", record.remark || record.background],
            ] as [string, string | null | undefined][]
          ).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value || "未登记"}</dd>
            </div>
          ))}
        </dl>
        <section className="bc-logs">
          <h4>修改与进度记录</h4>
          {!logs.length && <p className="dt-foot-hint">暂无更新记录</p>}
          {logs.map((log, i) => (
            <article key={i} className="bc-log">
              <div className="bc-log-top">
                <time>{displayTime(log.at)}</time>
                <span>{log.operator || "更新人未登记"}</span>
              </div>
              <p>
                {log.action === "edit"
                  ? "修改记录"
                  : log.action === "version_confirmation"
                    ? "核实版本"
                    : `${log.from_progress || "未填写"} → ${log.to_progress || "未填写"}`}
              </p>
              {Object.entries(log.changed_fields || {}).map(([k, c]) => (
                <p key={k} className="bc-log-field">
                  {FIELD_LABELS[k] || k}：{c.before || "空"} → {c.after || "空"}
                </p>
              ))}
              {log.note && <p className="dt-pre">{log.note}</p>}
              {!log.changed_fields && log.attention_items && <p>{log.attention_items}</p>}
            </article>
          ))}
        </section>
      </div>
    </Modal>
  );
}

export function ProgressDialog({
  record,
  busy,
  error,
  onReload,
  onClose,
  onSubmit,
}: {
  record: Change;
  busy: boolean;
  error: string;
  onReload?: () => void;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [f, setF] = useState(() => ({
    progress: record.progress || "准备中",
    current_version: record.current_version || "",
    target_version: record.target_version || "",
    plan_start_time: datetimeInput(record.plan_start_time),
    plan_end_time: datetimeInput(record.plan_end_time),
    issue: record.change_background || record.issue || "",
    attention_items: record.attention_items || "",
    time_note: record.time_note || "",
    script_upgrade: isScriptUpgrade(record.script_upgrade) ? "是" : "否",
    note: "",
  }));
  const [localError, setLocalError] = useState("");
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));
  const submit = () => {
    if (busy) return;
    if (!f.current_version.trim() || !f.target_version.trim()) return setLocalError("当前版本和目标版本必填");
    const start = datetimeISO(f.plan_start_time),
      end = datetimeISO(f.plan_end_time);
    if (!start || !end) return setLocalError("请选择有效的计划开始和结束时间");
    if (end <= start) return setLocalError("计划结束时间必须晚于开始时间");
    if (["暂停", "回滚", "待验证", "已完成"].includes(f.progress) && !f.note.trim()) return setLocalError("请填写处理结果、原因或验证结论");
    setLocalError("");
    onSubmit({
      ...f,
      plan_start_time: start,
      plan_end_time: end,
      revision: record.revision,
      clear_fields: [...(!f.attention_items.trim() ? ["attention_items"] : []), ...(!f.time_note.trim() ? ["time_note"] : [])],
    });
  };
  return (
    <Modal
      title="更新BI运维任务进度"
      description={record.customer_name}
      size="2xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "保存中…" : "保存进度"}
          </button>
        </>
      }
    >
      {(localError || error) && (
        <p role="alert" className="dt-err bc-gap">
          {localError || error}
        </p>
      )}
      <ReloadHint onReload={onReload} />
      <fieldset disabled={busy} className="bc-grid">
        <label className="dt-field">
          <span>进度</span>
          <select value={f.progress} onChange={(e) => set("progress", e.target.value)}>
            {PROGRESS_OPTIONS.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label className="dt-field">
          <span>脚本升级</span>
          <select value={f.script_upgrade} onChange={(e) => set("script_upgrade", e.target.value)}>
            <option>否</option>
            <option>是</option>
          </select>
        </label>
        {(
          [
            ["current_version", "当前版本 *", "text"],
            ["target_version", "目标版本 *", "text"],
            ["plan_start_time", "计划开始 *", "datetime-local"],
            ["plan_end_time", "计划结束 *", "datetime-local"],
            ["time_note", "时间说明", "text"],
          ] as const
        ).map(([k, label, type]) => (
          <label key={k} className="dt-field">
            <span>{label}</span>
            <input type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} />
          </label>
        ))}
        {(
          [
            ["issue", "变更背景"],
            ["attention_items", "注意事项"],
            ["note", "处理说明 / 原因 / 验证结论"],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className="dt-field bc-span2">
            <span>{label}</span>
            <textarea rows={3} value={f[k]} onChange={(e) => set(k, e.target.value)} />
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}

export function VersionDialog({
  record,
  busy,
  error,
  onReload,
  onClose,
  onSubmit,
}: {
  record: Change;
  busy: boolean;
  error: string;
  onReload?: () => void;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [version, setVersion] = useState(
    () => record.confirmed_version || (record.status === "completed" ? record.target_version : record.current_version) || "",
  );
  const [note, setNote] = useState("");
  const [localError, setLocalError] = useState("");
  const submit = () => {
    if (busy) return;
    if (!version.trim() || !note.trim()) return setLocalError("请填写实际版本和核实依据");
    onSubmit({ revision: record.revision, version: version.trim(), note: note.trim() });
  };
  return (
    <Modal
      title="核实客户环境版本"
      description={`${record.customer_name || ""} · ${record.environment || "环境未标注"}`}
      size="lg"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "保存中…" : "确认版本"}
          </button>
        </>
      }
    >
      {(localError || error) && (
        <p role="alert" className="dt-err bc-gap">
          {localError || error}
        </p>
      )}
      <ReloadHint onReload={onReload} />
      <fieldset disabled={busy} className="bc-stack">
        <label className="dt-field">
          <span>实际版本 *</span>
          <input type="text" value={version} onChange={(e) => setVersion(e.target.value)} />
        </label>
        <label className="dt-field">
          <span>核实依据 *</span>
          <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：登录环境查看版本页，客户确认，或提供核实记录链接" />
        </label>
        <p className="dt-foot-hint">记录核实人、时间和依据，作为版本台账的证据。变更版本、环境或进度后会重新要求核实。</p>
      </fieldset>
    </Modal>
  );
}

export { ReloadHint };
