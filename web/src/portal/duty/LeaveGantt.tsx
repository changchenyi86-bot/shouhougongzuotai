// 请假视图，照旧系统：按组织分组，一人一行横条；点日期带入请假日期，在自己这一行拖空白处选请假范围，点自己的横条改请假
import { useEffect, useMemo, useRef, useState } from "react";
import type { PortalPerson, PortalUser } from "../api";
import { addDays, daysBetween, leaveLabel, weekdayOf, type DutyRange, type Leave } from "./api";

const UNKNOWN = "未分组";
type Bar = { leave: Leave; offset: number; span: number };
type Row = { id: number; name: string; bars: Bar[] };

export default function LeaveGantt({
  leaves,
  people,
  range,
  me,
  today,
  onCreate,
  onEdit,
}: {
  leaves: Leave[];
  people: PortalPerson[] | null;
  range: DutyRange;
  me: PortalUser;
  today: string;
  onCreate: (start: string, end: string) => void;
  onEdit: (leave: Leave) => void;
}) {
  const days = useMemo(() => {
    const list: string[] = [];
    for (let d = range.start; d <= range.end; d = addDays(d, 1)) list.push(d);
    return list;
  }, [range.start, range.end]);
  const total = days.length;

  const bars = useMemo(
    () =>
      leaves
        .filter((l) => l.start_date <= range.end && l.end_date >= range.start)
        .map((leave) => {
          const from = leave.start_date > range.start ? leave.start_date : range.start;
          const to = leave.end_date < range.end ? leave.end_date : range.end;
          return { leave, offset: daysBetween(range.start, from), span: daysBetween(from, to) + 1, from, to };
        })
        .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.leave.user_name.localeCompare(b.leave.user_name, "zh-CN")),
    [leaves, range.start, range.end],
  );

  const sections = useMemo(() => {
    const orgOf = new Map<number, string>();
    for (const p of people ?? []) if (p.id !== me.id) orgOf.set(p.id, (p.org_group || "").trim() || UNKNOWN);
    orgOf.set(me.id, (me.org_group || "").trim() || UNKNOWN);
    const orgs = new Map<string, Map<number, Row>>();
    const rowOf = (org: string, id: number, name: string) => {
      const rows = orgs.get(org) ?? new Map<number, Row>();
      orgs.set(org, rows);
      const row = rows.get(id) ?? { id, name, bars: [] };
      rows.set(id, row);
      return row;
    };
    for (const b of bars) rowOf(orgOf.get(b.leave.user_id) ?? UNKNOWN, b.leave.user_id, b.leave.user_name).bars.push(b);
    rowOf(orgOf.get(me.id) ?? UNKNOWN, me.id, me.name);
    return [...orgs.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], "zh-CN"))
      .map(([org, rows]) => ({ org, rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN")) }));
  }, [bars, people, me]);

  // 在自己这一行拖出请假范围
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const lane = useRef<HTMLDivElement | null>(null);
  const indexAt = (x: number) => {
    const r = lane.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return 0;
    return Math.min(total - 1, Math.max(0, Math.floor(((x - r.left) / r.width) * total)));
  };
  useEffect(() => {
    if (!drag) return;
    const move = (e: MouseEvent) => setDrag((d) => (d ? { ...d, to: indexAt(e.clientX) } : d));
    const up = () => {
      const a = Math.min(drag.from, drag.to);
      const b = Math.max(drag.from, drag.to);
      setDrag(null);
      onCreate(days[a], days[b]);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag, days]);
  const lo = drag ? Math.min(drag.from, drag.to) : -1;
  const hi = drag ? Math.max(drag.from, drag.to) : -1;
  const cols = { gridTemplateColumns: `repeat(${total}, minmax(32px, 1fr))` };

  return (
    <div className="dt-gantt-wrap">
      <div className="dt-card">
        <h3 className="dt-card-title">请假视图</h3>
        <p className="dt-sub">
          当前范围共 {bars.length} 条请假记录，涉及 {new Set(bars.map((b) => b.leave.user_id)).size} 人，按天粒度展示。
          {people ? "" : " 组织信息加载中，未匹配成员将归入“未分组”。"} 点击下方日期可直接带入请假日期。 在本人这一行拖动空白区域可直接选择请假范围。
        </p>
        {drag && (
          <p className="dt-drag-tip">
            已选择：{days[lo]} ~ {days[hi]}
          </p>
        )}
      </div>
      <div className="dt-card dt-gantt-card">
        <div className="dt-gantt-scroll">
          <div className="dt-gantt">
            <div className="dt-g-row dt-g-head">
              <div className="dt-g-name">维度 / 对象</div>
              <div className="dt-g-days" style={cols}>
                {days.map((d) => (
                  <button key={d} type="button" className={d === today ? "today" : ""} title={`发起 ${d} 请假`} onClick={() => onCreate(d, d)}>
                    <b>{d.slice(5)}</b>
                    <span>周{weekdayOf(d)}</span>
                  </button>
                ))}
              </div>
            </div>
            {sections.map((s) => (
              <div key={s.org} className="dt-g-section">
                <div className="dt-g-row dt-g-org">
                  <div className="dt-g-name">{s.org}</div>
                  <div />
                </div>
                {s.rows.map((row) => {
                  const mine = row.id === me.id;
                  return (
                    <div key={row.id} className="dt-g-row">
                      <div className="dt-g-name dt-g-person">
                        <b>{row.name}</b>
                        {mine && <span className="dt-g-hint">拖动本行空白区域可发起请假</span>}
                      </div>
                      <div
                        ref={mine ? lane : undefined}
                        className={`dt-g-lane ${mine ? "mine" : ""}`}
                        onMouseDown={(e) => {
                          if (!mine || (e.target as HTMLElement).closest("[data-leave-bar]")) return;
                          e.preventDefault();
                          const i = indexAt(e.clientX);
                          setDrag({ from: i, to: i });
                        }}
                      >
                        <div className="dt-g-grid" style={cols}>
                          {days.map((d, i) => (
                            <i key={d} className={`${d === today ? "today" : ""} ${mine && i >= lo && i <= hi ? "sel" : ""}`} />
                          ))}
                        </div>
                        {mine && drag && (
                          <div className="dt-g-selbox" style={{ left: `${(lo / total) * 100}%`, width: `${((hi - lo + 1) / total) * 100}%` }} />
                        )}
                        <div className="dt-g-bars">
                          {row.bars.map(({ leave: l, offset, span }) => (
                            <div key={l.id} className="dt-g-bar-line">
                              <div
                                data-leave-bar
                                className={`dt-g-bar t-${["annual", "sick", "personal"].includes(l.type) ? l.type : "other"} ${mine ? "mine" : ""}`}
                                style={{ left: `${(offset / total) * 100}%`, width: `${(span / total) * 100}%` }}
                                title={`${l.user_name} · ${leaveLabel(l.type)}\n${l.start_date} ~ ${l.end_date}${l.note ? `\n${l.note}` : ""}`}
                                onMouseDown={(e) => mine && e.stopPropagation()}
                                onClick={() => mine && onEdit(l)}
                              >
                                <span>
                                  {l.user_name} · {leaveLabel(l.type)}
                                  {l.note ? ` · ${l.note}` : ""}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
