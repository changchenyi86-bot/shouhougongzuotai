// 值班页的弹窗：登记请假、找人换班、电话值班、Excel 导入
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, TriangleAlert } from "lucide-react";
import type { PortalUser } from "../api";
import PersonSelect from "./PersonSelect";
import {
  LEAVE_TYPES,
  SHIFT_LABEL,
  addDays,
  askSwap,
  deleteLeave,
  downloadTemplate,
  fetchPhoneList,
  fetchRange,
  fetchSwaps,
  importExcel,
  nowBJ,
  pendingShifts,
  saveLeave,
  savePhones,
  shortDay,
  weekdayOf,
  type ImportResult,
  type Leave,
  type PhoneDuty,
  type Shift,
} from "./api";

const dayText = (d: string) => `${shortDay(d)} 周${weekdayOf(d)}`;

function Dialog({ title, busy, wide, className = "", onClose, children }: { title: string; busy: boolean; wide?: boolean; className?: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={`dialog tk-dialog dt-dialog ${wide ? "pt-form-dialog" : "pt-small-dialog"} ${className} ${busy ? "tk-form-busy" : ""}`} role="dialog" aria-label={title}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

// ---------- 请假 ----------
export function LeaveDialog({
  me,
  canAll,
  leave,
  start,
  onClose,
  onSaved,
}: {
  me: PortalUser;
  canAll: boolean;
  leave?: Leave;
  start?: string;
  onClose: () => void;
  onSaved: (text: string) => void;
}) {
  const first = leave?.start_date ?? start ?? nowBJ().today;
  const [who, setWho] = useState(leave?.user_id ?? me.id);
  const [whoName, setWhoName] = useState(leave?.user_name ?? me.name);
  const [type, setType] = useState(leave?.type || "annual");
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(leave?.end_date ?? first);
  const [note, setNote] = useState(leave?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]);

  const valid = Boolean(who && from && to && to >= from);
  const days = valid ? Math.round((Date.parse(to) - Date.parse(from)) / 86400_000) + 1 : 0;

  // 这段时间排了这个人的哪些班（技术支持班跨到第二天早上，前一天的班也算）
  useEffect(() => {
    setShifts([]);
    if (!valid || days > 62) return;
    let stop = false;
    const t = setTimeout(() => {
      fetchRange(addDays(from, -1), to)
        .then((v) => {
          if (stop) return;
          setShifts(
            v.shifts
              .filter((s) => s.engineer_id === who && s.date <= to && (s.date >= from || (s.shift_type === "support" && addDays(s.date, 1) >= from)))
              .sort((a, b) => a.date.localeCompare(b.date)),
          );
        })
        .catch(() => {});
    }, 300);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [who, from, to, valid, days]);

  const submit = () => {
    if (!who) return setErr("请选择请假的人");
    if (!from || !to) return setErr("请填开始和结束日期");
    if (to < from) return setErr("结束日期不能早于开始日期");
    setBusy(true);
    setErr(null);
    saveLeave({ id: leave?.id, user_id: who, start_date: from, end_date: to, type, note: note.trim() })
      .then(() => onSaved(leave ? "请假已修改" : shifts.length ? "请假已登记，这段时间有班，记得找人换" : "请假已登记"))
      .catch((e: Error) => {
        setErr(e.message);
        setBusy(false);
      });
  };
  const remove = () => {
    if (!leave || !window.confirm(`删除 ${leave.user_name} 这条请假？`)) return;
    setBusy(true);
    deleteLeave(leave.id)
      .then(() => onSaved("请假已删除"))
      .catch((e: Error) => {
        setErr(e.message);
        setBusy(false);
      });
  };

  return (
    <Dialog title={leave ? "修改请假" : "登记请假"} busy={busy} wide className="dt-leave-dialog" onClose={onClose}>
      <div className="tk-form dt-form">
        <label>
          请假的人
          {canAll ? (
            <PersonSelect
              value={who}
              empty="选择同事"
              onChange={(id, name) => {
                setWho(id);
                setWhoName(name);
              }}
            />
          ) : (
            <input value={whoName} disabled />
          )}
        </label>
        <label>
          开始日期
          <input type="date" value={from} onChange={(e) => {
            setFrom(e.target.value);
            if (e.target.value > to) setTo(e.target.value);
          }} />
        </label>
        <label>
          结束日期
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
        <div className="wide pt-field-row">
          <span className="pt-label">类型</span>
          <div className="pt-opts">
            {LEAVE_TYPES.map(([k, label]) => (
              <button key={k} type="button" className={type === k ? "on" : ""} onClick={() => setType(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="wide">
          备注
          <input value={note} maxLength={500} placeholder="选填，比如：上午看病，下午在线" onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      {valid && <p className="pt-hint">共 {days} 天{days > 62 ? "，时间比较长，记得和排班管理员说一声" : ""}</p>}
      {shifts.length > 0 && (
        <p className="dt-warn dt-warn-box">
          <TriangleAlert size={14} />
          <span>
            这段时间排了{who === me.id ? "你" : whoName}的班：
            {shifts.map((s) => `${shortDay(s.date)}${SHIFT_LABEL[s.shift_type]}`).join("、")}。请假登记后班不会自动让出来，要找人换班或告诉排班管理员。
          </span>
        </p>
      )}
      {err && <p className="error pt-form-err">{err}</p>}
      <div className="dialog-actions">
        {leave && (
          <button className="tk-btn pt-danger dt-del" disabled={busy} onClick={remove}>
            删除
          </button>
        )}
        <button className="tk-btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button className="tk-btn primary" disabled={busy || !valid} onClick={submit}>
          {busy ? "保存中…" : leave ? "保存" : "登记"}
        </button>
      </div>
    </Dialog>
  );
}

// ---------- 换班 ----------
export function SwapDialog({ me, shift, onClose, onDone }: { me: PortalUser; shift: Shift; onClose: () => void; onDone: () => void }) {
  const [target, setTarget] = useState(0);
  const [targetName, setTargetName] = useState("");
  const [their, setTheir] = useState<Shift[] | null>(null);
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState<Map<number, "out" | "in">>(new Map());
  useEffect(() => {
    fetchSwaps()
      .then((l) => setPending(pendingShifts(l, me.id)))
      .catch(() => {});
  }, [me.id]);
  const mineBusy = pending.get(shift.id);

  // 对方接下来 120 天的班，挑一个和我对调
  useEffect(() => {
    setPick(0);
    setTheir(null);
    if (!target) return;
    let stop = false;
    const today = nowBJ().today;
    fetchRange(today, addDays(today, 120))
      .then((v) => {
        if (stop) return;
        setTheir(
          v.shifts
            .filter((s) => s.engineer_id === target && s.id !== shift.id && s.date >= today && !pending.has(s.id))
            .sort((a, b) => a.date.localeCompare(b.date) || a.shift_type.localeCompare(b.shift_type)),
        );
      })
      .catch((e: Error) => !stop && setErr(e.message));
    return () => {
      stop = true;
    };
  }, [target, shift.id, pending]);

  const submit = () => {
    if (!target || !pick) return;
    setBusy(true);
    setErr(null);
    askSwap(shift.id, pick, target)
      .then(onDone)
      .catch((e: Error) => {
        setErr(e.message);
        setBusy(false);
      });
  };

  return (
    <Dialog title="找人换班" busy={busy} className="dt-swap-dialog" onClose={onClose}>
      <div className="dt-swap-mine">
        <span className="muted">我的班</span>
        <b>
          {dayText(shift.date)} · {SHIFT_LABEL[shift.shift_type]}
        </b>
      </div>
      {mineBusy && (
        <p className="dt-warn dt-warn-box">
          <TriangleAlert size={14} />
          <span>{mineBusy === "out" ? "这个班已经发过换班请求，等对方回复；要换别人，先到「换班」里撤回。" : "有人想和你换这个班，先到「换班」里回复。"}</span>
        </p>
      )}
      <label className="pt-field">
        和谁换
        <PersonSelect
          value={target}
          empty="选择同事"
          exclude={me.id}
          onChange={(id, name) => {
            setTarget(id);
            setTargetName(name);
          }}
        />
      </label>
      {target > 0 && (
        <div className="pt-field-row">
          <span className="pt-label">换{targetName}的哪个班</span>
          {their === null ? (
            <p className="muted pt-none">加载中…</p>
          ) : their.length ? (
            <div className="pt-opts dt-their">
              {their.map((s) => (
                <button key={s.id} type="button" className={pick === s.id ? "on" : ""} onClick={() => setPick(s.id)}>
                  {dayText(s.date)}
                  <small>{SHIFT_LABEL[s.shift_type]}</small>
                </button>
              ))}
            </div>
          ) : (
            <p className="muted pt-none">{targetName}接下来 120 天没有排班，换一个人试试。</p>
          )}
        </div>
      )}
      <p className="pt-hint">对方在「换班」里同意后，两个班自动对调；对方拒绝或你撤回就不变。</p>
      {err && <p className="error pt-form-err">{err}</p>}
      <div className="dialog-actions">
        <button className="tk-btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button className="tk-btn primary" disabled={busy || !pick || Boolean(mineBusy)} onClick={submit}>
          {busy ? "发送中…" : "发出换班请求"}
        </button>
      </div>
    </Dialog>
  );
}

// ---------- 电话值班（按月） ----------
type PhoneDraft = Pick<PhoneDuty, "engineer_id" | "engineer"> & { note: string };
const blank: PhoneDraft = { engineer_id: 0, engineer: "", note: "" };

export function PhoneDialog({ month, onClose, onSaved }: { month: string; onClose: () => void; onSaved: () => void }) {
  const [year, setYear] = useState(Number(month.slice(0, 4)));
  const [saved, setSaved] = useState<Record<string, PhoneDraft>>({});
  const [drafts, setDrafts] = useState<Record<string, PhoneDraft>>({});
  const [loaded, setLoaded] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const now = nowBJ().month;

  useEffect(() => {
    if (loaded.includes(year)) return;
    fetchPhoneList(year, year)
      .then((list) => {
        const got: Record<string, PhoneDraft> = {};
        for (const p of list) got[p.year_month] = { engineer_id: p.engineer_id, engineer: p.engineer, note: p.note ?? "" };
        setSaved((s) => ({ ...s, ...got }));
        setDrafts((d) => ({ ...got, ...d }));
        setLoaded((l) => [...l, year]);
      })
      .catch((e: Error) => setErr(e.message));
  }, [year, loaded]);

  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const same = (a: PhoneDraft = blank, b: PhoneDraft = blank) => a.engineer_id === b.engineer_id && a.note.trim() === b.note.trim();
  const changed = Object.keys(drafts).filter((m) => !same(drafts[m], saved[m]));
  const set = (m: string, patch: Partial<PhoneDraft>) => setDrafts((d) => ({ ...d, [m]: { ...(d[m] ?? blank), ...patch } }));

  const submit = () => {
    if (!changed.length) return;
    setBusy(true);
    setErr(null);
    savePhones(changed.sort().map((m) => ({ year_month: m, engineer_id: drafts[m].engineer_id, engineer: drafts[m].engineer, note: drafts[m].note.trim() })))
      .then(onSaved)
      .catch((e: Error) => {
        setErr(e.message);
        setBusy(false);
      });
  };

  return (
    <Dialog title="电话值班" busy={busy} wide className="dt-phone-dialog" onClose={onClose}>
      <div className="dt-year">
        <button className="dt-icon-btn" title="上一年" onClick={() => setYear(year - 1)}>
          <ChevronLeft size={17} />
        </button>
        <b>{year} 年</b>
        <button className="dt-icon-btn" title="下一年" onClick={() => setYear(year + 1)}>
          <ChevronRight size={17} />
        </button>
      </div>
      {!loaded.includes(year) && !err ? (
        <p className="muted pad">加载中…</p>
      ) : (
        <div className="dt-phone-rows">
          {months.map((m) => {
            const d = drafts[m] ?? blank;
            return (
              <div key={m} className={`dt-phone-row ${m === now ? "now" : ""} ${same(d, saved[m]) ? "" : "dirty"}`}>
                <span className="dt-phone-m">
                  {Number(m.slice(5))} 月{m === now && <em>本月</em>}
                </span>
                <PersonSelect value={d.engineer_id} empty="没排" onChange={(id, name) => set(m, { engineer_id: id, engineer: name })} />
                <input value={d.note} maxLength={200} placeholder="备注（选填）" onChange={(e) => set(m, { note: e.target.value })} />
              </div>
            );
          })}
        </div>
      )}
      {err && <p className="error pt-form-err">{err}</p>}
      <div className="dialog-actions">
        {changed.length > 0 && <span className="muted dt-dirty-note">改了 {changed.length} 个月</span>}
        <button className="tk-btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button className="tk-btn primary" disabled={busy || !changed.length} onClick={submit}>
          {busy ? "保存中…" : "保存"}
        </button>
      </div>
    </Dialog>
  );
}

// ---------- Excel 导入 ----------
export function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (text: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [overwrite, setOverwrite] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fails, setFails] = useState<string[]>([]);

  const template = () => downloadTemplate().catch((e: Error) => setErr(e.message));
  const submit = () => {
    if (!file) return;
    setBusy(true);
    setErr(null);
    setFails([]);
    importExcel(file, overwrite)
      .then((r: ImportResult) =>
        onDone(`导入了 ${r.success} 个班${r.date_from ? `（${shortDay(r.date_from)} 到 ${shortDay(r.date_to ?? r.date_from)}）` : ""}`),
      )
      .catch((e: Error & { result?: ImportResult }) => {
        setErr(e.message);
        setFails(e.result?.errors ?? []);
        setBusy(false);
      });
  };

  return (
    <Dialog title="Excel 导入排班" busy={busy} wide className="dt-import-dialog" onClose={onClose}>
      <ol className="dt-steps">
        <li>
          <span>
            先下载模板，一行一个班：日期、班次（技术支持填 support，运维填 ops）、值班人邮箱和姓名、备注。只能排今天到一年以内的。
          </span>
          <button className="tk-btn" onClick={template}>
            <Download size={14} /> 下载模板
          </button>
        </li>
        <li>
          <span>填好后选文件上传。</span>
          <label className="dt-drop">
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setErr(null);
              setFails([]);
            }} />
            <b>{file ? file.name : "选择 .xlsx 文件"}</b>
            <span>{file ? `${Math.max(1, Math.round(file.size / 1024))} KB，点这里换一个` : "不超过 16MB"}</span>
          </label>
        </li>
      </ol>
      <label className="tk-check dt-overwrite">
        <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
        覆盖：文件里最早到最晚这几天，原来排的同类班先清掉，再按文件排
      </label>
      <p className="pt-hint">有一行不对就一行都不导，改好再传。</p>
      {err && <p className="error pt-form-err">{err}</p>}
      {fails.length > 0 && (
        <ul className="dt-fails">
          {fails.map((f, i) => (
            <li key={i}>{f}</li>
          ))}
        </ul>
      )}
      <div className="dialog-actions">
        <button className="tk-btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button className="tk-btn primary" disabled={busy || !file} onClick={submit}>
          {busy ? "导入中…" : "导入"}
        </button>
      </div>
    </Dialog>
  );
}
