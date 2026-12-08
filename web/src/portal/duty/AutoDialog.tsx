// 自动排班，照旧系统的全屏弹窗：左边定范围、人员、分配方式和日期规则，右边自动出预览，确认后统一发布并通知值班的人
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CalendarDays, CalendarRange, Check, Loader2, RefreshCw, Settings2, Users } from "lucide-react";
import Modal from "./Modal";
import { usePeople } from "./PersonSelect";
import {
  addDays,
  addMonth,
  daysBetween,
  isWeekend,
  nowBJ,
  previewAuto,
  runAuto,
  weekStartOf,
  weekdayOf,
  type AutoPlanItem,
  type AutoPreview,
  type AutoRequest,
  type ShiftType,
} from "./api";

const MAX_DAYS = 120;
const newSeed = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);
const ACTION: Record<AutoPlanItem["action"], string> = {
  assign: "新安排",
  keep_existing: "保留已有",
  clear: "清空安排",
  skip_excluded: "不排班",
  unavailable: "待补班",
};
const tone = (a: AutoPlanItem["action"]) => (a === "assign" ? "assign" : a === "unavailable" || a === "clear" ? "warn" : "plain");
const personOf = (i: AutoPlanItem) => (i.action === "keep_existing" ? i.prev_engineer || i.engineer : i.engineer);

export default function AutoDialog({
  defaultStart,
  defaultEnd,
  onClose,
  onDone,
}: {
  defaultStart: string;
  defaultEnd: string;
  onClose: () => void;
  onDone: (summary: AutoPreview["summary"] | null) => void;
}) {
  const people = usePeople();
  const [start, setStart] = useState(defaultStart);
  const [end, setEnd] = useState(defaultEnd);
  const [shiftType, setShiftType] = useState<ShiftType>("ops");
  const [group, setGroup] = useState("");
  const [excluded, setExcluded] = useState<number[]>([]);
  const [skipDates, setSkipDates] = useState<string[]>([]);
  const [skipInput, setSkipInput] = useState("");
  const [weekends, setWeekends] = useState(true);
  const [fillOnly, setFillOnly] = useState(true);
  const [ordered, setOrdered] = useState(false);
  const [cont, setCont] = useState(true);
  const [order, setOrder] = useState<number[]>([]);
  const [seed, setSeed] = useState(newSeed);
  const [retry, setRetry] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [previewErr, setPreviewErr] = useState("");
  const [actionErr, setActionErr] = useState("");
  const [result, setResult] = useState<{ value: AutoPreview; key: string; req: AutoRequest } | null>(null);
  const [view, setView] = useState<"calendar" | "list">(() => (window.matchMedia?.("(max-width: 639px)").matches ? "list" : "calendar"));
  const [mobileTab, setMobileTab] = useState<"rules" | "preview">("rules");
  const [dragging, setDragging] = useState<number | null>(null);
  const seq = useRef(0);

  const groups = useMemo(
    () => [...new Set((people ?? []).map((p) => p.org_group?.trim()).filter((g): g is string => Boolean(g)))].sort((a, b) => a.localeCompare(b, "zh-CN")),
    [people],
  );
  const groupSize = (g: string) => (people ?? []).filter((p) => p.org_group?.trim() === g).length;
  useEffect(() => {
    if (!group && groups.length) setGroup(groups.includes("运维组") ? "运维组" : groups[0]);
  }, [groups, group]);
  const members = useMemo(
    () => (people ?? []).filter((p) => p.org_group?.trim() === group).sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
    [people, group],
  );
  const participants = members.filter((p) => !excluded.includes(p.id));
  const nameOf = (id: number) => members.find((p) => p.id === id)?.name ?? "";
  const pids = participants.map((p) => p.id).join();
  useEffect(() => {
    const ids = participants.map((p) => p.id);
    setOrder((prev) => {
      const next = [...prev.filter((id) => ids.includes(id)), ...ids.filter((id) => !prev.includes(id))];
      return next.join() === prev.join() ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pids]);

  const okDates = /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end);
  const days = okDates ? daysBetween(start, end) + 1 : 0;
  const validRange = days > 0 && days <= MAX_DAYS;
  const skips = new Set(skipDates.filter((d) => d >= start && d <= end));
  if (!weekends && validRange) for (let d = start; d <= end; d = addDays(d, 1)) if (isWeekend(d)) skips.add(d);
  const req: AutoRequest = {
    start,
    end,
    shift_type: shiftType,
    org_group: group,
    fill_empty_only: fillOnly,
    exclude_user_ids: excluded,
    exclude_dates: [...skips].sort(),
    publish_after: true,
    seed,
    ...(ordered ? { ordered_user_ids: order, continue_rotation: cont } : {}),
  };
  const key = JSON.stringify({ req, people: members.map((p) => [p.id, p.name]) });
  const canPreview = validRange && Boolean(group) && participants.length > 0 && (!ordered || order.length === participants.length);

  // 规则一改就重新出预览（预览不改任何排班）
  const reqRef = useRef(req);
  reqRef.current = req;
  useEffect(() => {
    const n = ++seq.current;
    setResult(null);
    setPreviewErr("");
    setActionErr("");
    if (!canPreview) {
      setPreviewing(false);
      return;
    }
    setPreviewing(true);
    let stop = false;
    const snapshot = reqRef.current;
    const t = setTimeout(() => {
      previewAuto(snapshot)
        .then((v) => {
          if (stop || n !== seq.current) return;
          if (!v?.preview_token || !Array.isArray(v.plan)) throw new Error("服务未返回有效预览，请重试");
          setResult({ value: v, key, req: snapshot });
        })
        .catch((e: Error) => !stop && n === seq.current && setPreviewErr(e.message || "预览失败，请重试"))
        .finally(() => !stop && n === seq.current && setPreviewing(false));
    }, 350);
    return () => {
      stop = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPreview, key, retry]);

  const preview = result?.key === key ? result.value : null;
  const clearCount = preview?.plan.filter((i) => i.prev_engineer_id && (i.action === "clear" || (i.action === "unavailable" && !fillOnly))).length ?? 0;
  const hasChanges = Boolean(preview?.plan.some((i) => i.action === "assign" || (i.prev_engineer_id && (i.action === "clear" || (i.action === "unavailable" && !fillOnly)))));

  const publish = () => {
    if (publishing || previewing || !canPreview || !result || !preview || !hasChanges) return;
    setPublishing(true);
    setActionErr("");
    runAuto({ ...result.req, preview_token: preview.preview_token })
      .then((s) => onDone(s ?? null))
      .catch((e: Error) => {
        setActionErr(e.message || "发布失败，请重新预览后重试");
        setResult(null);
        setRetry((x) => x + 1);
        setPublishing(false);
      });
  };
  const changeShift = (t: ShiftType) => {
    setShiftType(t);
    const g = t === "ops" ? "运维组" : "技术支持组";
    if (groups.includes(g)) changeGroup(g);
  };
  const changeGroup = (g: string) => {
    setGroup(g);
    setExcluded([]);
    setOrder([]);
  };
  const quick = (kind: "week" | "month" | "next") => {
    const today = nowBJ().today;
    const first = kind === "week" ? weekStartOf(today) : addMonth(today, kind === "next" ? 1 : 0);
    setStart(first);
    setEnd(kind === "week" ? addDays(first, 6) : addDays(addMonth(first, 1), -1));
  };
  const move = (from: number, to: number) => {
    if (from < 0 || from >= order.length || to < 0 || to >= order.length || from === to) return;
    setOrder((prev) => {
      const next = [...prev];
      const [id] = next.splice(from, 1);
      next.splice(to, 0, id);
      return next;
    });
  };
  const firstPerson = (id: number) => {
    const i = order.indexOf(id);
    if (i < 0) return;
    setOrder([...order.slice(i), ...order.slice(0, i)]);
    setCont(false);
  };
  const addSkip = () => {
    if (!skipInput || skipInput < start || skipInput > end) return setActionErr("请选择当前排班范围内的日期");
    setSkipDates((l) => [...new Set([...l, skipInput])].sort());
    setSkipInput("");
  };
  const inRangeSkips = skipDates.filter((d) => d >= start && d <= end);

  const status = publishing
    ? "正在保存排班并发送通知…"
    : previewing
      ? "规则已更新，正在生成预览…"
      : preview
        ? hasChanges
          ? `将新安排 ${preview.summary.assigned} 天${clearCount ? `，清空 ${clearCount} 天原安排` : ""}${preview.summary.unfilled ? `，另有 ${preview.summary.unfilled} 天待补班` : ""} · 确认后保存并通知`
          : "当前范围无需修改，不会重复发布"
        : "预览不会修改现有排班";

  return (
    <Modal
      title="自动排班"
      description="设置日期与参与人员，自动预览分配结果，确认后统一发布。"
      size="full"
      busy={publishing}
      className="dt-auto"
      onClose={onClose}
      footer={
        <>
          <div className="dt-auto-status" role="status">
            {status}
          </div>
          <button className="tk-btn" disabled={publishing} onClick={onClose}>
            取消
          </button>
          <button className={`tk-btn ${mobileTab === "rules" ? "dt-wide-only" : ""}`} disabled={!canPreview || previewing || publishing} onClick={() => setRetry((x) => x + 1)}>
            <RefreshCw size={14} />
            {preview ? "刷新预览" : "生成预览"}
          </button>
          {mobileTab === "rules" && (
            <button className="tk-btn primary dt-narrow-only" disabled={!preview || previewing} onClick={() => setMobileTab("preview")}>
              查看预览
            </button>
          )}
          <button
            className={`tk-btn primary ${mobileTab === "rules" ? "dt-wide-only" : ""}`}
            disabled={!canPreview || previewing || publishing || !preview || !hasChanges}
            onClick={publish}
          >
            {publishing ? "发布中…" : `确认发布${preview && hasChanges ? `（${preview.summary.assigned}天新安排）` : ""}`}
          </button>
        </>
      }
    >
      <div className="dt-auto-grid">
        <div className="dt-auto-tabs dt-narrow-only">
          {(
            [
              ["rules", "设置规则"],
              ["preview", "查看预览"],
            ] as const
          ).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={mobileTab === v} className={mobileTab === v ? "on" : ""} onClick={() => setMobileTab(v)}>
              {label}
            </button>
          ))}
        </div>
        {actionErr && (
          <div role="alert" className="dt-red-box dt-auto-span">
            {actionErr}
          </div>
        )}
        <fieldset disabled={publishing} className={`dt-auto-rules ${mobileTab === "preview" ? "dt-wide-only" : ""}`}>
          <section className="dt-auto-sec">
            <h3>
              <CalendarRange size={16} className="dt-ic-blue" />
              排班范围<span>{validRange ? `${days} 天` : ""}</span>
            </h3>
            <div className="dt-quick">
              {(
                [
                  ["week", "本周"],
                  ["month", "本月"],
                  ["next", "下月"],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" onClick={() => quick(k)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="dt-two">
              <label className="dt-field">
                <span>开始日期</span>
                <input type="date" aria-label="排班开始日期" value={start} onChange={(e) => setStart(e.target.value)} />
              </label>
              <label className="dt-field">
                <span>结束日期</span>
                <input type="date" aria-label="排班结束日期" value={end} onChange={(e) => setEnd(e.target.value)} />
              </label>
            </div>
            {!validRange && (
              <p role="alert" className="dt-amber dt-small">
                {days > MAX_DAYS ? "一次最多预览120天，请缩小日期范围。" : "请选择有效日期，结束日期不能早于开始日期。"}
              </p>
            )}
            <div className="dt-two">
              <label className="dt-field">
                <span>班次</span>
                <select aria-label="班次" value={shiftType} onChange={(e) => changeShift(e.target.value as ShiftType)}>
                  <option value="ops">运维</option>
                  <option value="support">支持</option>
                </select>
              </label>
              <label className="dt-field">
                <span>人员组</span>
                <select aria-label="人员组" value={group} onChange={(e) => changeGroup(e.target.value)}>
                  <option value="">{people ? "请选择人员组" : "加载同事…"}</option>
                  {groups.map((g) => (
                    <option key={g} value={g}>
                      {g}（{groupSize(g)}人）
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </section>

          <section className="dt-auto-sec">
            <h3>
              <Users size={16} className="dt-ic-blue" />
              参与人员
              <span>
                已选 {participants.length}/{members.length} 人
              </span>
            </h3>
            <div className="dt-people">
              {members.map((p) => {
                const on = !excluded.includes(p.id);
                return (
                  <label key={p.id} className={on ? "on" : ""}>
                    <input
                      type="checkbox"
                      aria-label={`参与排班：${p.name}`}
                      checked={on}
                      onChange={(e) => setExcluded((l) => (e.target.checked ? l.filter((id) => id !== p.id) : [...l, p.id]))}
                    />
                    {p.name}
                  </label>
                );
              })}
            </div>
            {members.length === 0 ? (
              <p className="dt-amber dt-small">{people ? "该人员组没有可参与的已审批人员。" : "加载中…"}</p>
            ) : (
              <div className="dt-people-tools">
                <button type="button" className="dt-link" onClick={() => setExcluded([])}>
                  全选
                </button>
                <button type="button" className="dt-link quiet" onClick={() => setExcluded(members.map((p) => p.id))}>
                  清空选择
                </button>
                <span>请假记录自动避让</span>
              </div>
            )}
          </section>

          <section className="dt-auto-sec">
            <h3>
              <Settings2 size={16} className="dt-ic-blue" />
              分配方式
            </h3>
            <div className="dt-choice" aria-label="分配方式">
              <button type="button" aria-pressed={!ordered} className={!ordered ? "on" : ""} onClick={() => setOrdered(false)}>
                智能均衡<small>推荐</small>
              </button>
              <button type="button" aria-pressed={ordered} className={ordered ? "on" : ""} onClick={() => setOrdered(true)}>
                固定轮转
              </button>
            </div>
            {ordered ? (
              <>
                <label className="dt-check top">
                  <input type="checkbox" checked={cont} onChange={(e) => setCont(e.target.checked)} />
                  自动衔接上次值班，遇到已有排班继续轮转
                </label>
                <label className="dt-field">
                  <span>{cont ? "轮转起点由历史排班确定" : "首位值班人"}</span>
                  <select aria-label="首位值班人" disabled={cont} value={order[0] || ""} onChange={(e) => firstPerson(Number(e.target.value))}>
                    {order.map((id) => (
                      <option key={id} value={id}>
                        {nameOf(id)}
                      </option>
                    ))}
                  </select>
                </label>
                <ol className="dt-order" aria-label="人员轮转顺序">
                  {order.map((id, i) => (
                    <li
                      key={id}
                      draggable
                      className={dragging === id ? "drag" : ""}
                      onDragStart={() => setDragging(id)}
                      onDragEnd={() => setDragging(null)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        move(order.indexOf(dragging ?? 0), i);
                        setDragging(null);
                      }}
                    >
                      <span className="dt-order-n">{i + 1}</span>
                      <span className="dt-order-name">{nameOf(id)}</span>
                      <button type="button" title="上移" aria-label={`上移${nameOf(id)}`} disabled={i === 0} onClick={() => move(i, i - 1)}>
                        <ArrowUp size={14} />
                      </button>
                      <button type="button" title="下移" aria-label={`下移${nameOf(id)}`} disabled={i === order.length - 1} onClick={() => move(i, i + 1)}>
                        <ArrowDown size={14} />
                      </button>
                    </li>
                  ))}
                </ol>
                <p className="dt-sub">拖动或上下移动调整顺序；请假人员会自动跳过。关闭自动衔接后，可手动指定首位。</p>
              </>
            ) : (
              preview && (
                <button type="button" className="dt-link" onClick={() => setSeed(newSeed())}>
                  <RefreshCw size={12} />
                  换一版均衡方案
                </button>
              )
            )}
          </section>

          <section className="dt-auto-sec">
            <h3>已有排班与日期规则</h3>
            <div className="dt-choice small">
              <button type="button" aria-pressed={fillOnly} className={fillOnly ? "on" : ""} onClick={() => setFillOnly(true)}>
                仅补空缺
              </button>
              <button type="button" aria-pressed={!fillOnly} className={!fillOnly ? "on" : ""} onClick={() => setFillOnly(false)}>
                重新安排
              </button>
            </div>
            <p className={`dt-small ${fillOnly ? "dt-muted" : "dt-amber"}`}>
              {fillOnly ? "保留现有安排，只补充未排班日期。" : "将替换本范围的当前班次；不排班及无人可用的日期会清空原安排。"}
            </p>
            <label className="dt-check">
              <input type="checkbox" checked={weekends} onChange={(e) => setWeekends(e.target.checked)} />
              安排周六日
            </label>
            <div className="dt-skip">
              <span className="dt-muted dt-small">指定不排班日期（选填）</span>
              <div className="dt-skip-add">
                <input type="date" aria-label="不排班日期" value={skipInput} min={start} max={end} onChange={(e) => setSkipInput(e.target.value)} />
                <button type="button" className="tk-btn" disabled={!skipInput} onClick={addSkip}>
                  添加
                </button>
              </div>
              {inRangeSkips.length > 0 && (
                <div className="dt-skip-chips">
                  {inRangeSkips.map((d) => (
                    <button key={d} type="button" aria-label={`移除不排班日期${d}`} onClick={() => setSkipDates((l) => l.filter((x) => x !== d))}>
                      {d} ×
                    </button>
                  ))}
                </div>
              )}
            </div>
            <p className="dt-faint dt-small">当前有 {skips.size} 天不新增安排</p>
          </section>
        </fieldset>

        <div className={`dt-auto-right ${mobileTab === "rules" ? "dt-wide-only" : ""}`}>
          <Preview
            preview={preview}
            start={validRange ? start : ""}
            end={validRange ? end : ""}
            members={participants}
            loading={previewing}
            error={previewErr}
            view={view}
            onView={setView}
            onRetry={() => setRetry((x) => x + 1)}
          />
        </div>
      </div>
    </Modal>
  );
}

function Preview({
  preview,
  start,
  end,
  members,
  loading,
  error,
  view,
  onView,
  onRetry,
}: {
  preview: AutoPreview | null;
  start: string;
  end: string;
  members: { id: number; name: string }[];
  loading: boolean;
  error: string;
  view: "calendar" | "list";
  onView: (v: "calendar" | "list") => void;
  onRetry: () => void;
}) {
  const plan = preview?.plan ?? [];
  const byDate = new Map(plan.map((i) => [i.date, i]));
  const counts = { assign: 0, keep: 0, excluded: 0, unavailable: 0 };
  const dist = new Map(members.map((m) => [m.id, { id: m.id, name: m.name, assigned: 0, kept: 0, weekend: 0 }]));
  const history = new Map((preview?.history_stats ?? []).map((s) => [s.user_id, s]));
  for (const i of plan) {
    if (i.action === "assign") counts.assign++;
    else if (i.action === "keep_existing") counts.keep++;
    else if (i.action === "unavailable") counts.unavailable++;
    else counts.excluded++;
    if (i.action !== "assign" && i.action !== "keep_existing") continue;
    const id = i.action === "keep_existing" ? i.prev_engineer_id || i.engineer_id : i.engineer_id;
    if (!id) continue;
    const row = dist.get(id) ?? { id, name: personOf(i) || "未指定", assigned: 0, kept: 0, weekend: 0 };
    if (i.action === "assign") row.assigned++;
    else row.kept++;
    if (isWeekend(i.date)) row.weekend++;
    dist.set(id, row);
  }
  const days: string[] = [];
  if (start && end && start <= end) {
    for (let d = weekStartOf(start); days.length < 126 && d <= end; d = addDays(d, 1)) days.push(d);
    while (days.length % 7) days.push(addDays(days[days.length - 1], 1));
  }
  const stats: [string, number, string][] = [
    ["新安排", counts.assign, "blue"],
    ["保留已有", counts.keep, ""],
    ["不排班 / 清空", counts.excluded, ""],
    ["待补班", counts.unavailable, counts.unavailable ? "amber" : ""],
  ];
  return (
    <section className="dt-pv" aria-label="排班预览">
      <div className="dt-pv-head">
        <div>
          <h3>
            <CalendarDays size={18} className="dt-ic-blue" />
            排班预览
          </h3>
          <p role="status">
            {loading ? "正在按最新规则更新预览…" : error ? "预览未生成，请重试" : preview ? `${start} 至 ${end} · 预览已就绪，尚未发布` : "选好日期与人员后，自动生成预览"}
          </p>
        </div>
        <div className="dt-pv-tools">
          {preview && (
            <span className="dt-pv-ready">
              <Check size={14} />
              预览就绪
            </span>
          )}
          <div className="dt-pv-toggle" aria-label="预览展示方式">
            {(
              [
                ["calendar", "日历"],
                ["list", "列表"],
              ] as const
            ).map(([v, label]) => (
              <button key={v} type="button" aria-pressed={view === v} className={view === v ? "on" : ""} onClick={() => onView(v)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="dt-pv-body" aria-busy={loading}>
        {error && (
          <div role="alert" className="dt-red-box dt-row-box">
            <span>{error}</span>
            <button type="button" className="dt-link red" onClick={onRetry}>
              <RefreshCw size={13} />
              重试预览
            </button>
          </div>
        )}
        <div className="dt-pv-stats">
          {stats.map(([label, n, color]) => (
            <div key={label}>
              <span>{label}</span>
              <b className={color}>
                {preview ? n : "—"}
                <small>天</small>
              </b>
            </div>
          ))}
        </div>
        {preview?.summary.rotation_basis && <p className="dt-pv-basis">{preview.summary.rotation_basis}</p>}
        {!!preview?.summary.warnings?.length && (
          <div role="status" className="dt-amber-box dt-scroll-box">
            {counts.unavailable > 0 && <p className="strong">{counts.unavailable} 天暂无可用人员，请先核对缺口。重新安排模式下，相应旧排班将被清空。</p>}
            {preview.summary.warnings.map((w, i) => (
              <p key={i}>{w}</p>
            ))}
          </div>
        )}
        {view === "calendar" ? (
          <div className="dt-pv-cal">
            <div className="dt-pv-wk">
              {"一二三四五六日".split("").map((w) => (
                <div key={w}>周{w}</div>
              ))}
            </div>
            <div className="dt-pv-grid">
              {days.map((d) => {
                const item = byDate.get(d);
                const inside = d >= start && d <= end;
                return (
                  <div key={d} title={item?.reason} className={`dt-pv-day ${!inside ? "out" : item ? tone(item.action) : "empty"}`}>
                    <div className="dt-pv-date">{d.endsWith("-01") ? `${Number(d.slice(5, 7))}/1` : d.slice(-2)}</div>
                    {inside && item && (
                      <>
                        <div className="dt-pv-who">{item.action === "assign" || item.action === "keep_existing" ? personOf(item) : ACTION[item.action]}</div>
                        <div className="dt-pv-act">{ACTION[item.action]}</div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
            {loading && (
              <div className="dt-pv-loading">
                <span>
                  <Loader2 size={17} className="dt-spin" />
                  更新排班预览
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="dt-pv-list" aria-label="每日排班列表">
            {!preview ? (
              <p className="dt-empty">{loading ? "正在生成每日安排…" : "暂无预览，请先选择参与人员。"}</p>
            ) : (
              plan.map((i) => (
                <div key={i.date} className="dt-pv-li">
                  <time>
                    {i.date}
                    <span>周{weekdayOf(i.date)}</span>
                  </time>
                  <div>
                    <b>{personOf(i) || "未安排"}</b>
                    {i.reason && <p>{i.reason}</p>}
                  </div>
                  <span className={`dt-pv-tag ${tone(i.action)}`}>{ACTION[i.action]}</span>
                </div>
              ))
            )}
          </div>
        )}
        {!!preview && (
          <section className="dt-pv-dist" aria-label="人员分配统计">
            <h4>
              <Users size={16} />
              人员分配<span>当前日期范围，含保留排班；“近28天”为历史值班参考</span>
            </h4>
            <table>
              <thead>
                <tr>
                  <th>人员</th>
                  <th>新安排</th>
                  <th>保留</th>
                  <th>合计</th>
                  <th>周末</th>
                  <th>近28天</th>
                </tr>
              </thead>
              <tbody>
                {[...dist.values()].map((r) => (
                  <tr key={r.id}>
                    <th>{r.name}</th>
                    <td>{r.assigned}</td>
                    <td>{r.kept}</td>
                    <td className="sum">{r.assigned + r.kept}</td>
                    <td>{r.weekend}</td>
                    <td className="muted" title="排班开始日前近28天的历史值班次数，均衡方案会计入总班次">
                      {history.get(r.id)?.duties ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </div>
    </section>
  );
}
