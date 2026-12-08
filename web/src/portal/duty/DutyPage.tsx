// 值班排班：上面是现在谁值班，下面按月看值班表、我的班、请假、换班；排班管理员在这里排班、导入、自动排班、定电话值班
import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Phone, TriangleAlert } from "lucide-react";
import { fetchPortalMe, type PortalUser } from "../api";
import PortalGate from "../PortalGate";
import {
  SHIFT_HOURS,
  SHIFT_LABEL,
  SHIFT_TYPES,
  addDays,
  addMonth,
  canAutoSchedule,
  canManageDuty,
  fetchRange,
  fetchSwaps,
  isWeekend,
  leavesOf,
  monthGrid,
  monthLabel,
  nowBJ,
  type DutyView,
  type Leave,
  type Shift,
  type ShiftType,
} from "./api";
import DayDialog from "./DayDialog";
import { LeaveDialog, PhoneDialog, ImportDialog, SwapDialog } from "./DutyDialogs";
import { LeaveList, MyShifts, SwapCenter } from "./DutyLists";
import AutoDialog from "./AutoDialog";
import "../portal.css";
import "./duty.css";

type Tab = "calendar" | "mine" | "leave" | "swap";
const TABS: [Tab, string][] = [
  ["calendar", "值班表"],
  ["mine", "我的班"],
  ["leave", "请假"],
  ["swap", "换班"],
];

export default function DutyPage({ notify }: { notify: (text: string) => void }) {
  const [me, setMe] = useState<PortalUser | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("calendar");
  const [month, setMonth] = useState(() => nowBJ().month);
  const [view, setView] = useState<DutyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<DutyView | null>(null);
  const [rev, setRev] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const [day, setDay] = useState<string | null>(null);
  const [leave, setLeave] = useState<{ leave?: Leave; start?: string } | null>(null);
  const [swapFrom, setSwapFrom] = useState<Shift | null>(null);
  const [dialog, setDialog] = useState<"phone" | "import" | "auto" | null>(null);

  const manage = canManageDuty(me);
  const anyLeave = canAutoSchedule(me);
  const refresh = useCallback(() => setRev((n) => n + 1), []);
  const clock = nowBJ();
  const days = monthGrid(month);

  const loadMe = useCallback(() => {
    setGateError(null);
    fetchPortalMe(true)
      .then(setMe)
      .catch((e: Error) => setGateError(e.message));
  }, []);
  useEffect(loadMe, [loadMe]);

  useEffect(() => {
    let stop = false;
    setError(null);
    fetchRange(days[0], days[days.length - 1])
      .then((v) => !stop && setView(v))
      .catch((e: Error) => !stop && setError(e.message));
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, rev]);

  // 现在谁值班：昨天到明天（凌晨 08:30 前技术支持班还算昨天的）
  useEffect(() => {
    const t = nowBJ().today;
    fetchRange(addDays(t, -1), addDays(t, 1))
      .then(setCurrent)
      .catch(() => setCurrent(null));
    if (me)
      fetchSwaps()
        .then((l) => setWaiting(l.filter((s) => s.status === "pending" && s.target_user_id === me.id).length))
        .catch(() => {});
  }, [rev, me]);

  // 每分钟刷新一次（换班、请假别人也会改）
  useEffect(() => {
    const t = setInterval(() => !document.hidden && refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  const changed = (text?: string) => {
    if (text) notify(text);
    refresh();
  };
  const shiftAt = (v: DutyView | null, date: string, type: ShiftType) => v?.shifts.find((s) => s.date === date && s.shift_type === type);
  const phoneOf = (v: DutyView | null, ym: string) => v?.phone_duty.find((p) => p.year_month === ym);

  if (!me) return <PortalGate what="值班排班" oldPath="/duty" error={gateError} onRetry={loadMe} />;

  const showMonth = tab === "calendar" || tab === "leave";
  const monthPhone = phoneOf(view, month);
  return (
    <div className="page-panel dt-page">
      <div className="dt-now">
        {SHIFT_TYPES.map((type) => {
          const date = type === "support" ? clock.supportDate : clock.today;
          const s = shiftAt(current, date, type);
          const clash = s && current ? leavesOf(s, current.leaves).length > 0 : false;
          return (
            <div key={type} className={`dt-now-item t-${type}`}>
              <span className="dt-now-label">现在 · {SHIFT_LABEL[type]}</span>
              <b className={s?.engineer ? "" : "muted"}>{current ? s?.engineer || "没排" : "…"}</b>
              <span className="dt-now-sub">
                {clash ? (
                  <span className="dt-warn">
                    <TriangleAlert size={12} /> 这个班有人请假，要协调
                  </span>
                ) : (
                  SHIFT_HOURS[type]
                )}
              </span>
            </div>
          );
        })}
        <div className="dt-now-item t-phone">
          <span className="dt-now-label">
            <Phone size={12} /> 本月电话值班
          </span>
          <b className={phoneOf(current, clock.month)?.engineer ? "" : "muted"}>{current ? phoneOf(current, clock.month)?.engineer || "没排" : "…"}</b>
          <span className="dt-now-sub">{phoneOf(current, clock.month)?.note || "按月安排"}</span>
        </div>
      </div>

      <div className="dt-bar">
        <div className="tabs group-tabs dt-tabs">
          {TABS.map(([k, label]) => (
            <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
              {label}
              {k === "swap" && waiting > 0 && <span className="tab-count">{waiting}</span>}
            </button>
          ))}
        </div>
        {showMonth && (
          <div className="dt-month">
            <button className="dt-icon-btn" title="上个月" onClick={() => setMonth(addMonth(month, -1).slice(0, 7))}>
              <ChevronLeft size={17} />
            </button>
            <b>{monthLabel(month)}</b>
            <button className="dt-icon-btn" title="下个月" onClick={() => setMonth(addMonth(month, 1).slice(0, 7))}>
              <ChevronRight size={17} />
            </button>
            {month !== clock.month && (
              <button className="link" onClick={() => setMonth(clock.month)}>
                回到本月
              </button>
            )}
          </div>
        )}
        <div className="dt-actions">
          <button className="tk-btn" onClick={() => setLeave({})}>
            登记请假
          </button>
          {manage && (
            <button className="tk-btn" onClick={() => setDialog("phone")}>
              电话值班
            </button>
          )}
          {manage && (
            <button className="tk-btn" onClick={() => setDialog("import")}>
              Excel 导入
            </button>
          )}
          {anyLeave && (
            <button className="tk-btn primary" onClick={() => setDialog("auto")}>
              自动排班
            </button>
          )}
        </div>
      </div>

      <div className="dt-body">
        {tab === "calendar" && (
          <>
            {error && <p className="error pad">加载失败：{error}</p>}
            {showMonth && monthPhone && (
              <p className="dt-phone-line">
                <Phone size={13} /> {monthLabel(month)}电话值班：<b>{monthPhone.engineer}</b>
                {monthPhone.note && <span className="muted">（{monthPhone.note}）</span>}
              </p>
            )}
            <div className="dt-cal" role="grid" aria-label={`${monthLabel(month)}值班表`}>
              {"一二三四五六日".split("").map((w, i) => (
                <div key={w} className={`dt-wk ${i > 4 ? "we" : ""}`}>周{w}</div>
              ))}
              {days.map((d) => {
                const onLeave = view?.leaves.filter((l) => l.start_date <= d && l.end_date >= d) ?? [];
                return (
                  <button
                    key={d}
                    className={`dt-day ${d.slice(0, 7) !== month ? "other" : ""} ${d === clock.today ? "today" : ""} ${isWeekend(d) ? "we" : ""}`}
                    onClick={() => setDay(d)}
                  >
                    <span className="dt-date">
                      {Number(d.slice(8))}
                      {d === clock.today && <em>今天</em>}
                    </span>
                    {SHIFT_TYPES.map((type) => {
                      const s = shiftAt(view, d, type);
                      const clash = s && view ? leavesOf(s, view.leaves).length > 0 : false;
                      return (
                        <span key={type} className={`dt-slot t-${type} ${s && me && s.engineer_id === me.id ? "mine" : ""} ${s?.engineer ? "" : "none"}`}>
                          <i>{type === "support" ? "支持" : "运维"}</i>
                          <span className="dt-who">{view ? s?.engineer || "—" : ""}</span>
                          {clash && <TriangleAlert size={12} className="dt-clash" aria-label="这个班有人请假" />}
                        </span>
                      );
                    })}
                    {onLeave.length > 0 && (
                      <span className="dt-leaves" title={onLeave.map((l) => l.user_name).join("、")}>
                        {onLeave.length <= 2 ? `${onLeave.map((l) => l.user_name).join("、")} 请假` : `${onLeave.length} 人请假`}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="dt-hint">
              点某一天看详情{manage ? "、改排班" : "、找人换班、登记请假"}。{view?.shifts.some((s) => s.engineer_id === me.id) ? "你的班用颜色标出来了。" : ""}
            </p>
          </>
        )}
        {tab === "mine" && me && <MyShifts me={me} rev={rev} onSwap={setSwapFrom} />}
        {tab === "leave" && me && (
          <LeaveList me={me} canAll={anyLeave} view={view} error={error} month={month} onEdit={(l) => setLeave({ leave: l })} onNew={() => setLeave({})} />
        )}
        {tab === "swap" && me && <SwapCenter me={me} manage={anyLeave} rev={rev} onChanged={changed} />}
      </div>

      {day && view && me && (
        <DayDialog
          day={day}
          view={view}
          me={me}
          manage={manage}
          onClose={() => setDay(null)}
          onChanged={changed}
          onLeave={(start) => {
            setDay(null);
            setLeave({ start });
          }}
          onSwap={(s) => {
            setDay(null);
            setSwapFrom(s);
          }}
        />
      )}
      {leave && me && <LeaveDialog me={me} canAll={anyLeave} leave={leave.leave} start={leave.start} onClose={() => setLeave(null)} onSaved={(t) => { setLeave(null); changed(t); }} />}
      {swapFrom && me && <SwapDialog me={me} shift={swapFrom} onClose={() => setSwapFrom(null)} onDone={() => { setSwapFrom(null); setTab("swap"); changed("换班请求已发出，对方同意后两个班自动对调"); }} />}
      {dialog === "phone" && <PhoneDialog month={month} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); changed("电话值班已保存"); }} />}
      {dialog === "import" && <ImportDialog onClose={() => setDialog(null)} onDone={(t) => { setDialog(null); changed(t); }} />}
      {dialog === "auto" && <AutoDialog month={month} onClose={() => setDialog(null)} onDone={(t) => { setDialog(null); changed(t); }} />}
    </div>
  );
}
