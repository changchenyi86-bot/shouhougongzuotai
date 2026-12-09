// BI 运维任务（旧系统叫「BI变更管理」）：和旧系统一样分「任务记录」「排期与版本看板」两个页签，样子、按钮、弹窗都照旧系统，同事不用改习惯
import { useCallback, useEffect, useState } from "react";
import { fetchPortalMe, type PortalUser } from "../api";
import PortalGate from "../PortalGate";
import RecordsView from "./RecordsView";
import ScheduleView from "./ScheduleView";
import type { Change } from "./api";
import "../portal.css";
import "../duty/duty.css";
import "./changes.css";

type Tab = "records" | "schedule";
const KEY = "bi-change-tab";

export default function ChangesPage({ notify }: { notify: (text: string) => void }) {
  const [me, setMe] = useState<PortalUser | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem(KEY) === "schedule" ? "schedule" : "records"));
  // 看板上点「前往记录处理 / 核实版本」：切到任务记录并打开那一条
  const [jump, setJump] = useState<{ record: Change; key: number } | null>(null);
  const pick = (t: Tab) => {
    setTab(t);
    localStorage.setItem(KEY, t);
  };

  const loadMe = useCallback(() => {
    setGateError(null);
    fetchPortalMe(true)
      .then(setMe)
      .catch((e: Error) => setGateError(e.message));
  }, []);
  useEffect(loadMe, [loadMe]);

  if (!me) return <PortalGate what="BI运维任务" oldPath="/ops/change-mgmt" error={gateError} onRetry={loadMe} />;

  return (
    <div className="dt-page bc-page">
      <div className="bc-tabs" role="tablist" aria-label="BI运维任务">
        {(
          [
            ["records", "任务记录"],
            ["schedule", "排期与版本看板"],
          ] as const
        ).map(([t, label]) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => pick(t)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "records" ? (
        <RecordsView me={me} notify={notify} jump={jump} />
      ) : (
        <ScheduleView
          uid={me.id}
          onGoRecord={(record) => {
            setJump({ record, key: Date.now() });
            pick("records");
          }}
        />
      )}
    </div>
  );
}
