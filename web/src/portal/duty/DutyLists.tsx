// 值班页的三个列表：我接下来的班、这个月的请假、换班请求
import { useEffect, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { fmtDateTime, type PortalUser } from "../api";
import {
  SHIFT_HOURS,
  SHIFT_LABEL,
  answerSwap,
  fetchMine,
  fetchPendingSwaps,
  fetchSwaps,
  leaveLabel,
  monthLabel,
  nowBJ,
  pendingShifts,
  shortDay,
  weekdayOf,
  type DutyView,
  type Leave,
  type Shift,
  type Swap,
} from "./api";

export function MyShifts({ me, rev, onSwap }: { me: PortalUser; rev: number; onSwap: (s: Shift) => void }) {
  const [list, setList] = useState<Shift[] | null>(null);
  const [pending, setPending] = useState<Map<number, "out" | "in">>(new Map());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchSwaps()
      .then((l) => setPending(pendingShifts(l, me.id)))
      .catch(() => {});
    fetchMine()
      .then((l) => {
        setList(l.filter((s) => s.engineer_id === me.id).sort((a, b) => a.date.localeCompare(b.date) || a.shift_type.localeCompare(b.shift_type)));
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [rev, me.id]);
  const today = nowBJ().today;
  if (error) return <p className="error pad">加载失败：{error}</p>;
  if (!list) return <p className="empty pad">加载中…</p>;
  if (!list.length) return <p className="empty pad">接下来没有排到你的班。</p>;
  return (
    <div className="dt-list">
      <p className="dt-list-note">接下来排到你的 {list.length} 个班（最多显示 20 个）</p>
      <ul>
        {list.map((s) => (
          <li key={s.id} className="dt-li">
            <span className="dt-li-date">
              <b>{shortDay(s.date)}</b>
              <span className="muted">周{weekdayOf(s.date)}{s.date === today ? " · 今天" : ""}</span>
            </span>
            <span className={`dt-type t-${s.shift_type}`}>{SHIFT_LABEL[s.shift_type]}</span>
            <span className="dt-li-main">
              <span className="muted">{SHIFT_HOURS[s.shift_type]}</span>
              {s.note && <span> · {s.note}</span>}
            </span>
            {pending.has(s.id) ? (
              <span className="dt-swap-st">{pending.get(s.id) === "out" ? "换班等对方回复" : "有人想和你换"}</span>
            ) : (
              <button className="tk-btn" onClick={() => onSwap(s)}>
                <ArrowLeftRight size={14} /> 找人换
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function LeaveList({
  me,
  canAll,
  view,
  error,
  month,
  onEdit,
  onNew,
}: {
  me: PortalUser;
  canAll: boolean;
  view: DutyView | null;
  error: string | null;
  month: string;
  onEdit: (l: Leave) => void;
  onNew: () => void;
}) {
  const [onlyMine, setOnlyMine] = useState(false);
  if (error) return <p className="error pad">加载失败：{error}</p>;
  if (!view) return <p className="empty pad">加载中…</p>;
  const first = `${month}-01`;
  const last = `${month}-31`;
  const list = view.leaves
    .filter((l) => l.start_date <= last && l.end_date >= first && (!onlyMine || l.user_id === me.id))
    .sort((a, b) => a.start_date.localeCompare(b.start_date) || a.user_name.localeCompare(b.user_name, "zh-CN"));
  const days = (l: Leave) => Math.round((Date.parse(l.end_date) - Date.parse(l.start_date)) / 86400_000) + 1;
  return (
    <div className="dt-list">
      <div className="dt-list-tools">
        <span className="dt-list-note">{monthLabel(month)}有 {list.length} 条请假</span>
        <label className="tk-check">
          <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
          只看我的
        </label>
      </div>
      {!list.length ? (
        <div className="empty pad">
          <p>{onlyMine ? "你这个月没有请假。" : "这个月没有人请假。"}</p>
          <button className="link" onClick={onNew}>登记请假</button>
        </div>
      ) : (
        <ul>
          {list.map((l) => {
            const editable = canAll || l.user_id === me.id;
            return (
              <li key={l.id} className={`dt-li ${editable ? "click" : ""}`} onClick={() => editable && onEdit(l)}>
                <span className="dt-li-date">
                  <b>{l.user_name}</b>
                  <span className="muted">{leaveLabel(l.type)}</span>
                </span>
                <span className="dt-li-main">
                  {l.start_date === l.end_date ? `${shortDay(l.start_date)} 周${weekdayOf(l.start_date)}` : `${shortDay(l.start_date)} 到 ${shortDay(l.end_date)}`}
                  <span className="muted"> · {days(l)} 天</span>
                  {l.note && <span className="muted"> · {l.note}</span>}
                </span>
                {editable && <span className="link">修改</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const STATUS: Record<Swap["status"], string> = { pending: "等对方回复", approved: "已换", rejected: "对方没同意", cancelled: "已撤回" };
const swapText = (s: Swap, meId: number) => {
  const who = (id: number, name: string) => (id === meId ? "我" : name);
  return `${who(s.requester_id, s.requester_name)}的 ${shortDay(s.shift_date)}${SHIFT_LABEL[s.shift_type]}班 ⇄ ${who(s.target_user_id, s.target_user_name)}的 ${shortDay(s.target_shift_date)}${SHIFT_LABEL[s.target_shift_type]}班`;
};

export function SwapCenter({ me, manage, rev, onChanged }: { me: PortalUser; manage: boolean; rev: number; onChanged: (text?: string) => void }) {
  const [list, setList] = useState<Swap[] | null>(null);
  const [all, setAll] = useState<Swap[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    fetchSwaps()
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
    if (manage) fetchPendingSwaps().then(setAll).catch(() => setAll([]));
  }, [rev, manage]);
  const act = (s: Swap, a: "accept" | "reject" | "cancel") => {
    if (a === "cancel" && s.requester_id !== me.id && !window.confirm(`撤回 ${s.requester_name} 发起的这个换班请求？`)) return;
    setBusy(s.id);
    answerSwap(s.id, a)
      .then(() => onChanged(a === "accept" ? "已同意，两个班已经对调" : a === "reject" ? "已拒绝" : "已撤回"))
      .catch((e: Error) => onChanged(`没办成：${e.message}`))
      .finally(() => setBusy(null));
  };
  if (error) return <p className="error pad">加载失败：{error}</p>;
  if (!list) return <p className="empty pad">加载中…</p>;
  const toMe = list.filter((s) => s.status === "pending" && s.target_user_id === me.id);
  const mine = list.filter((s) => s.status === "pending" && s.requester_id === me.id);
  const done = list.filter((s) => s.status !== "pending").sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 20);
  const others = (all ?? []).filter((s) => s.requester_id !== me.id && s.target_user_id !== me.id);
  const row = (s: Swap, actions: JSX.Element | null) => (
    <li key={s.id} className="dt-li swap">
      <span className="dt-li-main">
        {swapText(s, me.id)}
        <span className="muted"> · {fmtDateTime(s.created_at)} 发起</span>
      </span>
      {actions ?? <span className={`dt-swap-st ${s.status}`}>{STATUS[s.status]}</span>}
    </li>
  );
  return (
    <div className="dt-list">
      <h4 className="dt-h">等你回复{toMe.length > 0 && <span className="tab-count">{toMe.length}</span>}</h4>
      {toMe.length ? (
        <ul>
          {toMe.map((s) =>
            row(
              s,
              <span className="dt-li-btns">
                <button className="tk-btn" disabled={busy === s.id} onClick={() => act(s, "reject")}>不换</button>
                <button className="tk-btn primary" disabled={busy === s.id} onClick={() => act(s, "accept")}>同意换</button>
              </span>,
            ),
          )}
        </ul>
      ) : (
        <p className="muted dt-none">没有要你回复的换班。</p>
      )}
      <h4 className="dt-h">我发起的</h4>
      {mine.length ? (
        <ul>
          {mine.map((s) =>
            row(
              s,
              <button className="tk-btn" disabled={busy === s.id} onClick={() => act(s, "cancel")}>撤回</button>,
            ),
          )}
        </ul>
      ) : (
        <p className="muted dt-none">在「值班表」点自己的班，或在「我的班」里点「找人换」。</p>
      )}
      {manage && others.length > 0 && (
        <>
          <h4 className="dt-h">其他人之间待处理的</h4>
          <ul>
            {others.map((s) =>
              row(
                s,
                <button className="tk-btn" disabled={busy === s.id} onClick={() => act(s, "cancel")}>撤回</button>,
              ),
            )}
          </ul>
        </>
      )}
      {done.length > 0 && (
        <>
          <h4 className="dt-h">处理过的</h4>
          <ul>{done.map((s) => row(s, null))}</ul>
        </>
      )}
    </div>
  );
}
