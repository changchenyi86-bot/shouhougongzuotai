// 版本台账（旧系统「ED版本管理」/ops/work-tasks/versions）：客户环境版本、版本变更历史、待核实任务、ED版本目录。
// 数据和规则仍在旧系统，经工作台后台以本人身份转发；字段、口径、校验照旧系统搬过来。环境只带客户、名称、负责人和版本，不碰访问地址和账号
import { useEffect, useState } from "react";
import { portalGet, portalSend } from "../../api";
import type { EDEnvironment, EDVersion, WorkTask } from "../api";

export type VersionTab = "ledger" | "history" | "pending" | "directory";
/** 页签，顺序和名字照旧系统；第三项是页面标题 */
export const VERSION_TABS: [VersionTab, string, string][] = [
  ["ledger", "客户环境版本", "客户ED环境版本台账"],
  ["history", "版本变更历史", "ED版本变更历史"],
  ["pending", "待核实任务", "升级任务待核实"],
  ["directory", "ED版本目录", "ED版本管理"],
];
/** 地址：#ed-tasks/versions（客户环境版本）、#ed-tasks/versions/history、/pending、/directory；?instance=5 只看一套环境 */
export type VersionsRoute = { tab: VersionTab; instance: number };
export const VERSIONS_HOME: VersionsRoute = { tab: "ledger", instance: 0 };
export function readVersionsHash(hash: string): VersionsRoute | null {
  const m = hash.match(/^#ed-tasks\/versions(?:\/(history|pending|directory))?(?:\?instance=(\d+))?$/);
  return m ? { tab: (m[1] as VersionTab) || "ledger", instance: Number(m[2] || 0) } : null;
}
export const versionsHash = ({ tab, instance }: VersionsRoute) => `#ed-tasks/versions${tab === "ledger" ? "" : `/${tab}`}${instance ? `?instance=${instance}` : ""}`;

export interface LedgerEnv extends EDEnvironment {
  confirmed_at: string | null;
  confirmed_by: string;
}
export interface VersionEvent {
  id: number;
  instance_id: number;
  customer_name: string;
  environment: string;
  environment_name: string;
  kind: string;
  result: string;
  from_version: string;
  to_version: string;
  effective_at: string | null;
  recorded_at: string;
  operator: string;
  task_id: number;
  note: string;
  affects_current: boolean;
}
export interface DirVersion extends EDVersion {
  created_by?: string;
}
export interface ChangeBody {
  instance_id: number;
  expected_revision: number;
  kind: string;
  result: string;
  from_version_id: number;
  to_version_id: number;
  effective_at: string;
  note: string;
  request_key: string;
  task_id: number;
  historical: boolean;
}

export const EVENT_LABELS: Record<string, string> = { baseline: "历史登记值", initial: "初始登记", upgrade: "升级", rollback: "回滚", correction: "更正" };
export const RESULT_LABELS: Record<string, string> = { success: "成功", failed: "失败", cancelled: "取消", unverified: "待核实" };
/** 台账筛选里的环境类型，照旧系统 */
export const LEDGER_ENVS = ["生产环境", "测试环境", "仿真环境", "POC环境"];
export const PAGE_SIZE = 20;

type Page<T> = { items: T[] | null; total: number } | null;
type Params = Record<string, string | number | undefined>;
export const fetchLedger = (p: Params) => portalGet<Page<LedgerEnv>>("ops/ed-versions/environments", p);
export const fetchHistory = (p: Params) => portalGet<Page<VersionEvent>>("ops/ed-versions/history", p);
export const fetchPending = (p: Params) => portalGet<Page<WorkTask>>("ops/ed-versions/pending", p);
export const saveChange = (body: ChangeBody) => portalSend<VersionEvent>("POST", "ops/ed-versions/changes", body);
export const archiveEnv = (id: number, revision: number, archived: boolean) =>
  portalSend<unknown>("PUT", `ops/ed-versions/environments/${id}/archive`, { expected_revision: revision, archived });
export const createVersion = (body: { version: string; notes: string; customer_ids: number[] }) => portalSend<DirVersion>("POST", "ops/ed-versions", body);
export const updateVersion = (id: number, body: { notes: string; enabled: boolean; customer_ids: number[] }) =>
  portalSend<DirVersion>("PUT", `ops/ed-versions/${id}`, body);

/** 一次变更的请求标识：重复提交不会多出一条历史 */
export const requestKey = () =>
  `manual:${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

/** 分页取数：条件变了稍等一下再取（打字时不连发），刷新时保留旧数据不闪 */
export function usePaged<T>(load: (() => Promise<Page<T>>) | null, key: string) {
  const [items, setItems] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(Boolean(load));
  const [error, setError] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!load) {
      setItems([]);
      setTotal(0);
      setLoading(false);
      return;
    }
    let stop = false;
    setLoading(true);
    const timer = setTimeout(() => {
      setError("");
      load()
        .then((d) => {
          if (stop) return;
          setItems(d?.items ?? []);
          setTotal(d?.total ?? 0);
        })
        .catch((e: Error) => {
          if (stop) return;
          setItems([]);
          setTotal(0);
          setError(e.message || "版本台账加载失败");
        })
        .finally(() => !stop && setLoading(false));
    }, 200);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // load 跟着 key 变；key 已经包含所有条件
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, n, Boolean(load)]);
  return { items, total, loading, error, reload: () => setN((v) => v + 1) };
}
