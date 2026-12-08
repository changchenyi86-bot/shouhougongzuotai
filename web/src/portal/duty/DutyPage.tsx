// 值班排班：和旧系统一样分「值班日历」「排班管理」两块，样子、按钮、弹窗都照旧系统，同事不用改习惯
import { useCallback, useEffect, useState } from "react";
import { fetchPortalMe, type PortalUser } from "../api";
import PortalGate from "../PortalGate";
import CalendarView from "./CalendarView";
import AdminView from "./AdminView";
import "../portal.css";
import "./duty.css";

type View = "calendar" | "admin";
const KEY = "duty-view";

export default function DutyPage() {
  const [me, setMe] = useState<PortalUser | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [view, setView] = useState<View>(() => (localStorage.getItem(KEY) === "admin" ? "admin" : "calendar"));
  const pick = (v: View) => {
    setView(v);
    localStorage.setItem(KEY, v);
  };

  const loadMe = useCallback(() => {
    setGateError(null);
    fetchPortalMe(true)
      .then(setMe)
      .catch((e: Error) => setGateError(e.message));
  }, []);
  useEffect(loadMe, [loadMe]);

  if (!me) return <PortalGate what="值班排班" oldPath="/duty" error={gateError} onRetry={loadMe} />;

  const switcher = (
    <div className="dt-switch" role="tablist" aria-label="值班排班">
      {(
        [
          ["calendar", "值班日历"],
          ["admin", "排班管理"],
        ] as const
      ).map(([v, label]) => (
        <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? "on" : ""} onClick={() => pick(v)}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div className="dt-page">
      {view === "calendar" ? <CalendarView key="calendar" me={me} switcher={switcher} /> : <AdminView key="admin" me={me} switcher={switcher} />}
    </div>
  );
}
