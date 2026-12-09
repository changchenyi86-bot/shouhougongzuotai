// BI 运维任务（旧系统叫「BI变更管理」）：和旧系统一样分「任务记录」「排期与版本看板」两个页签，样子、按钮、弹窗都照旧系统，同事不用改习惯。
// BI 组、BI 运维组多一个「升级申请」页签：技术支持在会话里提的升级在这里审批，通过后生成任务记录。
import { useCallback, useEffect, useState } from "react";
import type { Channel } from "../../api";
import { fetchPortalMe, type PortalUser } from "../api";
import PortalGate from "../PortalGate";
import RecordsView from "./RecordsView";
import ScheduleView from "./ScheduleView";
import RequestsView from "../../upgrades/RequestsView";
import { fetchUpgradeAccess, type UpgradeAccess } from "../../upgrades/api";
import { fetchChange, type Change } from "./api";
import "../portal.css";
import "../duty/duty.css";
import "./changes.css";

type Tab = "records" | "schedule" | "requests";
const KEY = "bi-change-tab";
const REQ = /^#bi-changes\/requests(?:\/([\w-]+))?$/;

/** 地址里的升级申请（泡泡里的链接带过来的） */
const requestOfHash = () => {
  const m = location.hash.match(REQ);
  return m ? { id: m[1] ?? null } : null;
};

export default function ChangesPage({
  notify,
  onOpenChat,
  onUpgradesChanged,
}: {
  notify: (text: string) => void;
  onOpenChat?: (channel: Channel, groupId: string) => void;
  onUpgradesChanged?: () => void;
}) {
  const [me, setMe] = useState<PortalUser | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(() => {
    if (requestOfHash()) return "requests";
    const saved = localStorage.getItem(KEY);
    return saved === "schedule" || saved === "requests" ? saved : "records";
  });
  const [openId, setOpenId] = useState<string | null>(() => requestOfHash()?.id ?? null);
  const [access, setAccess] = useState<UpgradeAccess | null>(null);
  // 看板上点「前往记录处理 / 核实版本」：切到任务记录并打开那一条
  const [jump, setJump] = useState<{ record: Change; key: number } | null>(null);
  const pick = (t: Tab) => {
    setTab(t);
    localStorage.setItem(KEY, t);
    if (t !== "requests") setOpenId(null);
    history.replaceState(null, "", t === "requests" ? "#bi-changes/requests" : "#bi-changes");
  };

  const loadMe = useCallback(() => {
    setGateError(null);
    fetchPortalMe(true)
      .then(setMe)
      .catch((e: Error) => setGateError(e.message));
  }, []);
  useEffect(loadMe, [loadMe]);

  const loadAccess = useCallback(() => {
    fetchUpgradeAccess()
      .then(setAccess)
      .catch(() => setAccess({ allowed: false, can_approve: false, pending_count: 0, group_ok: true }));
  }, []);
  useEffect(loadAccess, [loadAccess]);

  // 泡泡链接、浏览器前进后退：跟着地址打开那一条
  useEffect(() => {
    const sync = () => {
      const r = requestOfHash();
      if (!r) return;
      setTab("requests");
      setOpenId(r.id);
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const select = useCallback((id: string | null) => {
    setOpenId(id);
    history.replaceState(null, "", id ? `#bi-changes/requests/${id}` : "#bi-changes/requests");
  }, []);

  const openRecord = async (changeId: number) => {
    try {
      setJump({ record: await fetchChange(changeId), key: Date.now() });
      pick("records");
    } catch (e) {
      notify(`这条 BI运维任务没打开：${(e as Error).message}`);
    }
  };

  if (!me) return <PortalGate what="BI运维任务" oldPath="/ops/change-mgmt" error={gateError} onRetry={loadMe} />;

  // 不是 BI 的人看不到「升级申请」
  const shownTab: Tab = tab === "requests" && access && !access.allowed ? "records" : tab;
  const tabs: [Tab, string][] = [
    ["records", "任务记录"],
    ["schedule", "排期与版本看板"],
    ...(access?.allowed ? ([["requests", "升级申请"]] as [Tab, string][]) : []),
  ];

  return (
    <div className="dt-page bc-page">
      <div className="bc-tabs" role="tablist" aria-label="BI运维任务">
        {tabs.map(([t, label]) => (
          <button key={t} type="button" role="tab" aria-selected={shownTab === t} className={shownTab === t ? "on" : ""} onClick={() => pick(t)}>
            {label}
            {t === "requests" && !!access?.pending_count && (
              <small className="bc-tab-badge" title="等 BI 运维审批的升级申请">
                {access.pending_count}
              </small>
            )}
          </button>
        ))}
      </div>
      {shownTab === "records" ? (
        <RecordsView me={me} notify={notify} jump={jump} />
      ) : shownTab === "schedule" ? (
        <ScheduleView
          uid={me.id}
          onGoRecord={(record) => {
            setJump({ record, key: Date.now() });
            pick("records");
          }}
        />
      ) : access ? (
        <RequestsView
          canApprove={access.can_approve}
          meName={me.name}
          openId={openId}
          onSelect={select}
          onOpenRecord={openRecord}
          onOpenChat={(c, g) => onOpenChat?.(c, g)}
          onCountChanged={() => {
            loadAccess();
            onUpgradesChanged?.();
          }}
          notify={notify}
        />
      ) : (
        <p className="ug-empty">加载中…</p>
      )}
    </div>
  );
}
