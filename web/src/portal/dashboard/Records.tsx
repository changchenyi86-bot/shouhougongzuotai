// 看板和指标明细共用：一条记录的标题（等级、客户、环境）和「查看」
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { recordBadge, recordLink, recordPlace, type DashboardRecord } from "./api";

/** 「查看」：已搬进工作台的在本页打开，其余去旧系统 */
export function RecordLink({ row }: { row: DashboardRecord }) {
  const { href, here } = recordLink(row);
  return here ? (
    <a className="gd-view" href={href} aria-label={`查看：${row.title || "未命名记录"}`}>
      查看
      <ArrowRight size={13} aria-hidden="true" />
    </a>
  ) : (
    <a className="gd-view" href={href} target="_blank" rel="noreferrer" aria-label={`去旧系统查看：${row.title || "未命名记录"}`} title="在旧系统打开">
      查看
      <ArrowUpRight size={13} aria-hidden="true" />
    </a>
  );
}

export function RecordTitle({ row }: { row: DashboardRecord }) {
  const badge = recordBadge(row);
  return (
    <div className="gd-rec">
      <span className={`gd-prio ${badge === "P1" ? "p1" : badge === "P2" ? "p2" : ""}`}>{badge}</span>
      <div className="gd-rec-main">
        <b>{row.title || "未命名记录"}</b>
        <small>{recordPlace(row)}</small>
      </div>
    </div>
  );
}
