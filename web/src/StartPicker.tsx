import { useEffect, useState } from "react";
import { CHANNEL_LABEL, fetchGroupDirectory, startConversation, type DirectoryGroup, type Staff } from "./api";

interface Props {
  me: Staff;
  onClose: () => void;
  /** 发起（或打开）后，在会话页打开这个群 */
  onPicked: (g: DirectoryGroup) => void;
  notify: (text: string) => void;
}

const groupLabel = (g: DirectoryGroup) => g.group_name ?? `未命名的群 · ${g.group_id.slice(-4)}`;

function shortDay(iso: string) {
  const d = new Date(iso);
  const hm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  return new Date().toDateString() === d.toDateString() ? `今天 ${hm}` : `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 这一行能做什么：发起 / 打开 / 接手，或者别人正在处理、发起不了 */
function actionOf(g: DirectoryGroup, me: Staff): { label: string; start: boolean } | null {
  if (!g.conversation_open) return { label: "发起", start: true };
  if (!g.assignee) return { label: "接手并发起", start: true };
  if (g.assignee.id === me.id || g.co_assignee?.id === me.id || me.role === "admin") return { label: "打开", start: false };
  return null;
}

function statusOf(g: DirectoryGroup, me: Staff): { text: string; tone?: "busy" | "warn" } {
  if (g.conversation_open && g.assignee && g.co_assignee)
    return g.assignee.id === me.id || g.co_assignee.id === me.id
      ? { text: "我在处理（两组一起）" }
      : { text: `${g.assignee.name}、${g.co_assignee.name} 处理中`, tone: "busy" };
  if (g.conversation_open && g.assignee)
    return g.assignee.id === me.id
      ? { text: "我在处理" }
      : { text: `${g.assignee.name} 处理中${me.role === "admin" ? "" : "，要发消息请他转给你"}`, tone: "busy" };
  if (g.conversation_open) return { text: "有会话等着分配", tone: "warn" };
  if (g.ended_at) return { text: `${g.ended_by ? `${g.ended_by} ` : ""}${shortDay(g.ended_at)}结束了会话` };
  return { text: "还没有过会话" };
}

/** 主动发起会话：在工作台所有的群里搜一个，发起后会话归自己，客户回复也先到自己这里 */
export default function StartPicker({ me, onClose, onPicked, notify }: Props) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<DirectoryGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      fetchGroupDirectory(q.trim())
        .then((r) => {
          if (!alive) return;
          setRows(r);
          setError(null);
        })
        .catch((e: Error) => alive && setError(e.message));
    }, q ? 250 : 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const pick = async (g: DirectoryGroup, start: boolean) => {
    const k = `${g.channel}:${g.group_id}`;
    setBusy(k);
    try {
      if (start) {
        await startConversation(g.channel, g.group_id);
        notify(`已发起会话：${groupLabel(g)}。在下面写好消息发出就行，客户回复也先到你这里`);
      }
      onPicked(g);
    } catch (e) {
      notify(`发起失败：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog start-dialog" role="dialog" aria-label="发起会话">
        <h3>发起会话</h3>
        <p className="hint">
          选一个群，主动给客户发消息。发起后这次会话归你跟进，客户回复也先到你这里；聊完照常点「结束会话」。
        </p>
        <input
          className="group-search"
          autoFocus
          placeholder="搜索群名（工作台里所有的群）"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {error && <p className="error">加载失败：{error}</p>}
        {rows && rows.length === 0 && <p className="empty">没有找到这个群</p>}
        <ul className="start-list">
          {rows?.map((g) => {
            const k = `${g.channel}:${g.group_id}`;
            const act = actionOf(g, me);
            const st = statusOf(g, me);
            const owner = g.owner ? (g.owner.id === me.id ? "负责人是我" : `负责人 ${g.owner.name}`) : "没有负责人";
            return (
              <li key={k}>
                <span className={`g-avatar ${g.channel}`} aria-hidden>
                  {(g.group_name ?? "群").trim().slice(0, 1)}
                </span>
                <div className="sl-main">
                  <div className="sl-top">
                    <span className={`g-name ${g.group_name ? "" : "unnamed"}`}>{groupLabel(g)}</span>
                    <span className={`tag ${g.channel}`}>{CHANNEL_LABEL[g.channel]}</span>
                    {g.single && (
                      <span className="ext single" title={`客户和「${g.single.account_name}」的单聊，回复由这个号发出`}>
                        单聊 · {g.single.account_name}
                      </span>
                    )}
                  </div>
                  <div className={`sl-sub ${st.tone ?? ""}`}>
                    {owner} · {st.text}
                  </div>
                </div>
                {act ? (
                  <button
                    className={act.start ? "primary" : ""}
                    disabled={!!busy}
                    onClick={() => pick(g, act.start)}
                  >
                    {busy === k ? "…" : act.label}
                  </button>
                ) : (
                  <span className="sl-off">处理中</span>
                )}
              </li>
            );
          })}
        </ul>
        <p className="foot">
          这里只有工作台收到过消息的群（企业微信从 11 月 27 日开始收）。还没出现的群，群里有人说过话后就会出现。
        </p>
        <div className="dialog-actions">
          <button disabled={!!busy} onClick={onClose}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
