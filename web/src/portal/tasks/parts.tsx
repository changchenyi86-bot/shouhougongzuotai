// 售后任务的小部件：状态、截止提示（列表和详情共用）
import { fmtDate } from "../api";
import { STATUS_LABEL, isClosed, serviceEnded, type Task } from "./api";

export function StatusChip({ t, today }: { t: Task; today: string }) {
  if (serviceEnded(t, today)) return <span className="tk-status closed">服务期已过</span>;
  return <span className={`tk-status pt-${t.status}`}>{STATUS_LABEL[t.status] ?? t.status}</span>;
}

/** 截止：没结束的任务提示还剩几天、超期几天；客户服务显示服务到哪天 */
export function Due({ t, today }: { t: Task; today: string }) {
  if (t.completed_at) return <span className="tk-sla done">{short(fmtDate(t.completed_at), today)} 完成</span>;
  if (!t.due_at || isClosed(t, today)) return null;
  const due = fmtDate(t.due_at);
  if (t.category === "customer_service") return <span className="tk-sla">服务到 {due}</span>;
  const days = Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);
  if (days < 0) return <span className="tk-sla overdue">超期 {-days} 天</span>;
  if (days === 0) return <span className="tk-sla warning">今天截止</span>;
  if (days <= 7) return <span className="tk-sla warning">{days} 天后截止</span>;
  return <span className="tk-sla">{short(due, today)} 截止</span>;
}

/** 今年的日期省掉年份，别的年份写全（明年的 12-08 不能看成这个月） */
const short = (date: string, today: string) => (date.slice(0, 4) === today.slice(0, 4) ? date.slice(5) : date);
