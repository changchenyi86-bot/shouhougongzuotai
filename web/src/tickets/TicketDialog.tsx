// 新建工单：会话里转工单、AI 建议建单、结束会话时建单、工单页新建都用这个弹窗
import { useEffect, useMemo, useRef, useState } from "react";
import { attachmentUrl, fetchGroups, fetchStaff, uploadAttachment, type Attachment, type Channel, type Group, type Staff } from "../api";
import {
  createTicket,
  fetchTicketOptions,
  prefillTicket,
  type CreateTicket,
  type TicketBrief,
  type TicketDetail,
  type TicketDraft,
  type TicketKind,
  type TicketOptions,
  type TicketSource,
} from "./api";
import { EpDialog, missingSections, PriorityTag, SlaChip, StatusChip } from "./parts";

const TICKET_SECTIONS = ["场景", "环境与版本", "实际现象", "预期结果", "影响范围", "证据", "处理诉求"];
const ADVICE_SECTIONS = ["场景", "痛点", "期望效果", "收益", "验收标准"];
const template = (kind: TicketKind) =>
  (kind === "suggestion" ? ADVICE_SECTIONS : TICKET_SECTIONS).map((s) => `${s}：【待补充】`).join("\n");

const EMPTY: TicketDraft = {
  title: "",
  kind: "follow_up",
  priority: "P2",
  product: "",
  module: "",
  category: "",
  customer: "",
  customer_version: "",
  environment: "生产",
  body: template("follow_up"),
  missing: [],
  receipt: "",
  assignee: null,
  assignee_reason: "",
  channel: null,
  group_id: null,
  group_name: null,
  source_message_ids: [],
  attachment_ids: [],
  attachments: [],
  duplicates: [],
};

export interface TicketDone {
  ticket: TicketDetail;
  /** 给客户的回执草稿（会话里建单时放进输入框，人工确认后才发） */
  receipt: string;
  /** 挂到了已有工单下，没有新建 */
  linked: boolean;
}

interface Props {
  me: Staff;
  source: TicketSource;
  channel?: Channel | null;
  groupId?: string | null;
  groupName?: string | null;
  suggestionId?: string | null;
  messageIds?: string[];
  notify: (t: string) => void;
  onClose: () => void;
  onDone: (r: TicketDone) => void;
  /** 打开已有工单（查重提示里点编号） */
  onOpenTicket?: (id: string) => void;
}

const groupLabel = (g: Group) => g.group_name ?? `未命名的群 · ${g.group_id.slice(-4)}`;

export default function TicketDialog(props: Props) {
  const { me, source, notify, onClose, onDone } = props;
  const manual = source === "manual";
  const [phase, setPhase] = useState<"input" | "loading" | "form" | "ep">(manual ? "input" : "loading");
  const [draft, setDraft] = useState<TicketDraft>(EMPTY);
  const [aiError, setAiError] = useState<string | null>(null);
  const [options, setOptions] = useState<TicketOptions | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [assignee, setAssignee] = useState<string | null | undefined>(undefined); // undefined：按规则分
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<TicketDetail | null>(null);
  // 工单页新建：先贴一段话、选群、附截图，再让 AI 整理
  const [text, setText] = useState("");
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupKey, setGroupKey] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchTicketOptions().then(setOptions).catch(() => {});
    fetchStaff().then(setStaff).catch(() => {});
    if (manual) fetchGroups("all").then(setGroups).catch(() => {});
  }, [manual]);

  const runPrefill = async (req: Parameters<typeof prefillTicket>[0]) => {
    setPhase("loading");
    setAiError(null);
    try {
      const d = await prefillTicket({ ...req, source });
      setDraft({ ...EMPTY, ...d });
    } catch (e) {
      // 模型出错也能手填：带上群和消息，正文用模板
      setAiError((e as Error).message);
      setDraft({
        ...EMPTY,
        channel: req.channel ?? null,
        group_id: req.group_id ?? null,
        group_name: props.groupName ?? null,
        source_message_ids: req.message_ids ?? [],
        attachment_ids: req.attachment_ids ?? [],
        body: req.text ? `${template("follow_up")}\n\n原始描述：${req.text}` : template("follow_up"),
      });
    } finally {
      setPhase("form");
    }
  };

  // 从会话进来：直接让 AI 整理这一轮（或这次会话）的聊天
  useEffect(() => {
    if (manual) return;
    runPrefill({
      channel: props.channel,
      group_id: props.groupId,
      suggestion_id: props.suggestionId ?? null,
      message_ids: props.messageIds ?? [],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && phase !== "ep" && !busy && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [phase, busy, onClose]);

  const pickedGroup = groups.find((g) => `${g.channel}:${g.group_id}` === groupKey) ?? null;

  const addFiles = async (list: FileList | null) => {
    if (!list) return;
    for (const f of Array.from(list)) {
      setUploading((n) => n + 1);
      try {
        const att = await uploadAttachment(f);
        setFiles((prev) => [...prev, att]);
      } catch (e) {
        notify(`${f.name} 上传失败：${(e as Error).message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const manualPrefill = (useAi: boolean) => {
    const base = {
      channel: pickedGroup?.channel ?? null,
      group_id: pickedGroup?.group_id ?? null,
      attachment_ids: files.map((f) => f.id),
    };
    if (useAi) return runPrefill({ ...base, text });
    setDraft({
      ...EMPTY,
      ...base,
      group_name: pickedGroup?.group_name ?? null,
      body: text.trim() ? `${template("follow_up")}\n\n原始描述：${text.trim()}` : template("follow_up"),
      attachments: files.map((f) => ({ id: f.id, file_name: f.filename, mime: f.mime, size: f.size })),
    });
    setPhase("form");
  };

  const set = <K extends keyof TicketDraft>(k: K, v: TicketDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const missing = useMemo(() => {
    const m = missingSections(draft.body);
    if (!draft.customer.trim()) m.unshift("客户");
    if (!draft.customer_version.trim() && draft.customer.trim()) m.push("客户实际版本");
    return m;
  }, [draft.body, draft.customer, draft.customer_version]);
  const modules = (options?.modules[draft.product] ?? []).slice();
  if (draft.module && !modules.includes(draft.module)) modules.unshift(draft.module);

  const payload = (linkTo: string | null = null): CreateTicket => ({
    title: draft.title.trim(),
    kind: draft.kind,
    priority: draft.priority,
    product: draft.product,
    module: draft.module,
    category: draft.category,
    customer: draft.customer.trim(),
    customer_version: draft.customer_version.trim(),
    environment: draft.environment,
    body: draft.body,
    source,
    channel: draft.channel ?? props.channel ?? null,
    group_id: draft.group_id ?? props.groupId ?? null,
    source_suggestion_id: props.suggestionId ?? null,
    source_message_ids: draft.source_message_ids,
    attachment_ids: draft.attachment_ids,
    // 弹窗里看到谁就是谁：没改过就用 AI 预填时按规则算出的负责人（没有就是待分配）
    assignee_id: assignee === undefined ? draft.assignee?.id ?? null : assignee,
    link_to: linkTo,
  });

  const save = async (toEp: boolean) => {
    if (!draft.title.trim()) return notify("先写个标题");
    setBusy(true);
    try {
      const t = await createTicket(payload());
      notify(`已建工单 ${t.number}${t.assignee && t.assignee.id !== me.id ? `，负责人 ${t.assignee.name}` : ""}`);
      if (toEp) {
        setCreated(t);
        setPhase("ep");
      } else onDone({ ticket: t, receipt: draft.receipt, linked: false });
    } catch (e) {
      notify(`保存失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const linkTo = async (id: string, number: string) => {
    setBusy(true);
    try {
      const t = await createTicket(payload(id));
      notify(`已挂到 ${number} 下，没有另建工单`);
      onDone({ ticket: t, receipt: draft.receipt, linked: true });
    } catch (e) {
      notify(`操作失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  if (phase === "ep" && created)
    return (
      <EpDialog
        ticket={created}
        notify={notify}
        onClose={() => onDone({ ticket: created, receipt: draft.receipt, linked: false })}
        onFiled={(t) => onDone({ ticket: t, receipt: draft.receipt, linked: false })}
      />
    );

  const title = { conversation: "转工单", suggestion: "转工单", end: "问题没解决，转工单", manual: "新建工单" }[source];

  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog tk-dialog" role="dialog" aria-label={title}>
        <h3>
          {title}
          {phase === "form" && !aiError && !(manual && !text.trim()) && <small className="muted">AI 已预填，核对后保存</small>}
        </h3>

        {phase === "input" && (
          <>
            <label>
              问题说明
              <textarea
                rows={6}
                autoFocus
                value={text}
                placeholder="电话、邮件、钉钉飞书群、同事转来的问题：贴一段原话或写几句，AI 按提单规范整理成标题和正文，缺的项会标出来"
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <label>
              哪个群的客户（可不选）
              <select value={groupKey} onChange={(e) => setGroupKey(e.target.value)}>
                <option value="">不关联群（负责人由管理员分配）</option>
                {groups.map((g) => (
                  <option key={`${g.channel}:${g.group_id}`} value={`${g.channel}:${g.group_id}`}>{groupLabel(g)}</option>
                ))}
              </select>
            </label>
            <div className="tk-files">
              {files.map((f) => (
                <span key={f.id} className="chip">
                  {f.mime.startsWith("image/") ? <img src={attachmentUrl(f.id)} alt="" /> : null}
                  {f.filename}
                  <button className="link" onClick={() => setFiles((prev) => prev.filter((x) => x.id !== f.id))}>×</button>
                </span>
              ))}
              <button type="button" className="tk-btn" onClick={() => fileInput.current?.click()}>
                {uploading ? "上传中…" : "附截图或文件"}
              </button>
              <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
            </div>
            <div className="dialog-actions">
              <button onClick={onClose}>取消</button>
              <button onClick={() => manualPrefill(false)} disabled={uploading > 0}>自己填</button>
              <button className="primary" disabled={!text.trim() || uploading > 0} onClick={() => manualPrefill(true)}>AI 整理</button>
            </div>
          </>
        )}

        {phase === "loading" && (
          <div className="tk-loading">
            <span className="spinner" />
            AI 正在从聊天里整理标题、正文，带出客户和版本…
          </div>
        )}

        {phase === "form" && (
          <>
            {aiError && <p className="tk-warn">AI 没整理成（{aiError}），可以自己填。</p>}
            {draft.duplicates.length > 0 && (
              <div className="tk-dup">
                <b>可能是同一个问题</b>
                {draft.duplicates.map((d) => (
                  <div key={d.id} className="tk-dup-row">
                    <button className="link" onClick={() => props.onOpenTicket?.(d.id)} title="打开这张工单">{d.number}</button>
                    <span className="tk-dup-title">{d.title}</span>
                    <StatusChip status={d.status} />
                    {d.reason && <span className="muted">{d.reason}</span>}
                    <button className="tk-btn" disabled={busy} onClick={() => linkTo(d.id, d.number)}>挂到它下面</button>
                  </div>
                ))}
                <p className="muted">挂上去以后不另建单，这个群会出现在那张工单的「关联的群」里，解决后一起回复。</p>
              </div>
            )}
            <div className="tk-form">
              <label className="wide">
                标题
                <input value={draft.title} maxLength={256} placeholder="【客户】【产品/业务模块】具体场景与问题" onChange={(e) => set("title", e.target.value)} />
              </label>
              <label>
                类型
                <select
                  value={draft.kind}
                  onChange={(e) => {
                    const kind = e.target.value as TicketKind;
                    // 正文还是空模板时，跟着类型换模板（建议和工单的段不一样）
                    setDraft((d) => ({ ...d, kind, body: d.body === template(d.kind) ? template(kind) : d.body }));
                  }}
                >
                  {(options?.kinds ?? [
                    { value: "follow_up", label: "问题跟进" },
                    { value: "rd_support", label: "研发支持" },
                    { value: "suggestion", label: "产品建议" },
                  ]).map((k) => (
                    <option key={k.value} value={k.value}>{k.label}</option>
                  ))}
                </select>
              </label>
              <label>
                优先级
                <select value={draft.priority} onChange={(e) => set("priority", e.target.value as TicketDraft["priority"])} title={draft.priority_reason}>
                  {(options?.priorities ?? [
                    { value: "P0", label: "P0 紧急", desc: "" },
                    { value: "P1", label: "P1 高", desc: "" },
                    { value: "P2", label: "P2 一般", desc: "" },
                  ]).map((p) => (
                    <option key={p.value} value={p.value} title={p.desc}>{p.label}</option>
                  ))}
                </select>
              </label>
              <label>
                产品
                <select value={draft.product} onChange={(e) => setDraft((d) => ({ ...d, product: e.target.value, module: "" }))}>
                  <option value="">待确认</option>
                  {(options?.products ?? ["有数BI", "知数", "指标平台", "数据中台"]).map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </label>
              <label>
                业务模块
                {modules.length > 0 ? (
                  <select value={draft.module} onChange={(e) => set("module", e.target.value)}>
                    <option value="">待确认</option>
                    {modules.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                ) : (
                  <input value={draft.module} maxLength={64} placeholder={draft.product ? "如：离线开发" : "先选产品"} onChange={(e) => set("module", e.target.value)} />
                )}
              </label>
              <label>
                问题类别
                <select value={draft.category} onChange={(e) => set("category", e.target.value)}>
                  <option value="">待确认</option>
                  {(options?.categories ?? []).map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                  {draft.category && !(options?.categories ?? []).includes(draft.category) && <option value={draft.category}>{draft.category}</option>}
                </select>
              </label>
              <label>
                环境
                <select value={draft.environment} onChange={(e) => set("environment", e.target.value)}>
                  {(options?.environments ?? ["生产", "测试"]).map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>
                  客户{draft.customer_source === "档案卡" && <small className="muted">（档案卡带出）</small>}
                </span>
                <input value={draft.customer} maxLength={128} placeholder="客户名称" onChange={(e) => set("customer", e.target.value)} />
              </label>
              <label>
                客户实际版本
                <input value={draft.customer_version} maxLength={64} placeholder="如 LTS9.26" onChange={(e) => set("customer_version", e.target.value)} />
              </label>
              <label>
                负责人
                <select
                  value={assignee === undefined ? draft.assignee?.id ?? "" : assignee ?? ""}
                  onChange={(e) => setAssignee(e.target.value || null)}
                  title={draft.assignee_reason}
                >
                  <option value="">待分配</option>
                  {draft.assignee && !staff.some((s) => s.id === draft.assignee!.id) && (
                    <option value={draft.assignee.id}>{draft.assignee.name}</option>
                  )}
                  {staff
                    .filter((s) => s.active)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s.id === me.id ? "（我）" : ""}
                        {s.id === draft.assignee?.id && draft.assignee_reason ? `（${draft.assignee_reason}）` : ""}
                      </option>
                    ))}
                </select>
              </label>
              <label className="wide">
                正文
                <textarea rows={8} value={draft.body} onChange={(e) => set("body", e.target.value)} />
              </label>
            </div>
            {draft.group_name && (
              <p className="muted tk-src">
                来自「{draft.group_name}」
                {draft.source_message_ids.length > 0 && `，带上 ${draft.source_message_ids.length} 条聊天`}
                {draft.attachments.length > 0 && `、${draft.attachments.length} 个截图或文件`}，详情页能跳回聊天原文。
              </p>
            )}
            {missing.length > 0 && (
              <p className="tk-warn">还要补：{missing.join("、")}。可以先保存、问清楚客户再补；提到 EP 前必须补齐。</p>
            )}
            {!manual && draft.receipt && (
              <p className="muted tk-src">保存后，给客户的回执草稿会放进回复框：「{draft.receipt}」确认后再发。</p>
            )}
            <div className="dialog-actions">
              <button disabled={busy} onClick={onClose}>取消</button>
              {draft.kind !== "follow_up" && (
                <button disabled={busy || !draft.title.trim()} onClick={() => save(true)}>保存并提到 EP</button>
              )}
              <button className="primary" disabled={busy || !draft.title.trim()} onClick={() => save(false)}>保存工单</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** 列表里一行：编号、标题、客户、状态、时限 */
export function TicketLine({ t, onOpen }: { t: TicketBrief; onOpen: () => void }) {
  return (
    <button className="tk-line" onClick={onOpen} title="打开工单">
      <PriorityTag p={t.priority} />
      <span className="tk-line-no">{t.number}</span>
      <span className="tk-line-title">{t.title}</span>
      <StatusChip status={t.status} />
      <SlaChip sla={t.sla} />
    </button>
  );
}
