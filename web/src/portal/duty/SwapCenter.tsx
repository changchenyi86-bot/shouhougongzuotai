// 换班中心，照旧系统：等待我处理、我发出的请求、历史记录，排班管理员多一块全员待处理
import { useCallback, useEffect, useState } from "react";
import { fmtDateTime, type PortalUser } from "../api";
import Modal from "./Modal";
import { SHIFT_SHORT, answerSwap, canManageDuty, fetchPendingSwaps, fetchSwaps, type Swap } from "./api";

type Act = "accept" | "reject" | "cancel";
type Kind = "incoming" | "outgoing" | "history" | "admin";
const shiftText = (date: string, type: Swap["shift_type"]) => `${date || "-"}（${SHIFT_SHORT[type] ?? type ?? "-"}）`;
const STATUS: Record<string, [string, string]> = {
  approved: ["已同意", "ok"],
  rejected: ["已拒绝", "bad"],
  cancelled: ["已撤销", ""],
};

export default function SwapCenter({ me, rev, onChanged }: { me: PortalUser; rev: number; onChanged: () => void }) {
  const admin = canManageDuty(me);
  const [mine, setMine] = useState<Swap[]>([]);
  const [all, setAll] = useState<Swap[]>([]);
  const [error, setError] = useState("");
  const [ask, setAsk] = useState<{ id: number; act: Act } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError("");
    fetchSwaps()
      .then(setMine)
      .catch((e: Error) => setError(e.message || "加载失败"));
    if (admin)
      fetchPendingSwaps()
        .then(setAll)
        .catch(() => setAll([]));
  }, [admin]);
  useEffect(load, [load, rev]);

  const run = () => {
    if (!ask) return;
    setBusy(true);
    answerSwap(ask.id, ask.act)
      .then(() => {
        onChanged();
        load();
      })
      .catch((e: Error) => setError(e.message || "操作失败"))
      .finally(() => {
        setBusy(false);
        setAsk(null);
      });
  };

  const incoming = mine.filter((r) => r.target_user_id === me.id && r.status === "pending");
  const outgoing = mine.filter((r) => r.requester_id === me.id && r.status === "pending");
  const history = mine.filter((r) => r.status !== "pending");

  const card = (r: Swap, kind: Kind) => (
    <div key={`${kind}-${r.id}`} className="dt-swap-card">
      <div className="dt-swap-main">
        <b>
          {shiftText(r.shift_date, r.shift_type)} <span className="dt-swap-arrow">↔</span>{" "}
          {r.target_shift_id ? shiftText(r.target_shift_date, r.target_shift_type) : "未选择接收人班次"}
        </b>
        <span>
          发起人: {r.requester_name || r.requester_id} · 接收人: {r.target_user_name || r.target_user_id}
        </span>
        <span>同意后双方值班人互换，原班次日期和班次类型不变</span>
        <span className="dt-faint">发起于: {fmtDateTime(r.created_at) || "-"}</span>
      </div>
      <div className="dt-swap-acts">
        {kind === "incoming" && (
          <>
            <button className="tk-btn dt-danger" onClick={() => setAsk({ id: r.id, act: "reject" })}>
              拒绝
            </button>
            <button className="tk-btn primary" onClick={() => setAsk({ id: r.id, act: "accept" })}>
              同意换班
            </button>
          </>
        )}
        {kind === "outgoing" && (
          <button className="tk-btn dt-quiet" onClick={() => setAsk({ id: r.id, act: "cancel" })}>
            撤销请求
          </button>
        )}
        {kind === "admin" && (
          <button className="tk-btn dt-danger" onClick={() => setAsk({ id: r.id, act: "cancel" })}>
            强制撤销
          </button>
        )}
        {kind === "history" && <span className={`dt-pill ${STATUS[r.status]?.[1] ?? ""}`}>{STATUS[r.status]?.[0] ?? "已撤销"}</span>}
      </div>
    </div>
  );
  const block = (title: string, list: Swap[], kind: Kind, empty: string) => (
    <div className="dt-swap-block">
      <h3>{title}</h3>
      {list.length ? <div className="dt-swap-list">{list.map((r) => card(r, kind))}</div> : <p className="dt-empty-line">{empty}</p>}
    </div>
  );

  return (
    <div className="dt-swap">
      {error && <p className="dt-err">{error}</p>}
      {block("等待我处理", incoming, "incoming", "暂无待处理请求。")}
      {block("我发出的请求", outgoing, "outgoing", "暂无发出请求。")}
      {block("历史记录", history, "history", "暂无历史记录。")}
      {admin && all.length > 0 && <div className="dt-swap-admin">{block("全员待处理请求", all, "admin", "")}</div>}
      {ask && (
        <Modal
          title="确认换班请求"
          size="sm"
          busy={busy}
          onClose={() => setAsk(null)}
          footer={
            <>
              <button className="tk-btn" disabled={busy} onClick={() => setAsk(null)}>
                取消
              </button>
              <button className="tk-btn primary" disabled={busy} onClick={run}>
                {busy ? "处理中…" : "确定"}
              </button>
            </>
          }
        >
          <p className="dt-confirm">确定要{ask.act === "accept" ? "同意并交换双方班次" : ask.act === "reject" ? "拒绝" : "撤销"}该请求吗？</p>
        </Modal>
      )}
    </div>
  );
}
