// 排班管理，照旧系统：按周的排班表（请假、支持、运维三行），本周请假，电话值班（按月）；导入、自动排班、批量编辑电话值班
import { useState, type ReactNode } from "react";
import type { PortalUser } from "../api";
import { LoadError, useLoad } from "./Modal";
import AutoDialog from "./AutoDialog";
import { LeaveDialog, PhoneDialog, ShiftDialog, phoneDraftOf } from "./DutyDialogs";
import {
  SHIFT_SHORT,
  SHIFT_TYPES,
  addDays,
  addMonth,
  canAutoSchedule,
  canManageDuty,
  downloadTemplate,
  fetchPhoneList,
  fetchRange,
  importExcel,
  leaveLabel,
  nowBJ,
  weekStartOf,
  weekdayOf,
  type ImportResult,
  type Leave,
  type Shift,
  type ShiftType,
} from "./api";

const monthsFrom = (first: string, n: number) => Array.from({ length: n }, (_, i) => addMonth(first, i).slice(0, 7));

export default function AdminView({ me, switcher }: { me: PortalUser; switcher: ReactNode }) {
  const manage = canManageDuty(me);
  const privileged = canAutoSchedule(me);
  const [clock] = useState(nowBJ);
  const [start, setStart] = useState(() => weekStartOf(clock.today));
  const end = addDays(start, 6);
  const [rev, setRev] = useState(0);
  const [phoneRev, setPhoneRev] = useState(0);
  const [actionMsg, setActionMsg] = useState("");
  const [autoWarnings, setAutoWarnings] = useState<string[]>([]);
  const [importMsg, setImportMsg] = useState("");
  const [importErr, setImportErr] = useState("");
  const [importing, setImporting] = useState(false);
  const [overwrite, setOverwrite] = useState(true);
  const [phoneMsg, setPhoneMsg] = useState("");
  const [edit, setEdit] = useState<{ date: string; type: ShiftType; shift?: Shift } | null>(null);
  const [leave, setLeave] = useState<{ leave?: Leave } | null>(null);
  const [dialog, setDialog] = useState<"auto" | "phone" | null>(null);

  const week = useLoad(() => fetchRange(start, end), [start, rev]);
  const year = Number(clock.today.slice(0, 4));
  const allMonths = monthsFrom(`${year - 1}-01-01`, 36);
  const previewMonths = monthsFrom(`${clock.month}-01`, 7);
  const phones = useLoad(manage ? () => fetchPhoneList(year - 1, year + 1) : null, [manage, phoneRev]);
  const saved = phoneDraftOf(phones.data ?? []);

  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const shifts = week.data?.shifts ?? [];
  const weekLeaves = (week.data?.leaves ?? [])
    .filter((l) => l.start_date <= end && l.end_date >= start)
    .sort((a, b) => a.start_date.localeCompare(b.start_date) || a.id - b.id);
  const leavesOn = (d: string) => weekLeaves.filter((l) => l.start_date <= d && l.end_date >= d);
  const canEditLeave = (l: Leave) => privileged || l.user_id === me.id;

  const doImport = (file: File) => {
    setImportErr("");
    setImportMsg("");
    setImporting(true);
    importExcel(file, overwrite)
      .then((r) => {
        const parts = [`导入完成：成功 ${r.success} 条，失败 ${r.failed} 条`];
        if (r.date_from && r.date_to) parts.push(`范围 ${r.date_from} ~ ${r.date_to}`);
        if (r.overwrote) parts.push("覆盖模式");
        setImportMsg(parts.join("，"));
        if (r.errors?.length) setImportErr(r.errors.join("\n"));
        setRev((n) => n + 1);
      })
      .catch((e: Error & { result?: ImportResult }) => setImportErr([e.message || "导入失败", ...(e.result?.errors ?? [])].join("\n")))
      .finally(() => setImporting(false));
  };

  return (
    <div className="dt-view">
      <div className="dt-head">
        <div className="dt-head-title">
          {switcher}
          <p>查看排班。仅具备排班权限的用户可编辑、复制、发布通知。</p>
        </div>
        <div className="dt-head-acts">
          <button className="tk-btn" disabled={!manage} onClick={() => downloadTemplate().catch((e: Error) => setImportErr(e.message))}>
            下载导入模板
          </button>
          <label className={`tk-btn ${!manage || importing ? "disabled" : ""}`} title="导入 .xlsx（仅允许未来一年）">
            {importing ? "导入中..." : "导入Excel"}
            <input
              type="file"
              accept=".xlsx"
              hidden
              disabled={!manage || importing}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.currentTarget.value = "";
                if (f) doImport(f);
              }}
            />
          </label>
          <label className="dt-check">
            <input type="checkbox" checked={overwrite} disabled={!manage || importing} onChange={(e) => setOverwrite(e.target.checked)} />
            覆盖导入范围
          </label>
          <button className="tk-btn" onClick={() => setLeave({})}>
            登记请假
          </button>
          <button className="tk-btn" disabled={!privileged} onClick={() => setDialog("auto")}>
            自动排班
          </button>
        </div>
      </div>

      <div className="dt-weekbar">
        <div className="dt-weeknav">
          <button className="tk-btn dt-tall" onClick={() => setStart(addDays(start, -7))}>
            上一周
          </button>
          <b>
            {start} ~ {end}
          </b>
          <button className="tk-btn dt-tall" onClick={() => setStart(addDays(start, 7))}>
            下一周
          </button>
          <input type="date" className="dt-date" aria-label="跳到某一周" value={start} onChange={(e) => e.target.value && setStart(weekStartOf(e.target.value))} />
        </div>
        <div className="dt-weekbar-msg">
          {actionMsg && <span className="dt-ok">{actionMsg}</span>}
          {importMsg && <span className="dt-ok dt-small">{importMsg}</span>}
        </div>
      </div>

      {importErr && <div className="dt-amber-box dt-pre">{importErr}</div>}
      {autoWarnings.length > 0 && (
        <div role="status" className="dt-amber-box dt-scroll-box">
          {autoWarnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </div>
      )}

      {week.loading ? (
        <p className="dt-faint">周排班加载中...</p>
      ) : week.error ? (
        <div role="alert" className="dt-amber-box dt-row-box">
          <span>{week.error}</span>
          <button className="tk-btn" onClick={week.retry}>
            重试周排班
          </button>
        </div>
      ) : (
        <div className="dt-card dt-week-wrap">
          <table className="dt-week">
            <thead>
              <tr>
                <th className="dt-week-first">班次</th>
                {days.map((d) => (
                  <th key={d} className={d === clock.today ? "today" : ""}>
                    <b>{d.slice(5)}</b>
                    <span>周{weekdayOf(d)}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="dt-week-first">请假</td>
                {days.map((d) => {
                  const items = leavesOn(d);
                  return (
                    <td key={d} className={d === clock.today ? "today" : ""}>
                      {items.length === 0 ? (
                        <span className="dt-week-none">-</span>
                      ) : (
                        <div className="dt-wleave">
                          {items.slice(0, 2).map((l) => (
                            <p key={l.id}>
                              {l.user_name}
                              <span>（{leaveLabel(l.type)}）</span>
                            </p>
                          ))}
                          {items.length > 2 && <p className="dt-wleave-more">+{items.length - 2} 更多</p>}
                          <div className="dt-wleave-pop">
                            <b>当日请假（共 {items.length} 人）</b>
                            <div>
                              {items.map((l) => (
                                <p key={l.id}>
                                  {l.user_name}
                                  <span>（{leaveLabel(l.type)}）</span>
                                  <i>
                                    {" "}
                                    {l.start_date}~{l.end_date}
                                  </i>
                                  {l.note && <span> · {l.note}</span>}
                                </p>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
              {SHIFT_TYPES.map((type) => (
                <tr key={type}>
                  <td className="dt-week-first">{SHIFT_SHORT[type]}</td>
                  {days.map((d) => {
                    const s = shifts.find((x) => x.date === d && x.shift_type === type);
                    const clash = Boolean(s && s.engineer_id > 0 && leavesOn(d).some((l) => l.user_id === s.engineer_id));
                    return (
                      <td
                        key={d}
                        className={`${d === clock.today ? "today" : ""} ${manage ? "edit" : ""} ${clash ? "clash" : ""}`}
                        title={clash ? "值班人员当天存在请假记录（请在排班管理-请假登记中调整）" : ""}
                        onClick={() => manage && setEdit({ date: d, type, shift: s })}
                      >
                        {s ? (
                          <div className="dt-wshift">
                            <b>
                              {SHIFT_SHORT[s.shift_type]} · {s.engineer || "未指定"}
                            </b>
                            {s.note && <p>{s.note}</p>}
                            {clash && <p className="dt-wshift-clash">⚠ 当天请假冲突</p>}
                          </div>
                        ) : (
                          <span className="dt-week-none">- 未排班 -</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="dt-card dt-pad">
        <div className="dt-card-row">
          <h3 className="dt-card-title">本周请假</h3>
          <button className="tk-btn" onClick={() => setLeave({})}>
            新增请假
          </button>
        </div>
        {weekLeaves.length === 0 ? (
          <p className="dt-empty-line">本周没有请假记录。</p>
        ) : (
          <div className="dt-wl-list">
            {weekLeaves.map((l) => {
              const can = canEditLeave(l);
              return (
                <div
                  key={l.id}
                  className={`dt-wl-item ${can ? "edit" : ""}`}
                  title={can ? "点击编辑/删除" : ""}
                  onClick={() => can && setLeave({ leave: l })}
                >
                  <div>
                    <b>
                      {l.user_name} <span>（{leaveLabel(l.type)}）</span>
                    </b>
                    <p>
                      {l.start_date} ~ {l.end_date}
                      {l.note && <span> · {l.note}</span>}
                    </p>
                  </div>
                  <span className="dt-wl-edit">{can ? "编辑" : ""}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {manage && (
        <div className="dt-card dt-pad">
          <div className="dt-card-row dt-top">
            <div>
              <h3 className="dt-card-title">电话值班（按月）</h3>
              <p className="dt-sub">这里预览当前月份及后续 6 个月的电话值班安排；点击“批量编辑”可统一调整。</p>
            </div>
            <button className="tk-btn primary dt-tall" disabled={phones.loading} onClick={() => setDialog("phone")}>
              {phones.loading ? "加载中..." : "批量编辑"}
            </button>
          </div>
          {phones.error && <LoadError message={`加载电话值班失败：${phones.error}`} retry={phones.retry} />}
          {phoneMsg && <p className="dt-ok dt-msg">{phoneMsg}</p>}
          <div className="dt-pm-grid">
            {previewMonths.map((m, i) => (
              <div key={m} className="dt-pm-item">
                <div>
                  <b>{m}</b>
                  {i === 0 && <span className="dt-ok dt-xs">当前月</span>}
                </div>
                <p>{saved[m]?.engineer || "未指定"}</p>
                {saved[m]?.note && <small>{saved[m].note}</small>}
              </div>
            ))}
          </div>
        </div>
      )}

      {edit && (
        <ShiftDialog
          date={edit.date}
          type={edit.type}
          shift={edit.shift}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            setRev((n) => n + 1);
          }}
        />
      )}
      {leave && (
        <LeaveDialog
          me={me}
          canSelectUser={privileged}
          leave={leave.leave}
          onClose={() => setLeave(null)}
          onSaved={() => {
            setLeave(null);
            setRev((n) => n + 1);
          }}
        />
      )}
      {dialog === "auto" && (
        <AutoDialog
          defaultStart={start}
          defaultEnd={end}
          onClose={() => setDialog(null)}
          onDone={(s) => {
            setDialog(null);
            setRev((n) => n + 1);
            setActionMsg(`排班已保存：生成 ${s?.assigned ?? 0} 天，待补班 ${s?.unfilled ?? 0} 天，跳过 ${s?.skipped ?? 0} 天`);
            setAutoWarnings(s?.warnings ?? []);
          }}
        />
      )}
      {dialog === "phone" && (
        <PhoneDialog
          months={allMonths}
          saved={saved}
          onClose={() => setDialog(null)}
          onSaved={(n) => {
            setDialog(null);
            setPhoneMsg(n ? `已保存 ${n} 个月份` : "没有待保存的修改");
            if (n) setPhoneRev((x) => x + 1);
          }}
        />
      )}
    </div>
  );
}
