// 值班日历，照旧系统：当前值班三张卡、排班查询（今天到下月、可翻页、可选日期）、四个视图、电话值班安排
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Clock, Phone, Plus, RefreshCw } from "lucide-react";
import type { PortalUser } from "../api";
import Modal, { LoadError, useLoad } from "./Modal";
import { usePeople } from "./PersonSelect";
import LeaveGantt from "./LeaveGantt";
import SwapCenter from "./SwapCenter";
import { LeaveDialog, SwapDialog } from "./DutyDialogs";
import {
  SHIFT_HOURS,
  SHIFT_LABEL,
  SHIFT_SHORT,
  SHIFT_TYPES,
  fetchMine,
  fetchPhoneList,
  fetchRange,
  leaveLabel,
  leavesOf,
  moveRange,
  nowBJ,
  phoneMonths,
  presetRange,
  rangeDays,
  rangeError,
  weekdayOf,
  type DutyRange,
  type Leave,
  type Preset,
  type Shift,
} from "./api";

type Tab = "calendar" | "mine" | "leave" | "swap";
const TABS: [Tab, string][] = [
  ["calendar", "值班日历"],
  ["mine", "我的排班"],
  ["leave", "请假视图"],
  ["swap", "换班中心"],
];
const PRESETS: [Preset, string][] = [
  ["today", "今天"],
  ["week", "本周"],
  ["nextWeek", "下周"],
  ["month", "本月"],
  ["nextMonth", "下月"],
];
const md = (d: string) => d.slice(5).replace("-", "/");
const wk = (d: string) => `周${weekdayOf(d)}`;

export default function CalendarView({ me, switcher }: { me: PortalUser; switcher: ReactNode }) {
  const [clock, setClock] = useState(nowBJ);
  const [rev, setRev] = useState(0);
  const [range, setRange] = useState<DutyRange>(() => presetRange("week"));
  const [tab, setTab] = useState<Tab>("calendar");
  const [day, setDay] = useState("");
  const [swapFrom, setSwapFrom] = useState<Shift | null>(null);
  const [leave, setLeave] = useState<{ leave?: Leave; start?: string; end?: string } | null>(null);
  const people = usePeople();
  const bad = rangeError(range);
  const months = phoneMonths(range);

  const refresh = () => {
    setClock(nowBJ());
    setRev((n) => n + 1);
  };
  // 每分钟、切回这个窗口时刷新（别人也会换班、请假）
  useEffect(() => {
    const tick = () => document.visibilityState !== "hidden" && refresh();
    const t = setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", tick);
    };
  }, []);
  useEffect(() => setDay(""), [range.start, range.end]);

  const cal = useLoad(bad ? null : () => fetchRange(range.start, range.end), [range.start, range.end, rev]);
  const mine = useLoad(bad ? null : () => fetchMine(range.start, range.end), [range.start, range.end, rev]);
  const current = useLoad(() => fetchRange(clock.supportDate, clock.today), [clock.supportDate, clock.today, rev]);
  const phones = useLoad(
    months.length ? () => fetchPhoneList(Number(months[0].slice(0, 4)), Number(months[months.length - 1].slice(0, 4))) : null,
    [months.join(), rev],
  );

  const shifts = cal.data?.shifts ?? [];
  const leaves = cal.data?.leaves ?? [];
  const myShifts = useMemo(
    () => [...(mine.data ?? [])].sort((a, b) => a.date.localeCompare(b.date) || SHIFT_TYPES.indexOf(a.shift_type) - SHIFT_TYPES.indexOf(b.shift_type)),
    [mine.data],
  );
  const conflicts = shifts.filter((s) => s.date >= range.start && s.date <= range.end && s.engineer_id && leavesOf(s, leaves).length > 0).length;
  const curPhone = current.data?.phone_duty.find((p) => p.year_month === clock.month);
  const openLeave = (start = "", end = start) => setLeave({ start, end });

  return (
    <div className="dt-view">
      <div className="dt-head">
        {switcher}
        <div className="dt-head-acts">
          <button className="tk-btn dt-tall" onClick={refresh}>
            <RefreshCw size={14} />
            刷新
          </button>
          <button className="tk-btn primary dt-tall" onClick={() => openLeave()}>
            <Plus size={14} />
            登记请假
          </button>
        </div>
      </div>

      <section className="dt-now" aria-label="当前值班">
        <div className="dt-now-head">
          <h2>当前值班</h2>
          <span>
            {clock.today} {wk(clock.today)} · 北京时间
          </span>
        </div>
        {current.error && <LoadError message={`当前排班暂不可用：${current.error}`} retry={current.retry} />}
        <div className="dt-now-cards">
          {SHIFT_TYPES.map((type) => {
            const date = type === "support" ? clock.supportDate : clock.today;
            const s = current.data?.shifts.find((x) => x.date === date && x.shift_type === type);
            const clash = s && s.engineer_id && current.data ? leavesOf(s, current.data.leaves).length > 0 : false;
            return (
              <article key={type} className="dt-card dt-now-card" aria-label={`当前${SHIFT_LABEL[type]}值班`}>
                <div className="dt-now-top">
                  <span>{SHIFT_LABEL[type]}</span>
                  <Clock size={15} className={`dt-ic t-${type}`} aria-hidden />
                </div>
                <p className={`dt-now-name ${s?.engineer_id ? "" : "none"}`}>
                  {current.loading ? "加载中…" : current.error ? "暂不可用" : s?.engineer || "未安排"}
                </p>
                <p className="dt-now-sub">
                  {md(date)} {SHIFT_HOURS[type]}
                </p>
                {clash && <p className="dt-now-warn">值班时段存在请假，请协调</p>}
              </article>
            );
          })}
          <article className="dt-card dt-now-card dt-now-phone" aria-label="当前电话值班">
            <div className="dt-now-top">
              <span>电话值班 · {clock.month}</span>
              <Phone size={15} className="dt-ic t-phone" aria-hidden />
            </div>
            <p className={`dt-now-name ${curPhone?.engineer_id ? "" : "none"}`}>
              {current.loading ? "加载中…" : current.error ? "暂不可用" : curPhone?.engineer || "未安排"}
            </p>
            <p className="dt-now-sub">{curPhone?.note || "按月安排，独立于日常班次"}</p>
          </article>
        </div>
      </section>

      <section className="dt-card dt-query" aria-label="排班查询">
        <div className="dt-query-top">
          <div className="dt-presets">
            {PRESETS.map(([key, label]) => {
              const p = presetRange(key, clock.today);
              const on = p.start === range.start && p.end === range.end;
              return (
                <button key={key} type="button" aria-pressed={on} className={on ? "on" : ""} onClick={() => setRange(p)}>
                  {label}
                </button>
              );
            })}
          </div>
          <div className="dt-pager">
            <button type="button" aria-label="上一个排班期间" disabled={Boolean(bad)} onClick={() => setRange(moveRange(range, -1))}>
              <ChevronLeft size={16} />
            </button>
            <button type="button" aria-label="下一个排班期间" disabled={Boolean(bad)} onClick={() => setRange(moveRange(range, 1))}>
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        <div className="dt-query-dates">
          <label className="dt-field">
            <span>开始日期</span>
            <input type="date" aria-label="排班开始日期" value={range.start} onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))} />
          </label>
          <label className="dt-field">
            <span>结束日期</span>
            <input type="date" aria-label="排班结束日期" value={range.end} onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))} />
          </label>
        </div>
        {bad ? (
          <p role="alert" className="dt-query-bad">
            {bad}
          </p>
        ) : (
          <div className="dt-query-sum">
            <span>
              <CalendarDays size={13} />
              {range.start} 至 {range.end}
            </span>
            <span>{mine.loading ? "我的排班加载中…" : mine.error ? "我的排班暂不可用" : `我的排班 ${myShifts.length} 次`}</span>
            {!cal.loading && !cal.error && conflicts > 0 && <span className="dt-amber">{conflicts} 个班次存在请假冲突</span>}
          </div>
        )}
      </section>

      <section className="dt-views" aria-label="值班视图">
        <div className="dt-seg" aria-label="切换值班视图">
          {TABS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={tab === key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </div>

        {tab === "calendar" || tab === "leave" ? (
          bad ? (
            <p className="dt-empty">请先调整日期范围</p>
          ) : cal.error ? (
            <LoadError message={`所选期间排班加载失败：${cal.error}`} retry={cal.retry} />
          ) : cal.loading ? (
            <p role="status" className="dt-card dt-empty">
              正在加载所选期间排班…
            </p>
          ) : tab === "calendar" ? (
            <>
              <Board range={range} shifts={shifts} leaves={leaves} today={clock.today} onDay={setDay} />
              <p className="dt-foot-hint">点击日期查看备注和完整安排。技术支持 08:30 至次日 08:30；运维 00:00 至次日 00:00。</p>
            </>
          ) : (
            <LeaveGantt
              leaves={leaves}
              people={people}
              range={range}
              me={me}
              today={clock.today}
              onCreate={openLeave}
              onEdit={(l) => setLeave({ leave: l })}
            />
          )
        ) : tab === "mine" ? (
          bad ? (
            <p className="dt-empty">请先调整日期范围</p>
          ) : mine.error ? (
            <LoadError message={`我的排班加载失败：${mine.error}`} retry={mine.retry} />
          ) : mine.loading ? (
            <p role="status" className="dt-empty">
              正在加载我的排班…
            </p>
          ) : (
            <div className="dt-mine">
              <h3>我的排班 · {myShifts.length} 次</h3>
              {myShifts.length === 0 ? (
                <p className="dt-empty-line">当前范围暂无排班。</p>
              ) : (
                myShifts.map((s) => (
                  <div key={s.id} className="dt-mine-item">
                    <div className="dt-mine-top">
                      <b>
                        {s.date}（{wk(s.date)}）
                      </b>
                      <span>{SHIFT_SHORT[s.shift_type]}</span>
                    </div>
                    <div className="dt-mine-sub">
                      <span>
                        {s.note || "无备注"} · {s.engineer || "未指定"}
                      </span>
                      {s.date >= clock.today && (
                        <button type="button" className="dt-link-green" onClick={() => setSwapFrom(s)}>
                          申请换班
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )
        ) : (
          <SwapCenter me={me} rev={rev} onChanged={refresh} />
        )}
      </section>

      {!bad && (
        <section className="dt-card dt-phones" aria-label="电话值班安排">
          <div className="dt-phones-head">
            <h2>电话值班安排</h2>
            <span>所选月份及相邻月份</span>
          </div>
          {phones.error ? (
            <LoadError message={`电话值班安排加载失败：${phones.error}`} retry={phones.retry} />
          ) : phones.loading ? (
            <p role="status" className="dt-faint">
              加载中…
            </p>
          ) : (
            <div className="dt-phones-grid">
              {months.map((m) => {
                const p = phones.data?.find((x) => x.year_month === m);
                return (
                  <div key={m} className="dt-phones-item">
                    <div>
                      <span>{m}</span>
                      <b className={p?.engineer_id ? "" : "none"}>{p?.engineer || "未安排"}</b>
                    </div>
                    {p?.note && <p>{p.note}</p>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {day && (
        <Modal
          title={`${day} ${wk(day)} · 值班详情`}
          size="xl"
          onClose={() => setDay("")}
          footer={
            <>
              <button className="tk-btn" onClick={() => setDay("")}>
                关闭
              </button>
              <button
                className="tk-btn primary"
                onClick={() => {
                  const d = day;
                  setDay("");
                  openLeave(d);
                }}
              >
                登记本人请假
              </button>
            </>
          }
        >
          {cal.loading ? (
            <p role="status" className="dt-empty">
              正在更新值班详情…
            </p>
          ) : cal.error ? (
            <LoadError message={cal.error} retry={cal.retry} />
          ) : (
            <div className="dt-dayd">
              {SHIFT_TYPES.map((type) => {
                const s = shifts.find((x) => x.date === day && x.shift_type === type);
                const clash = s && s.engineer_id ? leavesOf(s, leaves) : [];
                return (
                  <article key={type} className="dt-dayd-box">
                    <p className="dt-dayd-label">
                      {SHIFT_LABEL[type]} · {SHIFT_HOURS[type]}
                    </p>
                    <p className="dt-dayd-name">{s?.engineer || "未排班"}</p>
                    {s?.note && <p className="dt-dayd-note">{s.note}</p>}
                    {clash.length > 0 && <p className="dt-amber dt-small">值班时段存在请假：{clash.map((l) => `${l.start_date} 至 ${l.end_date}`).join("、")}</p>}
                  </article>
                );
              })}
              <section>
                <h3 className="dt-dayd-h">当日请假</h3>
                {leaves.filter((l) => l.start_date <= day && l.end_date >= day).length === 0 ? (
                  <p className="dt-faint">无请假记录</p>
                ) : (
                  leaves
                    .filter((l) => l.start_date <= day && l.end_date >= day)
                    .map((l) => (
                      <p key={l.id} className="dt-dayd-leave">
                        {l.user_name} · {leaveLabel(l.type)}
                        {l.note ? ` · ${l.note}` : ""}
                      </p>
                    ))
                )}
              </section>
            </div>
          )}
        </Modal>
      )}
      {swapFrom && (
        <SwapDialog
          me={me}
          shift={swapFrom}
          onClose={() => setSwapFrom(null)}
          onDone={() => {
            setSwapFrom(null);
            setTab("swap");
            refresh();
          }}
        />
      )}
      {leave && (
        <LeaveDialog
          me={me}
          canSelectUser={false}
          leave={leave.leave}
          start={leave.start}
          end={leave.end}
          onClose={() => setLeave(null)}
          onSaved={() => {
            setLeave(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function Board({ range, shifts, leaves, today, onDay }: { range: DutyRange; shifts: Shift[]; leaves: Leave[]; today: string; onDay: (d: string) => void }) {
  const single = range.start === range.end;
  const at = new Map(shifts.map((s) => [`${s.date}:${s.shift_type}`, s]));
  return (
    <div className={`dt-board ${single ? "single" : ""}`} aria-label="值班日历排班">
      {!single && (
        <div className="dt-board-wk" aria-hidden>
          {"一二三四五六日".split("").map((w, i) => (
            <div key={w} className={i > 4 ? "we" : ""}>
              周{w}
            </div>
          ))}
        </div>
      )}
      <div className="dt-board-grid">
        {rangeDays(range, !single).map((d) => {
          const active = d >= range.start && d <= range.end;
          const dayLeaves = leaves.filter((l) => l.start_date <= d && l.end_date >= d);
          return (
            <article key={d} aria-label={`${d}排班`} className={`dt-bday ${active ? "" : "out"} ${active && d === today ? "today" : ""}`}>
              <button type="button" className="dt-bday-date" disabled={!active} aria-label={`查看${d}值班详情`} onClick={() => onDay(d)}>
                <span>
                  {md(d)}
                  <small>{wk(d)}</small>
                </span>
                {d === today && <em>今天</em>}
              </button>
              {active && (
                <>
                  <div className="dt-bday-shifts">
                    {SHIFT_TYPES.map((type) => {
                      const s = at.get(`${d}:${type}`);
                      const clash = s && s.engineer_id ? leavesOf(s, leaves).length > 0 : false;
                      return (
                        <div key={type} className="dt-bslot">
                          <p className={`dt-bslot-label t-${type}`}>{SHIFT_LABEL[type]}</p>
                          <p className={`dt-bslot-name ${s?.engineer_id ? "" : "none"}`} title={s?.engineer}>
                            {s?.engineer || "未排班"}
                          </p>
                          {clash && <p className="dt-bslot-clash">请假冲突</p>}
                        </div>
                      );
                    })}
                  </div>
                  {dayLeaves.length > 0 && <p className="dt-bday-leaves">请假：{dayLeaves.map((l) => `${l.user_name}（${leaveLabel(l.type)}）`).join("、")}</p>}
                </>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
