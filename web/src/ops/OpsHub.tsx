import { useEffect, useState } from "react";
import OpsDashboard from "./OpsDashboard";
import OpsRepurchase from "./repurchase";

type Tab = "support" | "repurchase";
const tabOf = (hash: string): Tab => (hash === "#repurchase" ? "repurchase" : "support");

/** 运营看板：智能客服、客户复购跟进两页，地址沿用旧看板的 #support / #repurchase */
export default function OpsHub() {
  const [tab, setTab] = useState<Tab>(() => tabOf(location.hash));
  useEffect(() => {
    const sync = () => setTab(tabOf(location.hash));
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const go = (t: Tab) => {
    history.replaceState(null, "", t === "repurchase" ? "#repurchase" : "#support");
    setTab(t);
  };
  return (
    <>
      <div className="ops-hub-tabs" role="tablist" aria-label="运营看板">
        <div className="ops-seg">
          <button role="tab" aria-selected={tab === "support"} className={tab === "support" ? "on" : ""} onClick={() => go("support")}>智能客服</button>
          <button role="tab" aria-selected={tab === "repurchase"} className={tab === "repurchase" ? "on" : ""} onClick={() => go("repurchase")}>客户复购跟进</button>
        </div>
      </div>
      {tab === "repurchase" ? <OpsRepurchase /> : <OpsDashboard />}
    </>
  );
}
