// 某一天的值班：两个班是谁、有没有人请假；自己的班能找人换，排班管理员能直接改人
import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { PortalUser } from "../api";
import PersonSelect from "./PersonSelect";
import { SHIFT_HOURS, SHIFT_LABEL, SHIFT_TYPES, deleteShift, leaveLabel, leavesOf, nowBJ, saveShift, shortDay, weekdayOf, type DutyView, type Shift, type ShiftType } from "./api";

interface Props {
  day: string;
  view: DutyView;
  me: PortalUser;
  manage: boolean;
  onClose: () => void;
  onChanged: (text?: string) => void;
  onLeave: (start: string) => void;
  onSwap: (s: Shift) => void;
}

export default function DayDialog({ day, view, me, manage, onClose, onChanged, onLeave, onSwap }: Props) {
  const [busy, setBusy] = useState(false);
  const onLeaveToday = view.leaves.filter((l) => l.start_date <= day && l.end_date >= day);
  const past = day < nowBJ().today;
  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={`dialog tk-dialog pt-form-dialog dt-dialog dt-day-dialog ${busy ? "tk-form-busy" : ""}`} role="dialog" aria-label={`${day} 值班`}>
        <h3>
          {shortDay(day)} 周{weekdayOf(day)}
        </h3>
        {SHIFT_TYPES.map((type) => (
          <ShiftBlock
            key={type}
            day={day}
            type={type}
            view={view}
            me={me}
            manage={manage}
            past={past}
            setBusy={setBusy}
            onChanged={onChanged}
            onSwap={onSwap}
          />
        ))}
        <div className="dt-sec">
          <h4>这天请假</h4>
          {onLeaveToday.length ? (
            <ul className="dt-plain">
              {onLeaveToday.map((l) => (
                <li key={l.id}>
                  {l.user_name} · {leaveLabel(l.type)}
                  {l.start_date !== l.end_date && (
                    <span className="muted">
                      （{shortDay(l.start_date)} 到 {shortDay(l.end_date)}）
                    </span>
                  )}
                  {l.note && <span className="muted"> · {l.note}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">没有人请假</p>
          )}
        </div>
        <div className="dialog-actions">
          <button className="tk-btn" onClick={() => onLeave(day)} disabled={busy}>
            这天我要请假
          </button>
          <button className="tk-btn primary" onClick={onClose} disabled={busy}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

function ShiftBlock({
  day,
  type,
  view,
  me,
  manage,
  past,
  setBusy,
  onChanged,
  onSwap,
}: {
  day: string;
  type: ShiftType;
  view: DutyView;
  me: PortalUser;
  manage: boolean;
  past: boolean;
  setBusy: (b: boolean) => void;
  onChanged: (text?: string) => void;
  onSwap: (s: Shift) => void;
}) {
  const s = view.shifts.find((x) => x.date === day && x.shift_type === type);
  const [who, setWho] = useState(s?.engineer_id ?? 0);
  const [note, setNote] = useState(s?.note ?? "");
  const [err, setErr] = useState<string | null>(null);
  const clash = s ? leavesOf(s, view.leaves) : [];
  const dirty = who !== (s?.engineer_id ?? 0) || note.trim() !== (s?.note ?? "");

  const save = () => {
    setBusy(true);
    setErr(null);
    const job = !who && s ? deleteShift(s.id) : saveShift(day, type, who, note.trim());
    job
      .then(() => onChanged(`${SHIFT_LABEL[type]}班已${who ? "改好" : "清空"}`))
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <div className={`dt-shift t-${type}`}>
      <div className="dt-shift-head">
        <span className="dt-shift-type">{SHIFT_LABEL[type]}</span>
        <span className="muted">{SHIFT_HOURS[type]}</span>
      </div>
      {manage ? (
        <div className="dt-shift-edit">
          <PersonSelect value={who} empty="空着" onChange={(id) => setWho(id)} />
          <input value={note} maxLength={200} placeholder="备注（选填）" onChange={(e) => setNote(e.target.value)} />
          <button className="tk-btn primary" disabled={!dirty} onClick={save}>
            保存
          </button>
        </div>
      ) : (
        <p className="dt-shift-who">
          <b className={s?.engineer ? "" : "muted"}>{s?.engineer || "没排"}</b>
          {s?.note && <span className="muted">{s.note}</span>}
        </p>
      )}
      {clash.length > 0 && (
        <p className="dt-warn">
          <TriangleAlert size={13} /> {s?.engineer}这段时间请了假（
          {clash.map((l) => (l.start_date === l.end_date ? shortDay(l.start_date) : `${shortDay(l.start_date)} 到 ${shortDay(l.end_date)}`)).join("、")}
          ），要找人顶上或换班
        </p>
      )}
      {s && s.engineer_id === me.id && !past && (
        <button className="link dt-swap-link" onClick={() => onSwap(s)}>
          这个班我想找人换
        </button>
      )}
      {err && <p className="error pt-form-err">{err}</p>}
    </div>
  );
}
