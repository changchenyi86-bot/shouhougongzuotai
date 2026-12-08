// 自动排班：定范围、班次、参与的人和分配方式，旧系统先算出预览，确认后一次保存并通知值班的人
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, RefreshCw, TriangleAlert, X } from "lucide-react";
import { usePeople } from "./PersonSelect";
import {
  SHIFT_LABEL,
  SHIFT_TYPES,
  addDays,
  addMonth,
  isWeekend,
  nowBJ,
  previewAuto,
  runAuto,
  shortDay,
  weekdayOf,
  type AutoPlanItem,
  type AutoPreview,
  type AutoRequest,
  type ShiftType,
} from "./api";

const MAX_DAYS = 120;
const GROUP_OF: Record<ShiftType, string> = { support: "技术支持组", ops: "运维组" };
const newSeed = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);
const span = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000) + 1;

export default function AutoDialog({ month, onClose, onDone }: { month: string; onClose: () => void; onDone: (text: string) => void }) {
  const today = nowBJ().today;
  const monthStart = `${month}-01`;
  const monthEnd = addDays(addMonth(monthStart, 1), -1);
  const [start, setStart] = useState(today > monthStart && today <= monthEnd ? today : monthStart);
  const [end, setEnd] = useState(monthEnd);
  const [type, setType] = useState<ShiftType>("support");
  const people = usePeople();
  const groups = useMemo(
    () => [...new Set((people ?? []).map((p) => p.org_group?.trim()).filter((g): g is string => Boolean(g)))],
    [people],
  );
  const [group, setGroup] = useState("");
  const [excluded, setExcluded] = useState<number[]>([]);
  const [ordered, setOrdered] = useState(false);
  const [order, setOrder] = useState<number[]>([]);
  const [cont, setCont] = useState(true);
  const [fillOnly, setFillOnly] = useState(true);
  const [weekends, setWeekends] = useState(true);
  const [skipDates, setSkipDates] = useState<string[]>([]);
  const [skipInput, setSkipInput] = useState("");
  const [seed, setSeed] = useState(newSeed);
  const [retry, setRetry] = useState(0);
  const [preview, setPreview] = useState<{ key: string; value: AutoPreview; req: AutoRequest } | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!group && groups.length) setGroup(groups.includes(GROUP_OF[type]) ? GROUP_OF[type] : groups[0]);
  }, [groups, group, type]);

  const members = useMemo(() => (people ?? []).filter((p) => p.org_group?.trim() === group), [people, group]);
  const participants = members.filter((p) => !excluded.includes(p.id));
  const nameOf = (id: number) => members.find((p) => p.id === id)?.name ?? "";

  // 轮转顺序跟着参与的人走：去掉不参加的，新加的排到最后
  useEffect(() => {
    const ids = participants.map((p) => p.id);
    setOrder((prev) => {
      const next = [...prev.filter((id) => ids.includes(id)), ...ids.filter((id) => !prev.includes(id))];
      return next.join() === prev.join() ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [participants.map((p) => p.id).join()]);

  const days = start && end && end >= start ? span(start, end) : 0;
  const validRange = days > 0 && days <= MAX_DAYS;
  const skips = new Set(skipDates.filter((d) => d >= start && d <= end));
  if (!weekends && validRange) for (let d = start; d <= end; d = addDays(d, 1)) if (isWeekend(d)) skips.add(d);
  const req: AutoRequest = {
    start,
    end,
    shift_type: type,
    org_group: group,
    fill_empty_only: fillOnly,
    exclude_user_ids: excluded.filter((id) => members.some((p) => p.id === id)),
    exclude_dates: [...skips].sort(),
    publish_after: true,
    seed,
    ...(ordered ? { ordered_user_ids: order, continue_rotation: cont } : {}),
  };
  const key = JSON.stringify(req);
  const ready = validRange && Boolean(group) && participants.length > 0 && (!ordered || order.length === participants.length);

  // 规则一改就重新预览（预览不改任何排班）
  useEffect(() => {
    setErr(null);
    if (!ready) {
      setPreview(null);
      setPreviewErr(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setPreviewErr(null);
    let stop = false;
    const snapshot = req;
    const t = setTimeout(() => {
      previewAuto(snapshot)
        .then((v) => {
          if (stop) return;
          if (!v?.preview_token || !Array.isArray(v.plan)) throw new Error("旧系统没算出预览，请重试");
          setPreview({ key, value: v, req: snapshot });
        })
        .catch((e: Error) => {
          if (stop) return;
          setPreview(null);
          setPreviewErr(e.message);
        })
        .finally(() => !stop && setLoading(false));
    }, 400);
    return () => {
      stop = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready, retry]);

  const cur = preview?.key === key ? preview.value : null;
  const clears = cur?.plan.filter((i) => i.prev_engineer_id && (i.action === "clear" || (i.action === "unavailable" && !fillOnly))).length ?? 0;
  const changes = Boolean(cur?.plan.some((i) => i.action === "assign" || (i.prev_engineer_id && (i.action === "clear" || (i.action === "unavailable" && !fillOnly)))));

  const publish = () => {
    if (!cur || !preview || !changes) return;
    setBusy(true);
    setErr(null);
    runAuto({ ...preview.req, preview_token: cur.preview_token })
      .then((s) => {
        const warn = s?.warnings?.length ? `；${s.warnings[s.warnings.length - 1]}` : "";
        onDone(`自动排班已保存，新安排 ${s?.assigned ?? cur.summary.assigned} 天${warn}`);
      })
      .catch((e: Error) => {
        setErr(e.message);
        setBusy(false);
        setRetry((n) => n + 1);
      });
  };

  const pickType = (t: ShiftType) => {
    setType(t);
    if (groups.includes(GROUP_OF[t])) changeGroup(GROUP_OF[t]);
  };
  const changeGroup = (g: string) => {
    setGroup(g);
    setExcluded([]);
    setOrder([]);
  };
  const quick = (n: 0 | 1) => {
    const first = addMonth(today, n);
    setStart(n === 0 ? today : first);
    setEnd(addDays(addMonth(first, 1), -1));
  };
  const move = (from: number, to: number) =>
    setOrder((o) => {
      if (to < 0 || to >= o.length) return o;
      const next = [...o];
      const [id] = next.splice(from, 1);
      next.splice(to, 0, id);
      return next;
    });
  const addSkip = () => {
    if (!skipInput) return;
    if (skipInput < start || skipInput > end) return setErr("不排班的日期要在排班范围里");
    setSkipDates((l) => [...new Set([...l, skipInput])].sort());
    setSkipInput("");
  };

  let status = "预览不会改动现有排班";
  if (!validRange) status = days > MAX_DAYS ? `一次最多排 ${MAX_DAYS} 天，范围缩小一点` : "结束日期不能早于开始日期";
  else if (!participants.length) status = "至少选一个人参加";
  else if (loading) status = "正在算预览…";
  else if (cur)
    status = changes
      ? `将新安排 ${cur.summary.assigned} 天${clears ? `，清空 ${clears} 天原来的安排` : ""}${cur.summary.unfilled ? `，${cur.summary.unfilled} 天没人能排` : ""}。确认后保存，并通知值班的人`
      : "这个范围不用改，没有新安排";

  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={`dialog tk-dialog dt-dialog dt-auto-dialog ${busy ? "tk-form-busy" : ""}`} role="dialog" aria-label="自动排班">
        <h3>自动排班</h3>
        <div className="dt-auto">
          <div className="dt-auto-rules">
            <section>
              <h4>
                范围 <span className="muted">{validRange ? `${days} 天` : ""}</span>
              </h4>
              <div className="pt-opts">
                <button type="button" onClick={() => quick(0)}>本月剩下的</button>
                <button type="button" onClick={() => quick(1)}>下个月</button>
              </div>
              <div className="dt-two">
                <label className="pt-field">
                  开始
                  <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
                </label>
                <label className="pt-field">
                  结束
                  <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
                </label>
              </div>
              <div className="dt-two">
                <div className="pt-field">
                  班次
                  <div className="pt-opts">
                    {SHIFT_TYPES.map((t) => (
                      <button key={t} type="button" className={type === t ? "on" : ""} onClick={() => pickType(t)}>
                        {SHIFT_LABEL[t]}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="pt-field">
                  从哪个组里排
                  <select value={group} onChange={(e) => changeGroup(e.target.value)} disabled={!people}>
                    {!people && <option>加载同事…</option>}
                    {groups.map((g) => (
                      <option key={g} value={g}>
                        {g}（{(people ?? []).filter((p) => p.org_group?.trim() === g).length} 人）
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </section>

            <section>
              <h4>
                参加的人 <span className="muted">{participants.length}/{members.length}</span>
                <span className="dt-h-tools">
                  <button className="link" onClick={() => setExcluded([])}>全选</button>
                  <button className="link" onClick={() => setExcluded(members.map((p) => p.id))}>都不选</button>
                </span>
              </h4>
              {members.length ? (
                <div className="pt-opts">
                  {members.map((p) => {
                    const on = !excluded.includes(p.id);
                    return (
                      <button key={p.id} type="button" className={on ? "on" : ""} aria-pressed={on} onClick={() => setExcluded((l) => (on ? [...l, p.id] : l.filter((id) => id !== p.id)))}>
                        {p.name}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="muted pt-none">{people ? "这个组没有人" : "加载中…"}</p>
              )}
              <p className="pt-hint">请了假的人那几天会自动跳过。</p>
            </section>

            <section>
              <h4>怎么分</h4>
              <div className="pt-opts">
                <button type="button" className={!ordered ? "on" : ""} onClick={() => setOrdered(false)}>
                  均衡分配<small>推荐</small>
                </button>
                <button type="button" className={ordered ? "on" : ""} onClick={() => setOrdered(true)}>
                  按顺序轮
                </button>
              </div>
              {!ordered ? (
                <p className="pt-hint">
                  按这个月每人的班数均衡，参考近 4 周和周末的班。
                  {cur && (
                    <button className="link" onClick={() => setSeed(newSeed())}>
                      <RefreshCw size={12} /> 换一版
                    </button>
                  )}
                </p>
              ) : (
                <>
                  <label className="tk-check">
                    <input type="checkbox" checked={cont} onChange={(e) => setCont(e.target.checked)} />
                    接着上次轮到的人往下排
                  </label>
                  <ol className="dt-order">
                    {order.map((id, i) => (
                      <li key={id}>
                        <span className="dt-order-n">{i + 1}</span>
                        <span className="dt-order-name">{nameOf(id)}</span>
                        <button className="dt-icon-btn" title="往前" disabled={i === 0} onClick={() => move(i, i - 1)}>
                          <ArrowUp size={14} />
                        </button>
                        <button className="dt-icon-btn" title="往后" disabled={i === order.length - 1} onClick={() => move(i, i + 1)}>
                          <ArrowDown size={14} />
                        </button>
                      </li>
                    ))}
                  </ol>
                  {!cont && <p className="pt-hint">从第 1 个人开始轮。</p>}
                </>
              )}
            </section>

            <section>
              <h4>已经排了的班</h4>
              <div className="pt-opts">
                <button type="button" className={fillOnly ? "on" : ""} onClick={() => setFillOnly(true)}>
                  只补空着的
                </button>
                <button type="button" className={!fillOnly ? "on" : ""} onClick={() => setFillOnly(false)}>
                  全部重新排
                </button>
              </div>
              {!fillOnly && <p className="dt-warn">这个范围里原来的{SHIFT_LABEL[type]}班会被替换，排不上的日子会清空。</p>}
              <label className="tk-check">
                <input type="checkbox" checked={weekends} onChange={(e) => setWeekends(e.target.checked)} />
                周六日也排
              </label>
              <div className="dt-skip">
                <span className="pt-label">这几天不排（选填）</span>
                <div className="dt-skip-add">
                  <input type="date" value={skipInput} min={start} max={end} onChange={(e) => setSkipInput(e.target.value)} />
                  <button className="tk-btn" disabled={!skipInput} onClick={addSkip}>
                    添加
                  </button>
                </div>
                {skipDates.some((d) => d >= start && d <= end) && (
                  <div className="dt-chips">
                    {skipDates
                      .filter((d) => d >= start && d <= end)
                      .map((d) => (
                        <span key={d} className="chip">
                          {shortDay(d)}
                          <button title="移除" onClick={() => setSkipDates((l) => l.filter((x) => x !== d))}>
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                  </div>
                )}
              </div>
            </section>
          </div>

          <div className="dt-auto-preview">
            <h4>预览</h4>
            {previewErr ? (
              <div className="error pad">
                <p>算预览出错：{previewErr}</p>
                <button className="link" onClick={() => setRetry((n) => n + 1)}>重试</button>
              </div>
            ) : !cur ? (
              <p className="empty pad">{ready ? "正在算…" : "左边设好以后，这里会显示每天排谁。"}</p>
            ) : (
              <Plan preview={cur} fillOnly={fillOnly} />
            )}
          </div>
        </div>
        {err && <p className="error pt-form-err">{err}</p>}
        <div className="dialog-actions">
          <span className="dt-auto-status" role="status">{status}</span>
          <button className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="tk-btn primary" disabled={busy || loading || !cur || !changes} onClick={publish}>
            {busy ? "保存中…" : cur && changes ? `确认排班（${cur.summary.assigned} 天）` : "确认排班"}
          </button>
        </div>
      </div>
    </div>
  );
}

const ACTION: Record<AutoPlanItem["action"], string> = {
  assign: "新排",
  keep_existing: "不变",
  clear: "清空",
  skip_excluded: "不排",
  unavailable: "没人",
};

function Plan({ preview, fillOnly }: { preview: AutoPreview; fillOnly: boolean }) {
  const [allWarn, setAllWarn] = useState(false);
  const warns = preview.summary.warnings ?? [];
  const rows = [...preview.plan].sort((a, b) => a.date.localeCompare(b.date));
  const stats = [...(preview.history_stats ?? [])].sort((a, b) => b.duties - a.duties);
  return (
    <>
      {warns.length > 0 && (
        <div className="dt-warn dt-warn-box">
          <TriangleAlert size={14} />
          <div>
            {(allWarn ? warns : warns.slice(0, 3)).map((w, i) => (
              <p key={i}>{w}</p>
            ))}
            {warns.length > 3 && (
              <button className="link" onClick={() => setAllWarn(!allWarn)}>
                {allWarn ? "收起" : `还有 ${warns.length - 3} 条`}
              </button>
            )}
          </div>
        </div>
      )}
      <ul className="dt-plan">
        {rows.map((i) => {
          const cleared = i.prev_engineer_id && (i.action === "clear" || (i.action === "unavailable" && !fillOnly));
          return (
            <li key={`${i.date}-${i.shift_type}`} className={`dt-plan-row ${i.action} ${isWeekend(i.date) ? "we" : ""}`}>
              <span className="dt-plan-date">
                {shortDay(i.date)} <span className="muted">周{weekdayOf(i.date)}</span>
              </span>
              <span className={`dt-plan-act ${i.action}`}>{ACTION[i.action]}</span>
              <span className="dt-plan-who">
                {i.action === "assign" || i.action === "keep_existing" ? <b>{i.engineer || i.prev_engineer}</b> : null}
                {i.prev_engineer && i.action === "assign" && i.prev_engineer !== i.engineer && <span className="muted">（原来 {i.prev_engineer}）</span>}
                {cleared && <span className="muted">原来 {i.prev_engineer}</span>}
                {i.action !== "assign" && i.action !== "keep_existing" && i.reason && <span className="muted dt-plan-why">{i.reason}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {stats.length > 0 && (
        <details className="dt-stats">
          <summary>近期每人值班次数</summary>
          <ul>
            {stats.map((s) => (
              <li key={s.user_id}>
                <span>{s.name}</span>
                <span className="muted">
                  {s.duties} 次{s.weekend ? `，周末 ${s.weekend} 次` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
