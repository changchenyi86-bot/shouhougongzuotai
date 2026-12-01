import { useEffect, useState } from "react";
import OpsDashboard from "./OpsDashboard";
import OpsRepurchase from "./repurchase";
import RenewalPage from "./renewal/RenewalPage";

type Tab = "support" | "repurchase" | "renewal";
const HASHES: Record<Tab, string> = { support: "#support", repurchase: "#repurchase", renewal: "#renewal" };
const tabOf = (hash: string): Tab => (hash === "#repurchase" ? "repurchase" : hash === "#renewal" ? "renewal" : "support");
const LABELS: [Tab, string][] = [["support", "智能客服"], ["repurchase", "客户复购跟进"], ["renewal", "维保到期跟进"]];

/** 运营看板：智能客服、客户复购跟进（地址沿用旧看板的 #support / #repurchase）、维保到期跟进（#renewal） */
export default function OpsHub() {
  const [tab, setTab] = useState<Tab>(() => tabOf(location.hash));
  useEffect(() => {
    const sync = () => setTab(tabOf(location.hash));
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const go = (t: Tab) => {
    history.replaceState(null, "", HASHES[t]);
    setTab(t);
  };
  return (
    <>
      <div className="ops-hub-tabs" role="tablist" aria-label="运营看板">
        <div className="ops-seg">
          {LABELS.map(([t, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => go(t)}>{label}</button>
          ))}
        </div>
      </div>
      {tab === "repurchase" ? <OpsRepurchase /> : tab === "renewal" ? <RenewalPage /> : <OpsDashboard />}
    </>
  );
}
