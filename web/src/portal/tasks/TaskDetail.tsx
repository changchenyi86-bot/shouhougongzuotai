// 一条售后任务的详情：基本信息、说明、处理记录；按旧系统的权限给出认领、转派、完成、阻塞、改、删
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { fetchPeople, fmtDate, fmtDateTime, type PortalPerson, type PortalUser } from "../api";
import {
  CATEGORY_LABEL,
  blockTask,
  can,
  claimTask,
  completeTask,
  deleteTask,
  serviceEnded,
  splitList,
  transferTask,
  unblockTask,
  type Task,
  type TaskLog,
} from "./api";
import { Due, StatusChip } from "./parts";

interface Props {
  task: Task;
  logs: TaskLog[];
  me: PortalUser;
  today: string;
  onBack: () => void;
  /** 操作成功：msg 弹一句提示；removed 是任务被删了 */
  onChanged: (msg?: string, removed?: boolean) => void;
  onEdit: () => void;
}

export default function TaskDetail({ task: t, logs, me, today, onBack, onChanged, onEdit }: Props) {
  const allow = can(t, me);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [dialog, setDialog] = useState<"complete" | "block" | null>(null);
  const transferBtn = useRef<HTMLButtonElement>(null);

  const run = (p: Promise<unknown>, msg: string, removed = false) => {
    setBusy(true);
    setErr(null);
    return p
      .then(() => onChanged(msg, removed))
      .catch((e: Error) => {
        setErr(e.message);
        onChanged(); // 多半是别人先动了，刷新一下看最新状态
      })
      .finally(() => setBusy(false));
  };

  const products = splitList(t.product_type);
  const projects = splitList(t.project_no);
  const who = (t.assignee || t.executor).trim();
  const lastBlock = t.status === "blocked" ? [...logs].reverse().find((l) => l.action === "block") : undefined;
  const ended = serviceEnded(t, today);

  return (
    <div className="tk-d pt-task-d">
      <div className="tk-d-head">
        <button className="link back" onClick={onBack}>
          ‹ 返回
        </button>
        <div className="tk-d-title">
          <span className="tk-no">#{t.id}</span>
          <h3>{t.customer_name || t.title}</h3>
        </div>
        <div className="tk-d-meta">
          <StatusChip t={t} today={today} />
          <span className={`pt-tag ${t.category}`}>{CATEGORY_LABEL[t.category] ?? t.category}</span>
          {products.length > 0 && <span className="pt-meta-main">{products.join("、")}</span>}
          {t.task_role && <span className="pt-meta-main">{splitList(t.task_role).join("、")}</span>}
          <Due t={t} today={today} />
        </div>
      </div>

      {(allow.claim || allow.transfer || allow.complete || allow.block || allow.unblock || allow.edit) && (
        <div className="tk-d-bar">
          {allow.claim && (
            <button className="tk-btn primary" disabled={busy} onClick={() => run(claimTask(t.id), "已认领，任务在「我的任务」里")}>
              认领
            </button>
          )}
          {allow.complete && (
            <button className="tk-btn primary" disabled={busy} onClick={() => setDialog("complete")}>
              标记完成
            </button>
          )}
          {allow.unblock && (
            <button className="tk-btn primary" disabled={busy} onClick={() => run(unblockTask(t.id), "已解除阻塞，任务回到进行中")}>
              解除阻塞
            </button>
          )}
          {allow.transfer && (
            <span className="pt-anchor">
              <button ref={transferBtn} className="tk-btn" disabled={busy} onClick={() => setPicking((v) => !v)}>
                转派
              </button>
              {picking && (
                <PeoplePicker
                  anchor={transferBtn}
                  exclude={who}
                  onClose={() => setPicking(false)}
                  onPick={(p) => {
                    setPicking(false);
                    run(transferTask(t.id, p.name), `已转派给 ${p.name}`);
                  }}
                />
              )}
            </span>
          )}
          {allow.block && (
            <button className="tk-btn" disabled={busy} onClick={() => setDialog("block")}>
              标记阻塞
            </button>
          )}
          {allow.edit && (
            <div className="tk-d-side">
              <button className="tk-btn" disabled={busy} onClick={onEdit}>
                修改
              </button>
              <button
                className="tk-btn pt-danger"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`删除「${t.customer_name}」这条任务？删除后旧系统里也没有了，不能恢复。`)) run(deleteTask(t.id), "任务已删除", true);
                }}
              >
                删除
              </button>
            </div>
          )}
        </div>
      )}

      <div className="tk-d-scroll">
        {err && <p className="tk-warn pt-err">{err}</p>}
        {lastBlock && (
          <p className="tk-warn">
            阻塞原因：{lastBlock.note || "没写原因"}
            <span className="muted pt-by">
              {lastBlock.operator} · {fmtDateTime(lastBlock.created_at)}
            </span>
          </p>
        )}
        {t.category === "customer_service" && !ended && t.status === "in_progress" && (
          <p className="pt-note">客户服务任务不用点完成，到预期结束日自然结束；负责人会显示在这家客户的环境资料里。</p>
        )}
        <dl className="pt-facts">
          <Fact label="客户">{t.customer_name}</Fact>
          <Fact label="客户阶段">{t.customer_stage}</Fact>
          <Fact label="负责人">{who || <span className="pt-fact-empty">待认领</span>}</Fact>
          <Fact label="预期结束">{fmtDate(t.due_at)}</Fact>
          <Fact label="实际金额">{t.actual_amount ? `${t.actual_amount.toLocaleString()} 元` : ""}</Fact>
          <Fact label="分摊月数">{t.shared_months ? `${t.shared_months} 个月` : ""}</Fact>
          <Fact label="分值">{`${t.score || 0} 分`}</Fact>
          <Fact label="发布人">{t.created_by}</Fact>
          {t.completed_at && <Fact label="完成时间">{fmtDateTime(t.completed_at)}</Fact>}
        </dl>
        {projects.length > 0 && (
          <div className="tk-sec">
            <h4>FPM 项目</h4>
            <div className="pt-projects">
              {projects.map((p) => (
                <span key={p} className="chip">
                  {p}
                  {t.project_name && projects.length === 1 && <small>{t.project_name}</small>}
                </span>
              ))}
            </div>
          </div>
        )}
        {t.description && (
          <div className="tk-sec">
            <h4>备注说明</h4>
            <div className="tk-body selectable">{t.description}</div>
          </div>
        )}
        {t.audit_comment && (
          <div className="tk-sec">
            <h4>完成说明</h4>
            <div className="tk-body selectable">{t.audit_comment}</div>
          </div>
        )}
        <div className="tk-sec">
          <h4>处理记录</h4>
          <ol className="tk-log">
            {[...logs].reverse().map((l) => (
              <LogLine key={l.id} l={l} />
            ))}
            <li className="sys">
              <time>{fmtShort(t.created_at)}</time>
              <span>
                <b>{t.created_by || "有人"}</b> 发布了任务{t.assignee && logs.length === 0 ? `，指定 ${t.assignee} 负责` : ""}
              </span>
            </li>
          </ol>
        </div>
      </div>

      {dialog === "complete" && (
        <CompleteDialog
          onClose={() => setDialog(null)}
          onDone={(at, note) => {
            setDialog(null);
            run(completeTask(t.id, at, note), "已标记完成");
          }}
        />
      )}
      {dialog === "block" && (
        <BlockDialog
          onClose={() => setDialog(null)}
          onDone={(reason) => {
            setDialog(null);
            run(blockTask(t.id, reason), "已标记阻塞");
          }}
        />
      )}
    </div>
  );
}

function fmtShort(iso: string) {
  const s = fmtDateTime(iso);
  return s.startsWith(String(new Date().getFullYear())) ? s.slice(5) : s.slice(0, 10);
}

/** 详情里的一项：名称在上、值在下，没有值写「—」 */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children || <span className="pt-fact-empty">—</span>}</dd>
    </div>
  );
}

function LogLine({ l }: { l: TaskLog }) {
  const text =
    l.action === "claim"
      ? "认领了任务"
      : l.action === "transfer"
        ? `转派给 ${l.note}`
        : l.action === "complete"
          ? `标记完成${l.note ? `：${l.note}` : ""}`
          : l.action === "block"
            ? `标记阻塞${l.note ? `：${l.note}` : ""}`
            : l.action === "unblock"
              ? "解除阻塞"
              : `${l.action}${l.note ? `：${l.note}` : ""}`;
  const cls = l.action === "block" ? "bad" : l.action === "complete" ? "pt-done" : "";
  return (
    <li className={cls}>
      <time>{fmtShort(l.created_at)}</time>
      <span>
        <b>{l.operator}</b> {text}
      </span>
    </li>
  );
}

/** 从旧系统的同事里选一个人（按组排，能搜名字、组名） */
export function PeoplePicker({
  anchor,
  exclude,
  onPick,
  onClose,
}: {
  anchor?: RefObject<HTMLElement>;
  exclude?: string;
  onPick: (p: PortalPerson) => void;
  onClose: () => void;
}) {
  const [people, setPeople] = useState<PortalPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    fetchPeople()
      .then(setPeople)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (box.current?.contains(target) || anchor?.current?.contains(target)) return;
      close.current();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [anchor]);
  const k = q.trim();
  const list = (people ?? []).filter((p) => p.name !== exclude && (!k || p.name.includes(k) || (p.org_group || "").includes(k)));
  return (
    <div ref={box} className="transfer-pop tk-picker pt-picker" role="dialog" aria-label="选同事">
      <input className="tk-picker-q" autoFocus placeholder="搜名字或组" value={q} onChange={(e) => setQ(e.target.value)} />
      {error && <p className="hint err">加载同事失败：{error}</p>}
      {!people && !error && <p className="hint">加载中…</p>}
      {people && list.length === 0 && <p className="hint">没有找到</p>}
      <ul className="people">
        {list.map((p) => (
          <li key={p.id}>
            <button onClick={() => onPick(p)}>
              <span className="ava s">{p.name.slice(0, 1)}</span>
              <span className="nm">{p.name}</span>
              {p.org_group && <span className="team-tag">{p.org_group}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 北京时间的「现在」，给 datetime-local 用 */
const nowLocal = () => {
  const d = new Date(Date.now() + 8 * 3600_000);
  return d.toISOString().slice(0, 16);
};

function CompleteDialog({ onClose, onDone }: { onClose: () => void; onDone: (at: string, note: string) => void }) {
  const [at, setAt] = useState(nowLocal);
  const [note, setNote] = useState("");
  const max = nowLocal();
  const bad = !at || at > max;
  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog tk-dialog pt-small-dialog" role="dialog" aria-label="标记完成">
        <h3>标记完成</h3>
        <label className="pt-field">
          实际完成时间
          <input type="datetime-local" value={at} max={max} onChange={(e) => setAt(e.target.value)} />
        </label>
        {at > max && <p className="error pt-field-err">完成时间不能晚于现在</p>}
        <label className="pt-field">
          完成说明
          <textarea rows={4} placeholder="做了什么、结果怎样（选填）" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="dialog-actions">
          <button className="tk-btn" onClick={onClose}>
            取消
          </button>
          <button className="tk-btn primary" disabled={bad} onClick={() => onDone(`${at}:00+08:00`, note.trim())}>
            确认完成
          </button>
        </div>
      </div>
    </div>
  );
}

function BlockDialog({ onClose, onDone }: { onClose: () => void; onDone: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog tk-dialog pt-small-dialog" role="dialog" aria-label="标记阻塞">
        <h3>标记阻塞</h3>
        <p className="muted pt-tip">任务卡住推进不了时标记，比如在等客户提供环境、等研发修复。</p>
        <label className="pt-field">
          卡在哪里
          <textarea rows={4} autoFocus placeholder="写清楚在等什么、等谁，方便别人接手" value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <div className="dialog-actions">
          <button className="tk-btn" onClick={onClose}>
            取消
          </button>
          <button className="tk-btn primary" disabled={!reason.trim()} onClick={() => onDone(reason.trim())}>
            标记阻塞
          </button>
        </div>
      </div>
    </div>
  );
}
