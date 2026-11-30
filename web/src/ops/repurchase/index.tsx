import Repurchase from "./repurchase";
import "./repurchase.css";

/** 客户复购跟进（从旧运营看板 #repurchase 搬来），只给管理员看 */
export default function OpsRepurchase() {
  return (
    <div className="page-panel ops-rp">
      <Repurchase />
    </div>
  );
}
