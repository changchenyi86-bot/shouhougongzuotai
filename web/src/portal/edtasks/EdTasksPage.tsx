// ED运维任务（含「我的待办」）：版面、按钮、筛选、列表、弹窗都照旧系统「ED运维任务」页签，同事不用改习惯；颜色和字体走工作台
// 旧系统同一页上的运维团队分析（team/）、平台缺陷、公共信息（board/）、故障与投诉（incidents/）、运维治理（governance/）也搬过来了
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Bug,
  ClipboardList,
  Clock,
  Columns3,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { PortalError, fetchPortalMe, type PortalUser } from "../api";
import PortalGate from "../PortalGate";
import PeopleInput from "../PeopleInput";
import { fetchTags } from "../customers/api";
import {
  DATE_PRESETS,
  DEFAULT_COLUMNS,
  DEFAULT_FILTERS,
  OPTIONAL_COLUMNS,
  PRODUCT_TYPE_OPTIONS,
  QUICK_VIEWS,
  SOURCE_FILTER_OPTIONS,
  STATUS_LABELS,
  blockTask,
  canEditTask,
  canReport,
  claimTask,
  completeTask,
  completionText,
  createPlanBatch,
  datePresetRange,
  deadlineText,
  deleteTask,
  fetchLogs,
  fetchStats,
  fetchTask,
  fetchTypes,
  filtersFromParams,
  fmtDateTimeWeek,
  isKnownType,
  isOverdue,
  isWorkTaskAdmin,
  listHash,
  listTasks,
  quickViewFilters,
  readSavedView,
  reportDaily,
  sameFilters,
  sourceLabel,
  transferTask,
  typeCode,
  unblockTask,
  updateTask,
  type CompletionPayload,
  type OptionalColumn,
  type TaskFilters,
  type WorkTask,
  type WorkTaskLog,
  type WorkTaskStats,
  type WorkTaskType,
} from "./api";
import { BlockDialog, CompleteDialog, DeleteDialog, StatusTag, TaskActions, TaskDetail, TransferDialog } from "./TaskDialogs";
import { CUSTOMER_LIST, DailyReportModal, EditTaskModal, PlanBatchModal } from "./TaskForms";
import BoardPanel from "./board/BoardPanel";
import type { BoardKind } from "./board/api";
import { buildTaskBody, defaultPlanCommon, emptyPlanRow, readPref, rowActions, savePref, taskToForm, versionsURL, type ActionKey, type PlanCommon, type PlanRow, type TaskFormValues } from "./logic";
import "../portal.css";
import "../duty/duty.css";
import "../changes/changes.css";
import "./edtasks.css";
import "./board/board.css";
import IncidentsPanel from "./incidents/IncidentsPanel";
import type { Section } from "./incidents/api";
import GovernancePanel from "./governance/GovernancePanel";
import { GOV_HOME, govHash, readGovHash, type GovRoute } from "./governance/api";
import TeamPanel from "./team/TeamPanel";
import { readTeamHash, teamHash, type TeamView } from "./team/api";
import VersionsPanel from "./versions/VersionsPanel";
import TypesPanel from "./types/TypesPanel";
import { VERSIONS_HOME, readVersionsHash, versionsHash, type VersionsRoute } from "./versions/api";

/** 旧系统这一页的页签，顺序照旧系统；版本台账、类型管理是「任务配置」里进去的单独一页，不在页签里 */
type HubTab = "tasks" | "team" | "defects" | "information" | "incidents" | "governance" | "versions" | "types";
const HUB_TABS: { label: string; tab: HubTab; icon: typeof Bug }[] = [
  { label: "ED运维任务", tab: "tasks", icon: ClipboardList },
  { label: "运维团队分析", tab: "team", icon: BarChart3 },
  { label: "运维治理", tab: "governance", icon: ShieldCheck },
  { label: "故障与投诉", tab: "incidents", icon: Activity },
  { label: "平台缺陷", tab: "defects", icon: Bug },
  { label: "公共信息", tab: "information", icon: BookOpen },
];
/**
 * 地址：#ed-tasks、#ed-tasks/task/5（打开任务 5）、#ed-tasks/defects、#ed-tasks/defects/12（打开第 12 条）、#ed-tasks/information/3、
 * 故障与投诉三个子页 #ed-tasks/incidents/7、#ed-tasks/complaints、#ed-tasks/retro/4（打开跟进记录 4），
 * 运维治理 #ed-tasks/governance/41（/mine 只看我待确认的客户）、#ed-tasks/governance/new/retro/4（带来源新建）、#ed-tasks/block-history，
 * 运维团队分析 #ed-tasks/team/personnel，带筛选的任务列表 #ed-tasks/list?assignee=…（团队分析点数字过来，读完筛选就换回 #ed-tasks），
 * 版本台账 #ed-tasks/versions/history?instance=5，任务类型管理 #ed-tasks/types
 */
type View = { tab: HubTab; id: number; section: Section; gov: GovRoute; team: TeamView; versions: VersionsRoute; list?: TaskFilters };
function readHash(): View {
  const rest = { gov: GOV_HOME, team: "overview" as TeamView, versions: VERSIONS_HOME };
  const versions = readVersionsHash(location.hash);
  if (versions) return { tab: "versions", id: 0, section: "incidents", ...rest, versions };
  if (location.hash === "#ed-tasks/types") return { tab: "types", id: 0, section: "incidents", ...rest };
  const gov = readGovHash(location.hash);
  if (gov) return { tab: "governance", id: 0, section: "incidents", ...rest, gov };
  const team = readTeamHash(location.hash);
  if (team) return { tab: "team", id: 0, section: "incidents", ...rest, team };
  const list = location.hash.match(/^#ed-tasks\/list\?(.*)$/);
  if (list) return { tab: "tasks", id: 0, section: "incidents", ...rest, list: filtersFromParams(new URLSearchParams(list[1])) };
  return { ...readTaskHash(), ...rest };
}
function readTaskHash(): Pick<View, "tab" | "id" | "section"> {
  const m = location.hash.match(/^#ed-tasks\/(task|defects|information|incidents|complaints|retro)(?:\/(\d+))?$/);
  const id = Number(m?.[2] || 0);
  if (!m || m[1] === "task") return { tab: "tasks", id, section: "incidents" };
  if (m[1] === "incidents" || m[1] === "complaints" || m[1] === "retro") return { tab: "incidents", id, section: m[1] };
  return { tab: m[1] as HubTab, id, section: "incidents" };
}
const hashOf = ({ tab, id, section, gov, team, versions }: View) => {
  if (tab === "versions") return versionsHash(versions);
  if (tab === "types") return "#ed-tasks/types";
  if (tab === "governance") return govHash(gov);
  if (tab === "team") return teamHash(team);
  if (tab === "tasks") return id ? `#ed-tasks/task/${id}` : "#ed-tasks";
  return `#ed-tasks/${tab === "incidents" ? section : tab}${id ? `/${id}` : ""}`;
};
/** 带着来源记录去平台缺陷 / 公共信息打开登记表 */
type Share = { tab: "defects" | "information"; kind: string; id: number };
const tabOfKind = (kind: BoardKind): HubTab => (kind === "defect" ? "defects" : "information");

export default function EdTasksPage({ notify }: { notify: (text: string) => void }) {
  const [me, setMe] = useState<PortalUser | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [view, setView] = useState(readHash);
  const [share, setShare] = useState<Share | null>(null);
  const loadMe = useCallback(() => {
    setGateError(null);
    fetchPortalMe(true)
      .then(setMe)
      .catch((e: Error) => setGateError(e.message));
  }, []);
  useEffect(loadMe, [loadMe]);
  useEffect(() => {
    const sync = () => setView(readHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const go = useCallback((tab: HubTab, id = 0, section: Section = "incidents", team: TeamView = "overview") => {
    const next = { tab, id, section, gov: GOV_HOME, team, versions: VERSIONS_HOME };
    setView(next);
    history.replaceState(null, "", hashOf(next));
  }, []);
  // 团队分析点数字：新开一条历史去任务列表，浏览器后退能回到团队分析；列表读完筛选后地址换回 #ed-tasks，刷新不再套用
  const drill = useCallback((filters: TaskFilters) => {
    history.pushState(null, "", listHash(filters));
    setView(readHash());
  }, []);
  const openInList = useCallback((id: number) => drill({ ...DEFAULT_FILTERS, scope: "", taskId: String(id) }), [drill]);
  const goTeam = useCallback((team: TeamView) => go("team", 0, "incidents", team), [go]);
  useEffect(() => {
    if (view.list) history.replaceState(null, "", "#ed-tasks");
  }, [view.list]);
  // 运维治理里换子页、开关详情：在当前地址上改一部分
  const goGov = useCallback((patch: Partial<GovRoute>) => {
    setView((cur) => {
      const next: View = { tab: "governance", id: 0, section: "incidents", team: "overview", versions: VERSIONS_HOME, gov: { ...(cur.tab === "governance" ? cur.gov : GOV_HOME), ...patch } };
      history.replaceState(null, "", hashOf(next));
      return next;
    });
  }, []);
  // 版本台账里换页签、只看一套环境：改地址不新增历史，和旧系统一样；返回 ED运维任务新增一条历史，浏览器后退能回到台账
  const goVersions = useCallback((versions: VersionsRoute) => {
    const next: View = { tab: "versions", id: 0, section: "incidents", gov: GOV_HOME, team: "overview", versions };
    setView(next);
    history.replaceState(null, "", hashOf(next));
  }, []);
  const backToTasks = useCallback(() => {
    location.hash = "#ed-tasks";
  }, []);
  const goIncidents = useCallback((section: Section, id = 0) => go("incidents", id, section), [go]);
  const openRecord = useCallback((kind: BoardKind, id: number) => go(tabOfKind(kind), id), [go]);
  const startShare = useCallback(
    (next: Share) => {
      setShare(next);
      go(next.tab);
    },
    [go],
  );
  const shareFrom = useCallback((tab: "defects" | "information", kind: string, id: number) => startShare({ tab, kind, id }), [startShare]);
  const shareToInfo = useCallback((id: number) => startShare({ tab: "information", kind: "defect", id }), [startShare]);
  const closeTask = useCallback(() => go("tasks"), [go]);
  const shareDone = useCallback(() => setShare(null), []);
  if (!me) return <PortalGate what="ED运维任务" oldPath="/ops/work-tasks" error={gateError} onRetry={loadMe} />;
  if (view.tab === "versions")
    return (
      <div className="dt-page et-page">
        <VersionsPanel me={me} notify={notify} route={view.versions} onRoute={goVersions} onBack={backToTasks} />
      </div>
    );
  if (view.tab === "types")
    return (
      <div className="dt-page et-page">
        <TypesPanel me={me} notify={notify} onBack={backToTasks} />
      </div>
    );
  return (
    <div className="dt-page et-page">
      <div className="et-hub" role="navigation" aria-label="ED运维模块">
        {HUB_TABS.map(({ label, tab, icon: Icon }) => (
          <button key={tab} type="button" className={view.tab === tab ? "on" : ""} aria-current={view.tab === tab ? "page" : undefined} onClick={() => go(tab)}>
            <Icon size={15} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      {view.tab === "team" ? (
        <TeamPanel me={me} view={view.team} onView={goTeam} onDrill={drill} onOpenInList={openInList} onShare={(tab, id) => startShare({ tab, kind: "task", id })} />
      ) : view.tab === "governance" ? (
        <GovernancePanel me={me} notify={notify} route={view.gov} onRoute={goGov} />
      ) : view.tab === "incidents" ? (
        <IncidentsPanel me={me} notify={notify} section={view.section} openId={view.id} onGo={goIncidents} onShare={shareFrom} />
      ) : view.tab === "tasks" ? (
        <TasksPanel
          key={view.list ? listHash(view.list) : "tasks"}
          me={me}
          notify={notify}
          preset={view.list}
          openId={view.id}
          onCloseOpened={closeTask}
          onShare={(tab, id) => startShare({ tab, kind: "task", id })}
        />
      ) : (
        <BoardPanel
          key={view.tab}
          kind={view.tab === "defects" ? "defect" : "info"}
          me={me}
          notify={notify}
          openId={view.id}
          share={share?.tab === view.tab ? share : null}
          onOpenRecord={openRecord}
          onShareToInfo={shareToInfo}
          onShareDone={shareDone}
        />
      )}
    </div>
  );
}

type StatsKey = "pending" | "in_progress" | "blocked" | "overdue";
const STAT_CARDS: { key: StatsKey; label: string; note: string; icon: typeof Play; tone: string }[] = [
  { key: "pending", label: "待认领", note: "全部 ED 任务 · 点击查看", icon: ClipboardList, tone: "gray" },
  { key: "in_progress", label: "进行中", note: "当前筛选范围", icon: Play, tone: "blue" },
  { key: "blocked", label: "阻塞", note: "当前筛选范围 · 等待问题解决", icon: AlertTriangle, tone: "amber" },
  { key: "overdue", label: "当前逾期", note: "按当前截止时间 · 阻塞期间不计逾期", icon: Clock, tone: "red" },
];
const SORT_OPTIONS: [string, string][] = [
  ["created_at:desc", "创建时间：最新优先"],
  ["created_at:asc", "创建时间：最早优先"],
  ["due_at:asc", "截止时间：最近优先"],
  ["due_at:desc", "截止时间：最晚优先"],
];

function TasksPanel({
  me,
  notify,
  preset,
  openId,
  onCloseOpened,
  onShare,
}: {
  me: PortalUser;
  notify: (t: string) => void;
  /** 团队分析带过来的筛选，替代上次保存的筛选 */
  preset?: TaskFilters;
  /** 地址里带的任务号：打开它的详情，关掉后地址回到 #ed-tasks */
  openId: number;
  onCloseOpened: () => void;
  onShare: (tab: "defects" | "information", taskId: number) => void;
}) {
  const uid = me.id;
  const viewKey = `ed-work-task-view:${uid}`,
    columnsKey = `ed-work-task-columns:${uid}`,
    recentKey = `ed-work-task-recent:${uid}`,
    planDraftKey = `ed-work-task-plan-draft:${uid}`,
    reportDraftKey = `ed-work-task-report-draft:${uid}`;
  const admin = isWorkTaskAdmin(me);
  const reporter = canReport(me);

  /* ---------- 列表 ---------- */
  const [saved] = useState(() => readSavedView(viewKey));
  const [filters, setFilters] = useState<TaskFilters>(preset || saved.filters);
  const [pageSize, setPageSize] = useState(saved.pageSize);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<WorkTask[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const seq = useRef(0);
  const [statsKey, setStatsKey] = useState(0);

  useEffect(() => {
    savePref(viewKey, { filters, pageSize });
  }, [viewKey, filters, pageSize]);

  const load = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    setError("");
    try {
      const d = await listTasks(filters, page, pageSize);
      if (id !== seq.current) return;
      setItems(Array.isArray(d?.items) ? d.items : []);
      const count = Number(d?.total) || 0;
      setTotal(count);
      const last = Math.max(1, Math.ceil(count / pageSize));
      if (page > last) setPage(last);
    } catch (e) {
      if (id === seq.current) setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [filters, page, pageSize]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => {
      clearTimeout(t);
      seq.current++;
    };
  }, [load]);
  const refresh = useCallback(async () => {
    setStatsKey((k) => k + 1);
    await load();
  }, [load]);
  const applyFilter = (patch: Partial<TaskFilters>) => {
    setFilters((p) => ({ ...p, ...patch }));
    setPage(1);
  };
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  /* ---------- 指标卡：待认领看全部，其余跟着筛选 ---------- */
  const [stats, setStats] = useState<Partial<WorkTaskStats>>({});
  const [pending, setPending] = useState<number | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState("");
  const [pendingError, setPendingError] = useState("");
  useEffect(() => {
    let stop = false;
    setStatsLoading(true);
    const t = setTimeout(() => {
      fetchStats(filters)
        .then((s) => {
          if (stop) return;
          setStats(s ?? {});
          setStatsError("");
        })
        .catch((e: Error) => !stop && setStatsError(e.message || "统计读取失败"))
        .finally(() => !stop && setStatsLoading(false));
    }, 250);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [filters, statsKey]);
  useEffect(() => {
    let stop = false;
    fetchStats({ ...DEFAULT_FILTERS, scope: "" })
      .then((s) => {
        if (stop) return;
        setPending(Number(s?.pending) || 0);
        setPendingError("");
      })
      .catch((e: Error) => !stop && setPendingError(e.message || "统计读取失败"));
    return () => {
      stop = true;
    };
  }, [statsKey]);
  const selectCard = (key: StatsKey) => {
    if (key === "pending") applyFilter(quickViewFilters("pending"));
    else if (key === "overdue") applyFilter({ overdue: true, status: "" });
    else applyFilter({ status: key, overdue: false });
  };

  /* ---------- 类型、客户 ---------- */
  const [types, setTypes] = useState<WorkTaskType[]>([]);
  const [typesError, setTypesError] = useState("");
  useEffect(() => {
    fetchTypes()
      .then((t) => setTypes(t.filter((x) => x.enabled !== false).sort((a, b) => a.sort - b.sort)))
      .catch((e: Error) => setTypesError(e.message || "任务类型读取失败"));
  }, []);
  const [customers, setCustomers] = useState<string[]>([]);
  const [customerIDs, setCustomerIDs] = useState<Record<string, number>>({});
  const [customersError, setCustomersError] = useState("");
  const loadCustomers = useCallback(() => {
    setCustomersError("");
    fetchTags(true)
      .then((tags) => {
        const ids: Record<string, number> = {};
        for (const t of tags) {
          const name = (t.name || "").trim();
          if (name && t.id > 0) ids[name] = ids[name] === undefined || ids[name] === t.id ? t.id : 0;
        }
        setCustomerIDs(ids);
        setCustomers([...new Set(tags.map((t) => (t.name || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN")));
      })
      .catch(() => setCustomersError("客户候选加载失败，请重试加载完整客户列表"));
  }, []);
  useEffect(loadCustomers, [loadCustomers]);

  /* ---------- 弹窗 ---------- */
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [actionError, setActionError] = useState("");
  const [detail, setDetail] = useState<WorkTask | null>(null);
  const [logs, setLogs] = useState<WorkTaskLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const detailSeq = useRef(0);
  const [editing, setEditing] = useState<{ task: WorkTask; form: TaskFormValues } | null>(null);
  const [completing, setCompleting] = useState<WorkTask | null>(null);
  const [blocking, setBlocking] = useState<WorkTask | null>(null);
  const [transferring, setTransferring] = useState<WorkTask | null>(null);
  const [deleting, setDeleting] = useState<WorkTask | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [plan, setPlan] = useState<{ draft?: { common: PlanCommon; rows: PlanRow[] }; key: number } | null>(null);

  const closeDetail = () => {
    detailSeq.current++;
    setDetail(null);
    if (location.hash.startsWith("#ed-tasks/task/")) onCloseOpened();
  };
  const openDetail = async (task: WorkTask) => {
    const id = ++detailSeq.current;
    setActionError("");
    setDetail(task);
    setLogs([]);
    setLogsLoading(true);
    try {
      const [l, fresh] = await Promise.all([fetchLogs(task.id), fetchTask(task.id)]);
      if (id !== detailSeq.current) return;
      if (fresh?.id) setDetail(fresh);
      setLogs([...l].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))));
    } catch (e) {
      if (id === detailSeq.current) setActionError(e instanceof Error ? e.message : "详情加载失败");
    } finally {
      if (id === detailSeq.current) setLogsLoading(false);
    }
  };

  // 地址里带了任务号（从关联记录、跟进任务点过来）：打开这条任务的详情
  useEffect(() => {
    if (!openId) return;
    let stop = false;
    fetchTask(openId)
      .then((t) => {
        if (!stop && t?.id) void openDetail(t);
      })
      .catch((e: Error) => {
        if (stop) return;
        notify(e.message || `任务 #${openId} 打不开`);
        onCloseOpened();
      });
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);

  /** 跑一个改动：成功后刷新列表和指标；任务状态被别人改了（409）也刷新 */
  const run = async (fn: () => Promise<unknown>, done: string) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setActionError("");
    try {
      await fn();
      notify(done);
      await refresh();
      return true;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "操作失败");
      if (e instanceof PortalError && e.status === 409) await refresh();
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const openCreate = () => {
    setActionError("");
    const recent = readPref<{ customer_name?: string; environment?: string; assignee?: string; product_type?: string }>(recentKey, {});
    const hasDraft = readPref(planDraftKey, null) !== null;
    setPlan({
      key: Date.now(),
      draft: hasDraft
        ? undefined
        : {
            common: {
              ...defaultPlanCommon(),
              customer: recent.customer_name || "",
              environment: recent.environment || "",
              assignee: recent.assignee || "",
              productType: recent.product_type || "ED平台",
            },
            rows: [emptyPlanRow()],
          },
    });
  };
  const copyTask = (t: WorkTask) => {
    setActionError("");
    setPlan({
      key: Date.now(),
      draft: {
        common: { ...defaultPlanCommon(), customer: t.customer_name || "", environment: t.environment || "", assignee: t.assignee || "", productType: t.product_type || "ED平台", priority: t.priority || "P3" },
        rows: [{ ...emptyPlanRow(), title: `${t.title}（副本）`, description: t.description || "" }],
      },
    });
  };
  const rememberRecent = (v: { customer_name: string; environment: string; assignee: string; product_type: string }) =>
    savePref(recentKey, { customer_name: v.customer_name, environment: v.environment, assignee: v.assignee, product_type: v.product_type });

  const onAction = (task: WorkTask, key: ActionKey) => {
    setActionError("");
    switch (key) {
      case "claim":
        void run(() => claimTask(task.id), "已认领任务").then((ok) => ok && closeDetail());
        return;
      case "unblock":
        void run(() => unblockTask(task.id), "已解除阻塞").then((ok) => ok && closeDetail());
        return;
      case "complete":
        return setCompleting(task);
      case "block":
        return setBlocking(task);
      case "transfer":
        return setTransferring(task);
      case "delete":
        return setDeleting(task);
      case "copy":
        return copyTask(task);
      case "edit":
        return setEditing({ task, form: taskToForm(task, typeCode(task.task_type, types)) });
    }
  };
  const actionsOf = (t: WorkTask) => rowActions(t, canEditTask(me, t), admin);

  /* ---------- 列 ---------- */
  const [optional, setOptional] = useState<OptionalColumn[]>(() => {
    const v = readPref<unknown>(columnsKey, null);
    return Array.isArray(v) ? OPTIONAL_COLUMNS.map(([k]) => k).filter((k) => v.includes(k)) : DEFAULT_COLUMNS;
  });
  const setColumns = (next: OptionalColumn[]) => {
    setOptional(next);
    savePref(columnsKey, next);
  };
  const columns = useMemo(() => OPTIONAL_COLUMNS.filter(([k]) => optional.includes(k)), [optional]);
  const sortBy = (key: "created_at" | "due_at") => applyFilter({ sortBy: key, sortOrder: filters.sortBy === key && filters.sortOrder === "asc" ? "desc" : "asc" });

  const refreshing = loading && items.length > 0;
  const emptyText = filters.scope === "mine" ? "暂无属于我的ED运维任务，可将「范围」切换为「全部」查看" : "暂无ED运维任务";
  const deadline = (t: WorkTask) => (
    <span title={t.due_at ? fmtDateTimeWeek(t.due_at) : undefined} className={isOverdue(t) ? "et-red et-strong" : undefined}>
      {deadlineText(t.due_at, t.status)}
    </span>
  );
  const optionalCell = (t: WorkTask, k: OptionalColumn) => {
    switch (k) {
      case "task_type":
        return (
          <>
            {t.task_type || "-"}
            {t.task_type && !isKnownType(t.task_type, types) && <span className="dt-amber et-ml"> 待归类</span>}
          </>
        );
      case "source":
        return sourceLabel(t.source);
      case "environment":
        return (
          <div>
            {t.environment || "未设置环境"}
            {t.type_fields?.business_line && <small className="bc-sub-line">{t.type_fields.business_line}</small>}
          </div>
        );
      case "priority":
        return t.priority || "-";
      case "created_by":
        return t.created_by || "-";
      case "created_at":
        return fmtDateTimeWeek(t.created_at);
      case "completed_at":
        return completionText(t);
      case "actual_hours":
        return t.actual_hours ? `${t.actual_hours}h` : "-";
    }
  };

  return (
    <div className="dt-view et-view">
      <div className="bc-head">
        <h2 className="bc-h2">任务执行</h2>
        <div className="bc-head-btns et-head-btns">
          <button type="button" className="tk-btn primary dt-tall" onClick={openCreate}>
            <Plus size={15} aria-hidden="true" />
            新建计划任务
          </button>
          {reporter && (
            <button
              type="button"
              className="tk-btn dt-tall"
              onClick={() => {
                setActionError("");
                setReportOpen(true);
              }}
            >
              <ClipboardList size={15} aria-hidden="true" />
              日常任务填报
            </button>
          )}
          <button type="button" className="tk-btn dt-tall" disabled={loading} onClick={() => void refresh()}>
            <RefreshCw size={14} className={loading ? "dt-spin" : ""} aria-hidden="true" />
            刷新
          </button>
          {(reporter || admin) && (
            <details className="et-config">
              <summary>
                <SlidersHorizontal size={15} aria-hidden="true" />
                任务配置
              </summary>
              <div className="et-config-pop">
                {reporter && (
                  <a href={versionsURL()}>版本管理</a>
                )}
                {admin && (
                  <a href="#ed-tasks/types">类型管理</a>
                )}
              </div>
            </details>
          )}
        </div>
      </div>

      {(error || (!editing && !completing && !blocking && !transferring && !deleting && !detail && !plan && !reportOpen && actionError)) && (
        <p role="alert" className="dt-err">
          {error || actionError}
        </p>
      )}
      {pendingError && (
        <p role="alert" className="dt-err">
          {pendingError}
        </p>
      )}
      {statsError && (
        <p role="alert" className="dt-err">
          {statsError}
        </p>
      )}
      {typesError && (
        <p role="alert" className="dt-err">
          {typesError}
        </p>
      )}
      {customersError && (
        <div role="alert" className="dt-alert">
          <span>{customersError}</span>
          <button type="button" className="tk-btn" onClick={loadCustomers}>
            重新加载客户
          </button>
        </div>
      )}

      <div className="bc-stats et-stats" aria-label="任务状态概览">
        {STAT_CARDS.map((c) => {
          const waiting = c.key === "pending" ? pending === null && !pendingError : statsLoading;
          const failed = c.key === "pending" ? pendingError : statsError;
          const value = c.key === "pending" ? pending : stats[c.key];
          const active = c.key === "overdue" ? filters.overdue : !filters.overdue && filters.status === (c.key === "pending" ? "published" : c.key);
          const Icon = c.icon;
          return (
            <button
              key={c.key}
              type="button"
              aria-pressed={active}
              disabled={waiting}
              className={`dt-card et-stat ${active ? "on" : ""}`}
              onClick={() => selectCard(c.key)}
            >
              <div className="et-stat-top">
                <span>{c.label}</span>
                <span className={`bc-stat-ic ${c.tone}`}>
                  <Icon size={16} aria-hidden="true" />
                </span>
              </div>
              <div className={`et-stat-num ${c.tone === "red" && Number(value) > 0 ? "et-red" : ""}`}>{waiting || failed ? "—" : (value ?? 0)}</div>
              <div className="et-stat-note">
                <span>{failed ? "统计读取失败，可刷新重试" : c.note}</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </div>
            </button>
          );
        })}
      </div>

      <FilterBar filters={filters} applyFilter={applyFilter} resetFilters={() => applyFilter(DEFAULT_FILTERS)} types={types} />

      <section className="dt-card bc-table-card">
        <div className="et-result-head">
          <div className="et-result-title">
            <h3>任务清单</h3>
            {!loading && <span className="bc-count">{total}</span>}
            <span className="dt-small dt-muted">点击标题查看与处理</span>
            {refreshing && (
              <span role="status" className="bc-loading-mark">
                加载中…
              </span>
            )}
          </div>
          <div className="et-result-tools">
            <button type="button" className="dt-link quiet" onClick={() => setColumns(DEFAULT_COLUMNS)}>
              精简视图
            </button>
            <details className="bc-columns et-columns">
              <summary>
                <Columns3 size={14} aria-hidden="true" />
                显示列
              </summary>
              <div className="bc-columns-pop">
                {OPTIONAL_COLUMNS.map(([k, label]) => (
                  <label key={k} className="dt-check">
                    <input type="checkbox" checked={optional.includes(k)} onChange={(e) => setColumns(e.target.checked ? [...optional, k] : optional.filter((x) => x !== k))} />
                    {label}
                  </label>
                ))}
                <button type="button" className="dt-link" onClick={() => setColumns(DEFAULT_COLUMNS)}>
                  恢复默认列
                </button>
                <button type="button" className="dt-link" onClick={() => setColumns(OPTIONAL_COLUMNS.map(([k]) => k))}>
                  显示全部列
                </button>
              </div>
            </details>
          </div>
        </div>
        {items.length > 0 && (
          <>
            <div className={`bc-table-wrap ${refreshing ? "dim" : ""}`}>
              <table className="bc-table et-table">
                <thead>
                  <tr>
                    <th className="bc-sticky-l">任务</th>
                    <th>{optional.includes("environment") ? "客户" : "客户 / 环境"}</th>
                    <th>负责人</th>
                    <th>状态</th>
                    <th aria-sort={filters.sortBy === "due_at" ? (filters.sortOrder === "asc" ? "ascending" : "descending") : "none"}>
                      <SortHead label="当前截止" on={filters.sortBy === "due_at"} asc={filters.sortOrder === "asc"} onClick={() => sortBy("due_at")} />
                    </th>
                    {columns.map(([k, label]) => (
                      <th key={k} aria-sort={k === "created_at" ? (filters.sortBy === "created_at" ? (filters.sortOrder === "asc" ? "ascending" : "descending") : "none") : undefined}>
                        {k === "created_at" ? <SortHead label={label} on={filters.sortBy === "created_at"} asc={filters.sortOrder === "asc"} onClick={() => sortBy("created_at")} /> : label}
                      </th>
                    ))}
                    <th className="bc-sticky-r">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((t) => (
                    <tr key={t.id}>
                      <td className="bc-sticky-l et-title-cell">
                        <button type="button" className="et-title" title={t.title} onClick={() => void openDetail(t)}>
                          {t.title}
                        </button>
                        <div className="et-title-meta">
                          <span className="bc-num">#{t.id}</span>
                          {!optional.includes("task_type") && t.task_type && (
                            <span>
                              {t.task_type}
                              {!isKnownType(t.task_type, types) && " · 待归类"}
                            </span>
                          )}
                          {!optional.includes("source") && <span>{sourceLabel(t.source)}</span>}
                          {!optional.includes("priority") && t.priority && <span className={t.priority === "P1" ? "et-red et-strong" : ""}>{t.priority}</span>}
                        </div>
                      </td>
                      <td className="et-cust">
                        {t.customer_name || "未关联客户"}
                        {!optional.includes("environment") && (
                          <small className="bc-sub-line">{[t.type_fields?.business_line, t.environment].filter(Boolean).join(" · ") || "未设置环境"}</small>
                        )}
                      </td>
                      <td className="bc-nowrap et-strong-text">{t.assignee || "未指派"}</td>
                      <td>
                        <StatusTag status={t.status} />
                      </td>
                      <td className="bc-nowrap">{deadline(t)}</td>
                      {columns.map(([k]) => (
                        <td key={k} className="bc-nowrap">
                          {optionalCell(t, k)}
                        </td>
                      ))}
                      <td className="bc-sticky-r">
                        <TaskActions actions={actionsOf(t)} disabled={busy} onSelect={(k) => onAction(t, k)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className={`bc-cards ${refreshing ? "dim" : ""}`}>
              {items.map((t) => (
                <article key={t.id} className="bc-card">
                  <div className="bc-card-top">
                    <button type="button" className="bc-name" onClick={() => void openDetail(t)}>
                      {t.title}
                    </button>
                    <StatusTag status={t.status} />
                  </div>
                  <p className="dt-small dt-muted et-card-meta">
                    <span>{t.customer_name || "未关联客户"}</span>
                    <span>{t.assignee || "待认领"}</span>
                    {deadline(t)}
                  </p>
                  {optional.includes("completed_at") && t.status === "completed" && t.completed_at && <p className="dt-small dt-muted">完成时间：{completionText(t)}</p>}
                  <TaskActions actions={actionsOf(t)} disabled={busy} onSelect={(k) => onAction(t, k)} />
                </article>
              ))}
            </div>
          </>
        )}
        {loading && !items.length && (
          <div className="tk-loading bc-table-loading">
            <span className="spinner" />
            加载中...
          </div>
        )}
        {!loading && !items.length && !error && (
          <div className="dt-empty">
            <strong className="bc-empty-title">{emptyText}</strong>
            <p className="dt-small">可调整筛选条件，或新建计划任务安排工作。</p>
          </div>
        )}
      </section>

      <div className="bc-pager">
        <span>
          共 {total} 条记录，每页
          <select
            className="bc-input et-pagesize"
            aria-label="每页条数"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
          >
            {[20, 50, 100].map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          条
        </span>
        <div className="bc-pager-btns">
          <button type="button" className="tk-btn dt-tall" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
            上一页
          </button>
          <span className="et-page-no">{page}</span>
          <button type="button" className="tk-btn dt-tall" disabled={page >= lastPage || loading} onClick={() => setPage(page + 1)}>
            下一页
          </button>
          <span className="dt-small dt-muted">共 {lastPage} 页</span>
        </div>
      </div>

      <datalist id={CUSTOMER_LIST}>
        {customers.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>

      {detail && (
        <TaskDetail
          task={detail}
          types={types}
          logs={logs}
          logsLoading={logsLoading}
          error={actionError}
          actions={actionsOf(detail)}
          busy={busy || logsLoading}
          onAction={(k) => onAction(detail, k)}
          onShare={(tab) => {
            closeDetail();
            onShare(tab, detail.id);
          }}
          onClose={closeDetail}
        />
      )}
      {editing && (
        <EditTaskModal
          initial={editing.form}
          completed={editing.task.status === "completed"}
          types={types}
          busy={busy}
          error={actionError || customersError}
          onClose={() => setEditing(null)}
          onSubmit={(v) =>
            void run(() => updateTask(editing.task.id, buildTaskBody(v, typeCode(v.task_type, types))), "任务已更新").then((ok) => {
              if (!ok) return;
              rememberRecent(v);
              setEditing(null);
              closeDetail();
            })
          }
        />
      )}
      {plan && (
        <PlanBatchModal
          key={plan.key}
          initialDraft={plan.draft}
          draftKey={planDraftKey}
          types={types}
          customerIDs={customerIDs}
          busy={busy}
          error={actionError || customersError}
          onClose={() => setPlan(null)}
          onSubmit={async (payload) => {
            const ok = await run(() => createPlanBatch(payload), `已新建 ${payload.items.length} 条计划任务`);
            if (ok) {
              const first = payload.items[0];
              rememberRecent({ customer_name: first.customer_name, environment: first.environment, assignee: first.assignee, product_type: first.product_type });
            }
            return ok;
          }}
        />
      )}
      {reportOpen && (
        <DailyReportModal
          types={types}
          assigneeName={me.name}
          draftKey={reportDraftKey}
          busy={busy}
          error={actionError || customersError}
          onClose={() => setReportOpen(false)}
          onSubmit={async (payload) => {
            if (busyRef.current) return null;
            busyRef.current = true;
            setBusy(true);
            setActionError("");
                    try {
              const result = await reportDaily(payload);
              if (result && result.created > 0) {
                const text = result.failed > 0 ? `已补录 ${result.created} 条日常任务，另有 ${result.failed} 行需修正` : `已补录 ${result.created} 条日常任务`;
                notify(text);
              }
              await refresh();
              return result;
            } catch (e) {
              setActionError(e instanceof Error ? e.message : "提交失败");
              return null;
            } finally {
              busyRef.current = false;
              setBusy(false);
            }
          }}
        />
      )}
      {completing && (
        <CompleteDialog
          task={completing}
          types={types}
          busy={busy}
          error={actionError}
          onClose={() => setCompleting(null)}
          onSubmit={(p: CompletionPayload) =>
            void run(() => completeTask(completing.id, p), "任务已完成").then((ok) => {
              if (!ok) return;
              setCompleting(null);
              closeDetail();
            })
          }
        />
      )}
      {blocking && (
        <BlockDialog
          task={blocking}
          busy={busy}
          error={actionError}
          onClose={() => setBlocking(null)}
          onSubmit={(reason) =>
            void run(() => blockTask(blocking.id, reason), "任务已标记阻塞").then((ok) => {
              if (!ok) return;
              setBlocking(null);
              closeDetail();
            })
          }
        />
      )}
      {transferring && (
        <TransferDialog
          task={transferring}
          busy={busy}
          error={actionError}
          onClose={() => setTransferring(null)}
          onSubmit={(assignee) =>
            void run(() => transferTask(transferring.id, assignee), `任务已转派给 ${assignee}`).then((ok) => {
              if (!ok) return;
              setTransferring(null);
              closeDetail();
            })
          }
        />
      )}
      {deleting && (
        <DeleteDialog
          task={deleting}
          busy={busy}
          error={actionError}
          onClose={() => setDeleting(null)}
          onConfirm={() =>
            void run(() => deleteTask(deleting.id), "任务已删除").then((ok) => {
              if (!ok) return;
              setDeleting(null);
              closeDetail();
            })
          }
        />
      )}
    </div>
  );
}

function SortHead({ label, on, asc, onClick }: { label: string; on: boolean; asc: boolean; onClick: () => void }) {
  return (
    <button type="button" className="et-sort" aria-label={`按${label}${on && asc ? "降序" : "升序"}排序`} onClick={onClick}>
      {label}
      {on && (asc ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />)}
    </button>
  );
}

/* ---------- 筛选条：快捷视图、搜索、状态、范围、更多筛选、排序、已选条件 ---------- */

function FilterBar({
  filters,
  applyFilter,
  resetFilters,
  types,
}: {
  filters: TaskFilters;
  applyFilter: (p: Partial<TaskFilters>) => void;
  resetFilters: () => void;
  types: WorkTaskType[];
}) {
  const [expanded, setExpanded] = useState(false);
  const chips: { label: string; clear: Partial<TaskFilters> }[] = [];
  if (filters.taskId) chips.push({ label: `任务：#${filters.taskId}`, clear: { taskId: "" } });
  if (filters.q) chips.push({ label: `关键词：${filters.q}`, clear: { q: "" } });
  if (filters.scope) chips.push({ label: "我的任务", clear: { scope: "" } });
  if (filters.status) chips.push({ label: STATUS_LABELS[filters.status] || filters.status, clear: { status: "" } });
  if (filters.activeOnly) chips.push({ label: "仅未完成", clear: { activeOnly: false } });
  if (filters.overdue) chips.push({ label: "逾期", clear: { overdue: false } });
  if (filters.completedRecorded) chips.push({ label: "有完成日期", clear: { completedRecorded: false } });
  for (const [k, label] of [
    ["taskType", "类型"],
    ["priority", "优先级"],
    ["assignee", "负责人"],
    ["customerName", "客户"],
    ["source", "来源"],
    ["productType", "产品"],
    ["environment", "环境"],
  ] as const)
    if (filters[k])
      chips.push({
        label: `${label}：${k === "source" ? SOURCE_FILTER_OPTIONS.find(([v]) => v === filters[k])?.[1] || filters[k] : filters[k]}`,
        clear: { [k]: "", ...(k === "assignee" ? { assigneeExact: false } : k === "customerName" ? { customerExact: false } : {}) },
      });
  for (const [s, e, label] of [
    ["createdStart", "createdEnd", "创建"],
    ["dueStart", "dueEnd", "截止"],
    ["completedStart", "completedEnd", "完成"],
  ] as const)
    if (filters[s] || filters[e]) chips.push({ label: `${label}：${filters[s] || "不限"} ～ ${filters[e] || "不限"}`, clear: { [s]: "", [e]: "" } });

  const select = (label: string, key: "taskType" | "priority" | "source" | "productType", options: [string, string][]) => (
    <label className="bc-sel">
      <span>{label}</span>
      <select value={filters[key]} onChange={(e) => applyFilter({ [key]: e.target.value })}>
        <option value="">全部</option>
        {options.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="dt-card dt-pad bc-filters">
      <div className="bc-quick et-quick" aria-label="快捷任务视图">
        {QUICK_VIEWS.map(([k, label]) => {
          const preset = quickViewFilters(k);
          const on = sameFilters(preset, filters);
          return (
            <button key={k} type="button" aria-pressed={on} className={on ? "on" : ""} onClick={() => applyFilter(preset)}>
              {label}
            </button>
          );
        })}
      </div>
      <div className="et-filter-row">
        <div className="bc-search-box et-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" aria-label="搜索任务" value={filters.q} placeholder="搜索标题、内容或客户" onChange={(e) => applyFilter({ q: e.target.value })} />
        </div>
        <label className="bc-sel">
          <span>状态</span>
          <select value={filters.status} onChange={(e) => applyFilter({ status: e.target.value })}>
            <option value="">全部</option>
            {Object.entries(STATUS_LABELS).map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="bc-sel">
          <span>范围</span>
          <select value={filters.scope} onChange={(e) => applyFilter({ scope: e.target.value === "mine" ? "mine" : "" })}>
            <option value="">全部任务</option>
            <option value="mine">我的任务</option>
          </select>
        </label>
        <button type="button" className="tk-btn et-more-filters" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <SlidersHorizontal size={14} aria-hidden="true" />
          {expanded ? "收起筛选" : "更多筛选"}
        </button>
        <label className="bc-sel">
          <span>排序</span>
          <select
            value={`${filters.sortBy}:${filters.sortOrder}`}
            onChange={(e) => {
              const [sortBy, sortOrder] = e.target.value.split(":");
              applyFilter({ sortBy: sortBy as TaskFilters["sortBy"], sortOrder: sortOrder as TaskFilters["sortOrder"] });
            }}
          >
            {SORT_OPTIONS.map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </label>
      </div>
      {expanded && (
        <div className="bc-advanced">
          <div className="et-adv-grid">
            {select(
              "类型",
              "taskType",
              types.map((t) => [t.name, t.name]),
            )}
            {select(
              "优先级",
              "priority",
              ["P1", "P2", "P3"].map((v) => [v, v]),
            )}
            {select("来源", "source", SOURCE_FILTER_OPTIONS)}
            {select(
              "产品",
              "productType",
              PRODUCT_TYPE_OPTIONS.map((v) => [v, v]),
            )}
            <label className="bc-sel">
              <span>环境</span>
              <input type="text" className="bc-input" value={filters.environment} placeholder="环境名称" onChange={(e) => applyFilter({ environment: e.target.value })} />
            </label>
            <div className="bc-sel">
              <span>负责人</span>
              <PeopleInput ariaLabel="负责人筛选" value={filters.assignee} placeholder="姓名" onChange={(v) => applyFilter({ assignee: v, assigneeExact: false })} />
            </div>
            <label className="bc-sel">
              <span>客户</span>
              <input
                type="text"
                className="bc-input"
                list={CUSTOMER_LIST}
                value={filters.customerName}
                placeholder="客户名称"
                onChange={(e) => applyFilter({ customerName: e.target.value, customerExact: false })}
              />
            </label>
          </div>
          <label className="dt-check">
            <input type="checkbox" checked={filters.activeOnly} onChange={(e) => applyFilter({ activeOnly: e.target.checked })} />
            仅显示未完成任务
          </label>
          {(
            [
              ["createdStart", "createdEnd", "创建时间"],
              ["dueStart", "dueEnd", "截止时间"],
              ["completedStart", "completedEnd", "完成时间（上海时区）"],
            ] as const
          ).map(([s, e, label]) => (
            <div key={s} className="bc-date-row">
              <span className="bc-date-label">{label}</span>
              <input
                type="date"
                aria-label={`${label}开始日期`}
                value={filters[s]}
                max={filters[e] || undefined}
                onChange={(ev) => applyFilter({ [s]: ev.target.value })}
              />
              <span className="dt-small">至</span>
              <input type="date" aria-label={`${label}结束日期`} value={filters[e]} min={filters[s] || undefined} onChange={(ev) => applyFilter({ [e]: ev.target.value })} />
              {DATE_PRESETS.map(([preset, text]) => (
                <button
                  key={preset}
                  type="button"
                  className="bc-preset"
                  aria-label={`${label}筛选${text}`}
                  onClick={() => {
                    const [from, to] = datePresetRange(preset);
                    applyFilter({ [s]: from, [e]: to });
                  }}
                >
                  {text}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      {chips.length > 0 && (
        <div className="bc-chips" aria-label="已选筛选条件">
          {chips.map((c) => (
            <button key={c.label} type="button" aria-label={`清除${c.label}`} onClick={() => applyFilter(c.clear)}>
              {c.label} ×
            </button>
          ))}
          <button type="button" className="bc-clear" onClick={() => applyFilter({ ...DEFAULT_FILTERS, scope: "" })}>
            清除全部
          </button>
          <button type="button" className="bc-clear et-reset" onClick={resetFilters}>
            恢复默认
          </button>
        </div>
      )}
    </section>
  );
}
