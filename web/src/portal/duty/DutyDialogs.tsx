// 值班页的弹窗，照旧系统：登记请假、发起换班请求、编辑排班、批量编辑电话值班
import { useEffect, useMemo, useRef, useState } from "react";
import type { PortalUser } from "../api";
import Modal from "./Modal";
import PersonSelect, { usePeople } from "./PersonSelect";
import {
  LEAVE_TYPES,
  SHIFT_LABEL,
  SHIFT_SHORT,
  addDays,
  askSwap,
  deleteLeave,
  deleteShift,
  fetchRange,
  nowBJ,
  saveLeave,
  savePhones,
  saveShift,
  type Leave,
  type PhoneDuty,
  type Shift,
  type ShiftType,
} from "./api";

// ---------- 登记请假 / 编辑请假 ----------
export function LeaveDialog({
  me,
  canSelectUser,
  leave,
  start = "",
  end = "",
  onClose,
  onSaved,
}: {
  me: PortalUser;
  canSelectUser: boolean;
  leave?: Leave;
  start?: string;
  end?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [who, setWho] = useState(leave?.user_id ?? me.id);
  const [from, setFrom] = useState(leave?.start_date ?? start);
  const [to, setTo] = useState(leave?.end_date ?? (end || start));
  const [type, setType] = useState(leave ? leave.type || "other" : "personal");
  const [note, setNote] = useState(leave?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const run = (job: Promise<unknown>) => {
    setBusy(true);
    setErr("");
    job
      .then(onSaved)
      .catch((e: Error) => setErr(e.message || "保存失败"))
      .finally(() => setBusy(false));
  };
  const save = () => {
    if (!who) return setErr("请选择人员");
    if (!from || !to) return setErr("请选择开始和结束日期");
    run(saveLeave({ id: leave?.id, user_id: who, start_date: from, end_date: to, type, note }));
  };

  return (
    <Modal
      title={leave ? "编辑请假" : "登记请假"}
      size="lg"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          {leave && (
            <button className="tk-btn dt-danger" disabled={busy} onClick={() => run(deleteLeave(leave.id))}>
              {busy ? "处理中…" : "取消请假"}
            </button>
          )}
          <button className="tk-btn primary" disabled={busy} onClick={save}>
            {busy ? "保存中…" : "保存"}
          </button>
        </>
      }
    >
      <div className="dt-form">
        <label className="dt-field">
          <span>人员</span>
          {canSelectUser ? (
            <PersonSelect value={who} empty="请选择人员" onChange={(id) => setWho(id)} />
          ) : (
            <input value={leave?.user_name ?? me.name} disabled />
          )}
        </label>
        <div className="dt-two">
          <label className="dt-field">
            <span>开始日期</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="dt-field">
            <span>结束日期</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <label className="dt-field">
          <span>类型</span>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {LEAVE_TYPES.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="dt-field">
          <span>备注</span>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {err && <p className="dt-err">{err}</p>}
      </div>
    </Modal>
  );
}

// ---------- 发起换班请求 ----------
export function SwapDialog({ me, shift, onClose, onDone }: { me: PortalUser; shift: Shift; onClose: () => void; onDone: () => void }) {
  const [target, setTarget] = useState(0);
  const [pick, setPick] = useState(0);
  const [their, setTheir] = useState<Shift[]>([]);
  const [loadingTheirs, setLoadingTheirs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  // 接收人接下来 120 天的班
  useEffect(() => {
    setPick(0);
    setTheir([]);
    if (!target) return;
    let stop = false;
    const today = nowBJ().today;
    setLoadingTheirs(true);
    setErr("");
    fetchRange(today, addDays(today, 120))
      .then((v) => {
        if (stop) return;
        setTheir(
          v.shifts
            .filter((s) => s.engineer_id === target && s.id !== shift.id && s.date >= today)
            .sort((a, b) => `${a.date}-${a.shift_type}`.localeCompare(`${b.date}-${b.shift_type}`)),
        );
      })
      .catch((e: Error) => !stop && setErr(e.message || "加载接收人排班失败"))
      .finally(() => !stop && setLoadingTheirs(false));
    return () => {
      stop = true;
    };
  }, [target, shift.id]);

  const submit = () => {
    if (!target) return setErr("请选择接收人");
    if (!pick) return setErr("请选择接收人的待交换班次");
    setBusy(true);
    setErr("");
    askSwap(shift.id, pick, target)
      .then(onDone)
      .catch((e: Error) => {
        setErr(e.message || "请求异常");
        setBusy(false);
      });
  };

  return (
    <Modal
      title="发起换班请求"
      size="lg"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "提交中…" : "确认发起"}
          </button>
        </>
      }
    >
      <div className="dt-form">
        <div className="dt-info">
          你正在用{" "}
          <b>
            {shift.date}（{SHIFT_SHORT[shift.shift_type]}）
          </b>{" "}
          与对方选择的班次交换。对方同意后，两个班次的值班人会自动互换。
        </div>
        <label className="dt-field">
          <span>接收人</span>
          <PersonSelect value={target} empty="请选择接收人" exclude={me.id} onChange={(id) => setTarget(id)} />
        </label>
        <label className="dt-field">
          <span>接收人交换日期</span>
          <select value={pick} disabled={!target || loadingTheirs} onChange={(e) => setPick(Number(e.target.value))}>
            <option value={0}>{loadingTheirs ? "排班加载中…" : "-- 请选择接收人的班次 --"}</option>
            {their.map((s) => (
              <option key={s.id} value={s.id}>
                {s.date}（{SHIFT_SHORT[s.shift_type]}）
              </option>
            ))}
          </select>
          {target > 0 && !loadingTheirs && their.length === 0 && <small className="dt-sub">该接收人未来 120 天内暂无可交换班次。</small>}
        </label>
        {err && <p className="dt-err">{err}</p>}
      </div>
    </Modal>
  );
}

// ---------- 编辑排班（排班管理里点格子） ----------
export function ShiftDialog({
  date,
  type,
  shift,
  onClose,
  onSaved,
}: {
  date: string;
  type: ShiftType;
  shift?: Shift;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [who, setWho] = useState(shift?.engineer_id ?? 0);
  const [note, setNote] = useState(shift?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = (job: Promise<unknown>, fail: string) => {
    setBusy(true);
    setErr("");
    job
      .then(onSaved)
      .catch((e: Error) => setErr(e.message || fail))
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      title="编辑排班"
      description={`日期：${date} · 班次：${SHIFT_LABEL[type]}`}
      size="md"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          {shift?.id ? (
            <button className="tk-btn dt-danger" disabled={busy} onClick={() => run(deleteShift(shift.id), "删除失败")}>
              {busy ? "处理中…" : "删除"}
            </button>
          ) : (
            <button className="tk-btn" disabled={busy} onClick={onClose}>
              取消
            </button>
          )}
          <button className="tk-btn primary" disabled={busy} onClick={() => run(saveShift(date, type, who, note), "保存失败")}>
            {busy ? "保存中…" : "保存"}
          </button>
        </>
      }
    >
      <div className="dt-form">
        <label className="dt-field">
          <span>工程师</span>
          <PersonSelect value={who} empty="未排班" onChange={(id) => setWho(id)} />
        </label>
        <label className="dt-field">
          <span>备注</span>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {err && <p className="dt-err">{err}</p>}
      </div>
    </Modal>
  );
}

// ---------- 批量编辑电话值班 ----------
export type PhoneDraft = { engineer_id: number; engineer: string; note: string };
const BLANK: PhoneDraft = { engineer_id: 0, engineer: "", note: "" };
const ymLabel = (m: string) => `${m.slice(0, 4)} 年 ${m.slice(5, 7)} 月`;
export const phoneDraftOf = (list: PhoneDuty[]) =>
  Object.fromEntries(list.map((p) => [p.year_month, { engineer_id: p.engineer_id, engineer: p.engineer, note: p.note ?? "" }])) as Record<string, PhoneDraft>;

export function PhoneDialog({
  months,
  saved,
  onClose,
  onSaved,
}: {
  months: string[];
  saved: Record<string, PhoneDraft>;
  onClose: () => void;
  onSaved: (count: number) => void;
}) {
  const people = usePeople();
  const [drafts, setDrafts] = useState<Record<string, PhoneDraft>>(saved);
  const [active, setActive] = useState(nowBJ().month);
  const groups = useMemo(() => [...new Set((people ?? []).map((p) => (p.org_group || "").trim()).filter(Boolean))], [people]);
  const [group, setGroup] = useState("");
  useEffect(() => {
    if (!group && groups.length) setGroup(groups[0]);
  }, [groups, group]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // 月份从去年一月排起，打开时把当前月滚到眼前
  const monthsBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    monthsBox.current?.querySelector(".on")?.scrollIntoView({ block: "center" });
  }, []);

  const same = (a: PhoneDraft = BLANK, b: PhoneDraft = BLANK) => a.engineer_id === b.engineer_id && (a.note || "") === (b.note || "");
  const changed = months.filter((m) => !same(drafts[m], saved[m]));
  const cur = drafts[active] ?? BLANK;
  const set = (patch: Partial<PhoneDraft>) => setDrafts((d) => ({ ...d, [active]: { ...(d[active] ?? BLANK), ...patch } }));
  const list = (people ?? []).filter((p) => (p.org_group || "").trim() === group);

  const save = () => {
    if (!changed.length) return onSaved(0);
    setBusy(true);
    setErr("");
    savePhones(changed.map((m) => ({ year_month: m, engineer_id: drafts[m]?.engineer_id ?? 0, engineer: drafts[m]?.engineer ?? "", note: drafts[m]?.note ?? "" })))
      .then(() => onSaved(changed.length))
      .catch((e: Error) => {
        setErr(e.message || "保存失败");
        setBusy(false);
      });
  };

  return (
    <Modal
      title="批量编辑电话值班"
      description="左边选择月份，右边先选组织分组，再点对应人员名称完成选择；确认后点击保存生效。"
      size="5xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="tk-btn primary" disabled={busy} onClick={save}>
            {busy ? "保存中…" : `保存${changed.length ? `（${changed.length} 项）` : ""}`}
          </button>
        </>
      }
    >
      <div className="dt-phone-edit">
        <div>
          <div className="dt-phone-edit-head">
            <b>选择月份</b>
            <span>已修改 {changed.length} 个</span>
          </div>
          <div className="dt-phone-months" ref={monthsBox}>
            {months.map((m) => {
              const d = drafts[m] ?? BLANK;
              const dirty = !same(d, saved[m]);
              return (
                <button key={m} type="button" className={`dt-phone-month ${m === active ? "on" : ""}`} onClick={() => setActive(m)}>
                  <b>{ymLabel(m)}</b>
                  <span>{d.engineer || "未指定"}</span>
                  <small className={dirty ? "dirty" : ""}>{dirty ? "待保存" : "已同步"}</small>
                </button>
              );
            })}
          </div>
        </div>
        <div className="dt-phone-side">
          <b>{ymLabel(active)}</b>
          <p className="dt-sub">先选择组织分组，再点击下方人员名称即可完成当前月份的电话值班选择。</p>
          <span className="dt-side-label">组织分组</span>
          <div className="dt-pills">
            {groups.map((g) => (
              <button key={g} type="button" className={g === group ? "on" : ""} onClick={() => setGroup(g)}>
                {g}
              </button>
            ))}
          </div>
          <span className="dt-side-label">电话值班人员</span>
          <div className="dt-phone-cur">
            当前选择：<b>{cur.engineer || "未指定"}</b>
          </div>
          <div className="dt-phone-people">
            <button type="button" className={!cur.engineer_id ? "on" : ""} onClick={() => set({ engineer_id: 0, engineer: "" })}>
              未指定
            </button>
            {list.map((p) => (
              <button key={p.id} type="button" className={cur.engineer_id === p.id ? "on" : ""} onClick={() => set({ engineer_id: p.id, engineer: p.name })}>
                {p.name}
              </button>
            ))}
          </div>
          {people && !list.length && <p className="dt-sub">当前分组下暂无可选人员。</p>}
          <label className="dt-field">
            <span className="dt-side-label">备注</span>
            <textarea rows={4} placeholder="可选" value={cur.note} onChange={(e) => set({ note: e.target.value })} />
          </label>
          {err && <p className="dt-err">{err}</p>}
        </div>
      </div>
    </Modal>
  );
}
