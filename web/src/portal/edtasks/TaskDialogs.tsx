// ED运维任务的详情、操作按钮、完成、阻塞、转派、删除：内容和校验照旧系统
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MoreVertical } from "lucide-react";
import Modal from "../duty/Modal";
import PeopleInput from "../PeopleInput";
import {
  ACTION_LABELS,
  SOURCE_DAILY_REPORT,
  STATUS_LABELS,
  completionText,
  deadlineText,
  fmtDateTimeWeek,
  isKnownType,
  isOverdue,
  sourceLabel,
  sourceOf,
  typeCode,
  typeFieldSpecs,
  usesEDVersions,
  type CompletionPayload,
  type EDVersionChange,
  type WorkTask,
  type WorkTaskLog,
  type WorkTaskType,
} from "./api";
import { EdLink, GovernancePicker, UpgradeCompletionFields } from "./fields";
import { PRIMARY_ACTIONS, governanceURL, improvementSourceLabel, improvementSourceURL, type ActionKey, type RowAction } from "./logic";

/* ---------- 状态标签 ---------- */

export function StatusTag({ status }: { status: string }) {
  return <span className={`et-status ${status}`}>{STATUS_LABELS[status] || status}</span>;
}

/* ---------- 操作：主按钮 + 「更多」菜单 ---------- */

const MENU_WIDTH = 112;
function MoreMenu({ actions, disabled, onSelect }: { actions: RowAction[]; disabled: boolean; onSelect: (k: ActionKey) => void }) {
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setPos(null), []);
  const count = actions.length;
  // 表格在横向滚动的容器里，菜单挂到页面最外层，免得把表格撑出滚动条
  const place = useCallback(() => {
    const r = wrap.current?.getBoundingClientRect();
    if (!r || r.bottom < 0 || r.top > window.innerHeight) return null;
    const up = r.bottom + 40 * count + 12 > window.innerHeight;
    return { top: up ? r.top - 4 : r.bottom + 4, left: Math.max(8, Math.min(window.innerWidth - MENU_WIDTH - 8, r.right - MENU_WIDTH)), up };
  }, [count]);
  useEffect(() => {
    if (!pos) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wrap.current?.contains(t) || menu.current?.contains(t)) return;
      close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
      wrap.current?.querySelector("button")?.focus();
    };
    // 页面滚动时菜单跟着按钮走，按钮滚出屏幕才收起（触控板惯性滚动时点开也不会一闪就没）
    const follow = () => {
      const next = place();
      if (next) setPos(next);
      else close();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key, true);
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", close);
    };
  }, [pos, close, place]);
  if (!actions.length) return null;
  const toggle = () => {
    if (pos) return close();
    const next = place();
    if (next) setPos(next);
  };
  return (
    <div ref={wrap} className="et-more">
      <button type="button" className="et-more-btn" aria-label="更多操作" aria-haspopup="menu" aria-expanded={Boolean(pos)} onClick={toggle}>
        更多
        <MoreVertical size={14} aria-hidden="true" />
      </button>
      {pos &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label="任务操作"
            className="et-menu"
            style={{ top: pos.top, left: pos.left, width: MENU_WIDTH, transform: pos.up ? "translateY(-100%)" : undefined }}
          >
            {actions.map((a) => (
              <button
                key={a.key}
                type="button"
                role="menuitem"
                disabled={disabled}
                className={a.danger ? "danger" : ""}
                onClick={() => {
                  close();
                  onSelect(a.key);
                }}
              >
                {a.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function TaskActions({ actions, disabled, prominent = false, onSelect }: { actions: RowAction[]; disabled: boolean; prominent?: boolean; onSelect: (k: ActionKey) => void }) {
  const primary = actions.find((a) => PRIMARY_ACTIONS.includes(a.key));
  return (
    <div className="et-actions">
      {primary && (
        <button type="button" className={prominent ? "tk-btn primary" : "bc-act-main"} disabled={disabled} onClick={() => onSelect(primary.key)}>
          {primary.label}
        </button>
      )}
      <MoreMenu actions={actions.filter((a) => a !== primary)} disabled={disabled} onSelect={onSelect} />
    </div>
  );
}

/* ---------- 详情 ---------- */

function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function TaskDetail({
  task,
  types,
  logs,
  logsLoading,
  error,
  actions,
  busy,
  onAction,
  onShare,
  onClose,
  footer,
}: {
  task: WorkTask;
  types: WorkTaskType[];
  logs: WorkTaskLog[];
  logsLoading: boolean;
  error: string;
  actions: RowAction[];
  busy: boolean;
  onAction: (k: ActionKey) => void;
  /** 登记平台缺陷 / 分享到公共信息：带着这条任务去对应标签页打开登记表 */
  onShare: (tab: "defects" | "information") => void;
  onClose: () => void;
  /** 换掉底部的任务操作（团队分析里是「标记需协调」「前往任务列表处理」） */
  footer?: ReactNode;
}) {
  const overdue = isOverdue(task);
  const specs = typeFieldSpecs(typeCode(task.task_type, types)).filter((s) => (task.type_fields?.[s.key] || "").trim() !== "");
  const known = isKnownType(task.task_type, types);
  const hasDesc = (task.description || "").trim() !== "";
  const hasOutcome = (task.outcome_note || "").trim() !== "";
  const daily = sourceOf(task.source) === SOURCE_DAILY_REPORT;
  const m = task.management;
  const deadline = (
    <span className={overdue ? "et-red" : undefined}>
      {task.due_at ? fmtDateTimeWeek(task.due_at) : "未设置"}
      {task.due_at && task.status !== "completed" ? ` （${deadlineText(task.due_at, task.status)}）` : ""}
    </span>
  );
  return (
    <Modal
      title={task.title}
      description={`任务 #${task.id}`}
      size="4xl"
      onClose={onClose}
      footer={footer ?? (actions.length > 0 ? <TaskActions actions={actions} disabled={busy} prominent onSelect={onAction} /> : undefined)}
    >
      <div className="et-detail">
        {(!task.product_type || task.product_type === "ED平台") && (
          <div className="et-detail-links">
            <button type="button" onClick={() => onShare("defects")}>
              登记平台缺陷
            </button>
            <button type="button" onClick={() => onShare("information")}>
              分享到公共信息
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
        {m?.coordination && (
          <section className="et-box amber">
            <h4>待协调信息</h4>
            <dl className="et-blocks">
              <Info label="影响">{m.coordination.impact}</Info>
              <Info label="依赖方">{m.coordination.dependency}</Info>
              <Info label="下一步">{m.coordination.next_step}</Info>
            </dl>
          </section>
        )}
        {Boolean(m?.improvement_sources?.length) && (
          <section className="et-box blue">
            <h4>改进跟踪</h4>
            <p className="dt-small dt-muted">
              关联来源：
              {m!.improvement_sources!.map((s, i) =>
                improvementSourceURL(s) ? (
                  <EdLink key={i} className="et-src" path={improvementSourceURL(s)}>
                    {improvementSourceLabel(s)}
                  </EdLink>
                ) : (
                  <span key={i} className="et-src">
                    {improvementSourceLabel(s)}
                  </span>
                ),
              )}
            </p>
            <dl className="et-blocks">
              <Info label="改进措施">{m?.improvement_measure}</Info>
              <Info label="改进结果">{m?.improvement_result || task.outcome_note || "待记录"}</Info>
            </dl>
          </section>
        )}
        {task.original_due_at && <p className="dt-small dt-muted">原始承诺：{fmtDateTimeWeek(task.original_due_at)}</p>}
        {Boolean(task.due_history?.length) && (
          <details className="et-due-history">
            <summary>截止时间调整记录（{task.due_history!.length} 次）</summary>
            <ol>
              {task.due_history!.map((c, i) => (
                <li key={i}>
                  <p>
                    {c.from ? fmtDateTimeWeek(c.from) : "未设置"} → {c.to ? fmtDateTimeWeek(c.to) : "未设置"}
                  </p>
                  <p className="dt-small dt-muted">
                    {c.operator} · {fmtDateTimeWeek(c.changed_at)}
                  </p>
                  <p className="dt-pre">{c.reason}</p>
                </li>
              ))}
            </ol>
          </details>
        )}

        <section aria-label="任务摘要" className="et-summary">
          <div className="et-tags">
            <StatusTag status={task.status} />
            <span className="et-pill">
              {task.task_type || "-"}
              {task.task_type && !known && <span className="dt-muted"> 待归类</span>}
            </span>
            <span className={`et-pill ${daily ? "report" : ""}`}>{sourceLabel(task.source)}</span>
            {task.environment && <span className={`et-pill env ${task.environment === "生产环境" ? "prod" : ""}`}>{task.environment}</span>}
          </div>
          <dl className="et-kv">
            <Info label="业务线">{task.type_fields?.business_line || "—"}</Info>
            <Info label="具体环境">{task.type_fields?.environment_name || task.environment || "未关联"}</Info>
            <Info label="关联客户">
              <strong>{task.customer_name || "-"}</strong>
            </Info>
            <Info label="负责人">
              <strong>{task.assignee || "未指派"}</strong>
            </Info>
            <Info label="实际工时">
              <strong>{task.actual_hours ? `${task.actual_hours} 小时` : "-"}</strong>
            </Info>
            {task.status === "completed" ? <Info label="完成日期">{completionText(task)}</Info> : <Info label="计划截止">{deadline}</Info>}
            {Boolean(task.governance_id) && (
              <Info label="关联运维治理">
                <a href={governanceURL(task.governance_id)}>
                  #{task.governance_id} {task.governance_title || "查看治理事项"}
                </a>
              </Info>
            )}
          </dl>
        </section>

        {hasDesc && (
          <section className="et-text">
            <h4>任务说明</h4>
            <p>{task.description}</p>
          </section>
        )}
        {m?.customer_complaint && (
          <section className="et-box amber">
            <h4>已登记客户投诉</h4>
            <p className="dt-pre">{m.complaint_note || "该任务已明确标记存在客户投诉"}</p>
            <p className="dt-small">该标记用于任务交付统计，保留任务的实际完成状态。</p>
          </section>
        )}
        {hasOutcome && (
          <section className="et-text">
            <h4>{daily ? "具体工作与处理结果" : "处理结果"}</h4>
            {daily && <p className="dt-small dt-muted">填报记录展示实际做的工作与结果</p>}
            <p>{task.outcome_note}</p>
          </section>
        )}
        {!hasDesc && !hasOutcome && <p className="dt-muted">暂无任务说明或处理记录</p>}
        {(task.outcome_url || "").trim() !== "" && (
          <section className="et-text">
            <h4>产出资料</h4>
            <a className="et-outcome" href={task.outcome_url} target="_blank" rel="noreferrer noopener">
              <strong>打开产出链接</strong>
              <span>{task.outcome_url}</span>
            </a>
          </section>
        )}
        {task.block_reason && (
          <section className="et-box amber">
            <h4>阻塞原因</h4>
            <p className="dt-pre">{task.block_reason}</p>
            {task.blocked_at && <p className="dt-small">自 {fmtDateTimeWeek(task.blocked_at)} 起</p>}
          </section>
        )}

        <details key={`info-${task.id}`} className="et-fold">
          <summary>任务信息</summary>
          <dl className="et-kv">
            <Info label="优先级">{task.priority || "-"}</Info>
            <Info label="产品类型">{task.product_type || "-"}</Info>
            <Info label="创建人">{task.created_by || "-"}</Info>
            <Info label="创建时间">{fmtDateTimeWeek(task.created_at)}</Info>
            <Info label="更新时间">{fmtDateTimeWeek(task.updated_at)}</Info>
            <Info label="截止时间">{deadline}</Info>
          </dl>
          {specs.length > 0 && (
            <section className="et-type-info">
              <h5>类型专属信息</h5>
              <dl className="et-kv">
                {specs.map((s) => (
                  <Info key={s.key} label={s.label}>
                    {s.type === "datetime-local" ? fmtDateTimeWeek(task.type_fields?.[s.key]) : task.type_fields?.[s.key]}
                  </Info>
                ))}
              </dl>
            </section>
          )}
        </details>
        <details key={`logs-${task.id}`} className="et-fold">
          <summary>
            操作记录（{logs.length}条）{logsLoading && <span className="dt-small dt-muted"> 加载中…</span>}
          </summary>
          {logsLoading ? (
            <p role="status" className="dt-muted">
              加载中…
            </p>
          ) : !logs.length ? (
            <p className="dt-muted">暂无记录</p>
          ) : (
            <ol className="et-timeline">
              {logs.map((l) => (
                <li key={l.id}>
                  <strong>
                    {ACTION_LABELS[l.action] || l.action}
                    {l.operator ? ` · ${l.operator}` : ""}
                  </strong>
                  {l.note && <p className="dt-pre">{l.note}</p>}
                  <time>{fmtDateTimeWeek(l.created_at)}</time>
                </li>
              ))}
            </ol>
          )}
        </details>
      </div>
    </Modal>
  );
}

/* ---------- 完成任务 ---------- */

export function CompleteDialog({
  task,
  types,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  task: WorkTask;
  types: WorkTaskType[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (p: CompletionPayload) => void;
}) {
  const product = task.product_type || "ED平台";
  const isUpgrade =
    product === "ED平台" &&
    (usesEDVersions(product, task.task_type, types) || Boolean(task.type_fields?.environment_instance_id && task.type_fields?.current_version && task.type_fields?.target_version));
  const pendingEnv = isUpgrade && task.type_fields?.environment_binding_status === "pending" && !task.type_fields.environment_instance_id;
  const [upgrade, setUpgrade] = useState<EDVersionChange | undefined>();
  const [governanceID, setGovernanceID] = useState(task.governance_id || 0);
  const [hours, setHours] = useState(task.actual_hours > 0 ? String(task.actual_hours) : "");
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const [localError, setLocalError] = useState("");
  const [complaint, setComplaint] = useState(Boolean(task.management?.customer_complaint));
  const [complaintNote, setComplaintNote] = useState(task.management?.complaint_note || "");

  const submit = () => {
    if (busy) return;
    if (hours.trim() === "") return setLocalError("请填写实际工时");
    const parsed = Number(hours);
    if (!Number.isFinite(parsed) || parsed < 0) return setLocalError("实际工时应为不小于 0 的数字");
    if (isUpgrade && ((!pendingEnv && !upgrade) || !note.trim()))
      return setLocalError(pendingEnv ? "请填写完成内容和后续待核实事项" : "请选择实际升级结果、环境和时间，并在完成内容填写确认依据");
    if (complaint && !complaintNote.trim()) return setLocalError("请填写客户投诉说明");
    setLocalError("");
    onSubmit({
      actual_hours: parsed,
      outcome_note: note.trim(),
      outcome_url: url.trim(),
      ...(governanceID && governanceID !== (task.governance_id || 0) ? { governance_id: governanceID } : {}),
      ...(isUpgrade && upgrade ? { upgrade } : {}),
      ...(product === "ED平台" && (complaint || task.management?.customer_complaint) ? { customer_complaint: complaint, complaint_note: complaint ? complaintNote.trim() : "" } : {}),
    });
  };
  return (
    <Modal
      title="完成任务"
      description={task.title ? `《${task.title}》` : undefined}
      size="md"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "提交中..." : "确认完成"}
          </button>
        </>
      }
    >
      <div className="et-form">
        {pendingEnv ? (
          <p className="dt-amber-box">
            该任务尚未关联具体环境。确认完成后保留任务及版本填报，并进入「待核实任务」；补充实际环境并核实后再登记版本历史，本次不会更新客户环境当前版本。
          </p>
        ) : (
          isUpgrade && <UpgradeCompletionFields task={task} active note={note} onChange={setUpgrade} />
        )}
        <label className="dt-field">
          <span>实际工时（小时，必填）</span>
          <input
            aria-label="实际工时（小时）"
            type="number"
            required
            min="0"
            step="0.5"
            value={hours}
            placeholder="如 2.5"
            onChange={(e) => {
              setHours(e.target.value);
              setLocalError("");
            }}
          />
        </label>
        <label className="dt-field">
          <span>{isUpgrade ? "完成内容 / 升级确认依据 *" : "完成内容（可选）"}</span>
          <textarea
            aria-label="完成内容"
            rows={3}
            value={note}
            placeholder="可填写完成的工作内容和处理结果"
            onChange={(e) => {
              setNote(e.target.value);
              setLocalError("");
            }}
          />
        </label>
        <label className="dt-field">
          <span>产出链接（可选，如巡检报告地址）</span>
          <input type="url" value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
        </label>
        {product === "ED平台" && (
          <section className="et-complaint">
            <label className="dt-check">
              <input
                type="checkbox"
                aria-label="存在客户投诉"
                checked={complaint}
                disabled={busy}
                onChange={(e) => {
                  setComplaint(e.target.checked);
                  setLocalError("");
                }}
              />
              存在客户投诉
            </label>
            <p className="dt-foot-hint">仅标记与本次任务直接相关的投诉。未标记的已完成事项按正常交付统计，未完成事项仍需跟进。</p>
            {complaint && (
              <label className="dt-field">
                <span>客户投诉说明 *</span>
                <textarea
                  aria-label="客户投诉说明"
                  rows={2}
                  value={complaintNote}
                  disabled={busy}
                  placeholder="简要说明投诉内容或填写相关记录编号"
                  onChange={(e) => {
                    setComplaintNote(e.target.value);
                    setLocalError("");
                  }}
                />
              </label>
            )}
          </section>
        )}
        {product === "ED平台" && <GovernancePicker value={governanceID} customerName={task.customer_name} environment={task.environment} onChange={setGovernanceID} />}
        {(localError || error) && (
          <p role="alert" className="dt-err">
            {localError || error}
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ---------- 阻塞、转派、删除 ---------- */

export function BlockDialog({ task, busy, error, onClose, onSubmit }: { task: WorkTask; busy: boolean; error: string; onClose: () => void; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState("");
  const submit = () => {
    if (busy) return;
    if (!reason.trim()) return setLocalError("请填写阻塞原因");
    onSubmit(reason.trim());
  };
  return (
    <Modal
      title="标记阻塞"
      description={task.title ? `《${task.title}》` : undefined}
      size="md"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "提交中..." : "确认阻塞"}
          </button>
        </>
      }
    >
      <div className="et-form">
        <label className="dt-field">
          <span>阻塞原因（将写入操作时间线）</span>
          <textarea rows={3} value={reason} placeholder="如：等待客户提供变更窗口" onChange={(e) => setReason(e.target.value)} />
        </label>
        {(localError || error) && (
          <p role="alert" className="dt-err">
            {localError || error}
          </p>
        )}
      </div>
    </Modal>
  );
}

export function TransferDialog({ task, busy, error, onClose, onSubmit }: { task: WorkTask; busy: boolean; error: string; onClose: () => void; onSubmit: (assignee: string) => void }) {
  const [assignee, setAssignee] = useState("");
  const [localError, setLocalError] = useState("");
  const submit = () => {
    if (busy) return;
    if (!assignee.trim()) return setLocalError("请选择或填写新的负责人");
    onSubmit(assignee.trim());
  };
  return (
    <Modal
      title="转派任务"
      description={task.title ? `《${task.title}》` : undefined}
      size="md"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "提交中..." : "确认转派"}
          </button>
        </>
      }
    >
      <div className="et-form">
        <p className="dt-small dt-muted">当前负责人：{task.assignee || "未指派"}</p>
        <div className="dt-field">
          <span>新负责人</span>
          <PeopleInput ariaLabel="新负责人" value={assignee} onChange={setAssignee} placeholder="选择或输入姓名" />
        </div>
        {(localError || error) && (
          <p role="alert" className="dt-err">
            {localError || error}
          </p>
        )}
      </div>
    </Modal>
  );
}

export function DeleteDialog({ task, busy, error, onClose, onConfirm }: { task: WorkTask; busy: boolean; error: string; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal
      title="删除ED运维任务"
      description={`《${task.title}》`}
      size="md"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn et-danger-btn" disabled={busy} onClick={onConfirm}>
            {busy ? "删除中..." : "确认删除"}
          </button>
        </>
      }
    >
      <p className="dt-muted">删除后该任务不再出现在列表中，其操作时间线仍会保留以便追溯。</p>
      {error && (
        <p role="alert" className="dt-err et-gap-top">
          {error}
        </p>
      )}
    </Modal>
  );
}
