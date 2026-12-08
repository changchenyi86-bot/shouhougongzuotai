// 团队分析里的弹窗和小部件：待协调信息、关联改进任务、个人逾期明细、选日期 / 周 / 月，字段、校验、提示照旧系统
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import Modal from "../../duty/Modal";
import {
  DEFAULT_FILTERS,
  ENVIRONMENT_OPTIONS,
  STATUS_LABELS,
  fmtDateTime,
  listTasks,
  requiredTypeFieldsError,
  typeCode,
  typeFieldSpecs,
  usesEDVersions,
  type WorkTask,
  type WorkTaskType,
} from "../api";
import { EnvironmentField, TypeField, useVersions } from "../fields";
import { environmentBindingError, toIsoString, versionSelectionError } from "../logic";
import {
  createTask,
  fetchMemberOverdue,
  periodFrom,
  periodTo,
  saveCoordination,
  saveImprovement,
  type Grain,
  type ImprovementContext,
  type MemberOverduePage,
  type MemberOverdueView,
  type TrendPoint,
} from "./api";

/* ---------- 待协调信息 ---------- */

const COORD_FIELDS = [
  ["impact", "影响", "影响哪个客户或交付，是否需要优先处理"],
  ["dependency", "依赖方", "需要哪个人或团队协助"],
  ["next_step", "下一步", "需要对方提供什么，接下来做什么"],
] as const;
export function CoordinationModal({ task, onClose, onSaved }: { task: WorkTask; onClose: () => void; onSaved: () => void }) {
  const [value, setValue] = useState(() => task.management?.coordination || { impact: "", dependency: "", next_step: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (clear = false) => {
    if (busy) return;
    if (!clear && Object.values(value).some((t) => !t.trim())) return setError("请填写影响、依赖方和下一步");
    setBusy(true);
    setError("");
    try {
      await saveCoordination(task.id, clear ? null : value);
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message || "保存失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="待协调信息"
      description={task.title}
      size="lg"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          {task.management?.coordination && (
            <button type="button" className="tk-btn" disabled={busy} onClick={() => void save(true)}>
              取消协调标记
            </button>
          )}
          <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void save()}>
            保存
          </button>
        </>
      }
    >
      <fieldset className="tm-form" disabled={busy}>
        {COORD_FIELDS.map(([key, label, placeholder]) => (
          <label key={key} className="dt-field">
            <span>{label} *</span>
            <textarea
              aria-label={`协调${label}`}
              rows={key === "dependency" ? 1 : 2}
              maxLength={key === "dependency" ? 500 : 2000}
              value={value[key]}
              placeholder={placeholder}
              onChange={(e) => setValue({ ...value, [key]: e.target.value })}
            />
          </label>
        ))}
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
      </fieldset>
    </Modal>
  );
}

/* ---------- 关联改进任务：挑一条已有任务，或新建一条改进任务 ---------- */

export function ImprovementModal({ context, types, onClose, onSaved }: { context: ImprovementContext; types: WorkTaskType[]; onClose: () => void; onSaved: () => void }) {
  const editing = context.improvement;
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<WorkTask[]>([]);
  const [selected, setSelected] = useState<WorkTask | null>(editing || null);
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState("");
  const [taskType, setTaskType] = useState("");
  const [environment, setEnvironment] = useState(context.task?.environment || "");
  const [customer, setCustomer] = useState(context.task?.customer_name || "");
  const [dueAt, setDueAt] = useState("");
  const [typeFields, setTypeFields] = useState<Record<string, string>>({});
  const useVer = mode === "new" && usesEDVersions("ED平台", taskType, types);
  const versions = useVersions(useVer);
  const [measure, setMeasure] = useState(editing?.management?.improvement_measure || "");
  const [result, setResult] = useState(editing?.management?.improvement_result || "");
  const [confirmation, setConfirmation] = useState(editing?.management?.improvement_sources?.find((s) => s.issue === context.issue)?.confirmation || "");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (mode !== "existing" || editing) return;
    let stop = false;
    const t = setTimeout(() => {
      setLoading(true);
      listTasks({ ...DEFAULT_FILTERS, scope: "", productType: "ED平台", q: query }, 1, 50)
        .then((d) => !stop && setCandidates((d?.items || []).filter((x) => x.id !== context.task?.id)))
        .catch((e: Error) => !stop && setError(e.message || "任务加载失败"))
        .finally(() => !stop && setLoading(false));
    }, 250);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [mode, query, editing, context.task?.id]);
  const save = async () => {
    if (busy) return;
    if (!measure.trim()) return setError("请填写改进措施");
    if (context.issue && !confirmation.trim()) return setError("请填写问题确认依据，确认后再关联治理");
    if (mode === "existing" && !selected) return setError("请选择改进任务");
    if (mode === "new") {
      if (!title.trim() || !taskType || !environment) return setError("请填写标题并选择任务类型和环境");
      if (!customer.trim()) return setError("请选择或填写关联客户");
      if (!dueAt.trim()) return setError("请选择截止时间");
      const fe = requiredTypeFieldsError(taskType, typeFields, typeCode(taskType, types));
      if (fe) return setError(fe);
      if (useVer) {
        const ve = versionSelectionError(typeFields, versions) || environmentBindingError(typeFields);
        if (ve) return setError(ve);
      }
      if (!Number.isFinite(new Date(dueAt).getTime())) return setError("请选择有效截止时间");
    }
    setBusy(true);
    setError("");
    const sources = context.task ? [{ task_id: context.task.id }] : context.issue ? [{ issue: context.issue, confirmation: confirmation.trim() }] : [];
    try {
      if (mode === "new")
        await createTask({
          title: title.trim(),
          description: measure.trim(),
          assignee: assignee.trim(),
          task_type: taskType,
          type_fields: typeFields,
          environment,
          product_type: "ED平台",
          customer_name: customer.trim(),
          due_at: toIsoString(dueAt),
          priority: "P3",
          management: { improvement_sources: sources, improvement_measure: measure.trim() },
        });
      else await saveImprovement(selected!.id, { sources, measure: measure.trim(), result: result.trim() });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message || "保存失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={editing ? "更新改进措施与结果" : "关联改进任务"}
      description={context.task?.title || (context.issue ? `疑似问题 · ${context.issue}` : "")}
      size="xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? "保存中…" : "保存"}
          </button>
        </>
      }
    >
      <fieldset className="tm-form" disabled={busy}>
        {!editing && (
          <div className="tm-seg" role="group" aria-label="改进任务来源">
            {(["existing", "new"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={mode === k}
                className={mode === k ? "on" : ""}
                onClick={() => {
                  setMode(k);
                  setError("");
                }}
              >
                {k === "existing" ? "关联已有任务" : "新建改进任务"}
              </button>
            ))}
          </div>
        )}
        {mode === "existing" ? (
          editing ? (
            <p className="tm-strong">{editing.title}</p>
          ) : (
            <>
              <input className="tm-input" aria-label="搜索改进任务" placeholder="按任务标题搜索" value={query} onChange={(e) => setQuery(e.target.value)} />
              <label className="dt-field">
                <span className="sr-only">选择改进任务</span>
                <select
                  aria-label="选择改进任务"
                  value={selected?.id || ""}
                  onChange={(e) => {
                    const t = candidates.find((x) => x.id === Number(e.target.value)) || null;
                    setSelected(t);
                    if (t) {
                      setMeasure(t.management?.improvement_measure || t.description || "");
                      setResult(t.management?.improvement_result || "");
                    }
                  }}
                >
                  <option value="">{loading ? "加载中…" : "请选择任务"}</option>
                  {candidates.map((t) => (
                    <option key={t.id} value={t.id}>
                      #{t.id} {t.title} · {t.assignee || "未指派"}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )
        ) : (
          <>
            <label className="dt-field">
              <span>任务标题 *</span>
              <input aria-label="改进任务标题" value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <div className="tm-form-grid">
              <label className="dt-field">
                <span>任务类型 *</span>
                <select
                  aria-label="改进任务类型"
                  value={taskType}
                  onChange={(e) => {
                    setTaskType(e.target.value);
                    setTypeFields({});
                  }}
                >
                  <option value="">请选择</option>
                  {types
                    .filter((t) => t.enabled !== false && t.name !== "日常任务")
                    .map((t) => (
                      <option key={t.code} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="dt-field">
                <span>环境 *</span>
                <select aria-label="改进任务环境" value={environment} onChange={(e) => setEnvironment(e.target.value)}>
                  <option value="">请选择</option>
                  {ENVIRONMENT_OPTIONS.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
            </div>
            {useVer && <EnvironmentField active customer={customer} environment={environment} fields={typeFields} ariaLabel="改进任务具体环境" onChange={setTypeFields} />}
            {typeFieldSpecs(typeCode(taskType, types)).map((s) => (
              <div key={s.key} className="dt-field">
                <span>
                  {s.label}
                  {s.required ? " *" : ""}
                </span>
                <TypeField
                  customerID={Number(typeFields.customer_id || 0)}
                  spec={s}
                  ariaLabel={`改进任务${s.label}`}
                  value={typeFields[s.key] || ""}
                  onChange={(v) => setTypeFields((p) => ({ ...p, [s.key]: v }))}
                  versions={useVer ? versions : undefined}
                />
              </div>
            ))}
            <label className="dt-field">
              <span>负责人</span>
              <input aria-label="改进任务负责人" value={assignee} placeholder="姓名，多人可用顿号分隔" onChange={(e) => setAssignee(e.target.value)} />
            </label>
            <div className="tm-form-grid">
              <label className="dt-field">
                <span>关联客户 *</span>
                <input aria-label="改进任务客户" value={customer} onChange={(e) => setCustomer(e.target.value)} />
              </label>
              <label className="dt-field">
                <span>截止时间 *</span>
                <input type="datetime-local" aria-label="改进任务截止时间" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
              </label>
            </div>
          </>
        )}
        {context.issue && (
          <label className="dt-field">
            <span>问题确认依据 *</span>
            <textarea aria-label="问题确认依据" rows={2} value={confirmation} placeholder="已检查哪些任务，确认需要共同治理的原因" onChange={(e) => setConfirmation(e.target.value)} />
          </label>
        )}
        <label className="dt-field">
          <span>改进措施 *</span>
          <textarea aria-label="改进措施" rows={3} maxLength={4000} value={measure} onChange={(e) => setMeasure(e.target.value)} />
        </label>
        {mode === "existing" && (
          <label className="dt-field">
            <span>改进结果</span>
            <textarea aria-label="改进结果" rows={2} maxLength={4000} value={result} placeholder="实际完成了什么，是否减少重复消耗" onChange={(e) => setResult(e.target.value)} />
          </label>
        )}
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
      </fieldset>
    </Modal>
  );
}

/* ---------- 个人逾期未完成率明细 ---------- */

const OVERDUE_VIEWS: { value: MemberOverdueView; label: string; count: "overdue_open_count" | "due_count" | "observing_open_count" }[] = [
  { value: "overdue", label: "逾期未完成", count: "overdue_open_count" },
  { value: "due", label: "已过观察期到期任务", count: "due_count" },
  { value: "observing", label: "观察期内待跟进", count: "observing_open_count" },
];
const minute = (v?: string | null) => (v && Number.isFinite(Date.parse(v)) ? fmtDateTime(v).slice(0, 16) : "—");
export function MemberOverdueDialog({
  member,
  start,
  end,
  initialView,
  refreshKey,
  onClose,
  onOpenTask,
}: {
  member: string;
  start: string;
  end: string;
  initialView: MemberOverdueView;
  refreshKey: string;
  onClose: () => void;
  onOpenTask: (t: WorkTask) => void;
}) {
  const [view, setView] = useState(initialView);
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ key: string; data?: MemberOverduePage; error?: string } | null>(null);
  const key = JSON.stringify([member, start, end, view, page, refreshKey, retry]);
  useEffect(() => {
    let stop = false;
    fetchMemberOverdue(member, start, end, view, page)
      .then((d) => {
        if (!d || !Array.isArray(d.items) || !d.stats || !Number.isInteger(d.total) || d.total < 0) throw new Error("个人逾期明细响应格式无效");
        if (stop) return;
        const last = Math.max(1, Math.ceil(d.total / 20));
        if (page > last) return setPage(last);
        setState({ key, data: d });
      })
      .catch((e: Error) => !stop && setState({ key, error: e.message || "加载失败" }));
    return () => {
      stop = true;
    };
  }, [key, member, start, end, view, page]);
  const cur = state?.key === key ? state : null;
  const data = cur?.data;
  const stats = data?.stats;
  const pages = data ? Math.max(1, Math.ceil(data.total / 20)) : 1;
  return (
    <Modal
      title={`${member} · 个人逾期未完成率`}
      description={`${start || "最早记录"} 至 ${end || "当前"} · 按当前截止日期归属 · 北京时间`}
      size="5xl"
      onClose={onClose}
      className="tm-overdue"
      footer={
        <div className="tm-overdue-foot">
          <span>{data ? `共 ${data.total} 项 · 第 ${page} / ${pages} 页` : cur?.error ? "明细加载失败" : "正在加载…"}</span>
          <span className="tm-btns">
            <button type="button" className="tk-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              上一页
            </button>
            <button type="button" className="tk-btn" disabled={!data || page >= pages} onClick={() => setPage((p) => p + 1)}>
              下一页
            </button>
          </span>
        </div>
      }
    >
      <section aria-label="个人逾期统计结果" className="tm-overdue-head">
        <div>
          <p className="tm-muted">本期逾期未完成率</p>
          <p className="tm-overdue-rate">{stats?.rate != null && stats.due_count > 0 ? `${stats.rate.toFixed(1)}%` : "—"}</p>
          <p className="tm-muted">{stats ? `逾期未完成 ${stats.overdue_open_count} 项 / 已过观察期 ${stats.due_count} 项` : "等待统计结果"}</p>
          {stats && stats.due_count > 0 && stats.due_count < 5 && <p className="tm-amber">小样本，仅供跟进参考</p>}
        </div>
        <div className="tm-note">
          <p>所选期间内到期且超过 3 个自然日观察期仍未完成的常规任务占比。改期按当前截止时间计；已完成退出分子，阻塞期间及日常填报不计入。</p>
          {stats && <p className="tm-faint">更新于 {minute(stats.as_of)}</p>}
        </div>
      </section>
      <div role="tablist" aria-label="个人逾期明细范围" className="tm-tabs">
        {OVERDUE_VIEWS.map((v) => (
          <button
            key={v.value}
            type="button"
            role="tab"
            aria-selected={view === v.value}
            className={view === v.value ? "on" : ""}
            onClick={() => {
              setView(v.value);
              setPage(1);
            }}
          >
            {v.label}
            {stats ? `（${stats[v.count]}）` : ""}
          </button>
        ))}
      </div>
      {!cur ? (
        <p role="status" className="tm-empty">
          正在加载个人逾期明细…
        </p>
      ) : cur.error ? (
        <div role="alert" className="tm-empty tm-red">
          <p>{cur.error}</p>
          <button type="button" className="tk-btn" onClick={() => setRetry((n) => n + 1)}>
            重试
          </button>
        </div>
      ) : !data?.items.length ? (
        <p className="tm-empty">{view === "overdue" ? "暂无已过观察期且仍未完成的任务" : view === "due" ? "暂无已过观察期的到期任务，不计算比例" : "暂无观察期内待跟进任务"}</p>
      ) : (
        <div className="tm-table-wrap plain">
          <table aria-label="个人逾期任务明细" className="tm-table wide">
            <thead>
              <tr>
                {["事项 / 客户 / 环境", "当前状态", "当前截止时间", "观察期结束", "逾期时长 / 阻塞原因", "操作"].map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.items.map((t) => (
                <tr key={t.id}>
                  <td className="tm-col-wide">
                    <p className="tm-strong">{t.title}</p>
                    <p className="tm-muted">
                      {t.customer_name || "未关联客户"} · {t.environment || "环境未登记"}
                    </p>
                  </td>
                  <td>
                    <span className={`et-status ${t.status}`}>{STATUS_LABELS[t.status] || t.status}</span>
                  </td>
                  <td className="tm-num tm-nowrap">{minute(t.due_at)}</td>
                  <td className="tm-num tm-nowrap">{minute(t.observation_ends_at)}</td>
                  <td className="tm-col-reason">
                    <p>{t.status === "completed" ? "已完成，退出逾期分子" : t.overdue_days != null ? `距截止 ${t.overdue_days.toFixed(1)} 天` : "—"}</p>
                    {t.block_reason && t.status !== "completed" && <p className="tm-amber">{t.block_reason}</p>}
                  </td>
                  <td>
                    <button type="button" className="dt-link" aria-label={`查看任务：${t.title}`} onClick={() => onOpenTask(t)}>
                      查看 →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

/* ---------- 选日期 / 周 / 月：只能选分析范围里有的周期 ---------- */

const slash = (d: string) => d.replace(/-/g, "/");
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const monthOffset = (month: string, n: number) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
export function pickerLabel(p: TrendPoint, grain: Grain) {
  if (grain === "month") {
    const [y, m] = p.date.split("-");
    return `${y}年${Number(m)}月`;
  }
  if (grain === "week") return `${slash(periodFrom(p))} — ${slash(periodTo(p))}`;
  const wd = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", weekday: "short" }).format(new Date(`${p.date}T00:00:00+08:00`));
  return `${slash(p.date)} ${wd}`;
}
export function PeriodPicker({
  periods,
  grain,
  value,
  onChange,
  ariaLabel = "选择工时明细日期",
  align = "start",
  placeholder,
}: {
  periods: TrendPoint[];
  grain: Grain;
  value: string;
  onChange: (date: string) => void;
  ariaLabel?: string;
  align?: "start" | "end";
  placeholder?: string;
}) {
  const selected = periods.find((p) => p.date === value) || periods[0];
  const first = periods[0] ? periodFrom(periods[0]).slice(0, 7) : "";
  const tail = periods[periods.length - 1];
  const last = tail ? periodTo(tail).slice(0, 7) : "";
  const selectedMonth = selected ? periodFrom(selected).slice(0, 7) : "";
  const [viewMonth, setViewMonth] = useState(selectedMonth);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (selectedMonth) setViewMonth(selectedMonth);
  }, [value, grain, selectedMonth]);
  // 弹层别伸出屏幕
  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    const el = panel.current;
    el.style.transform = "";
    const r = el.getBoundingClientRect();
    const shift = r.left < 16 ? 16 - r.left : r.right > window.innerWidth - 16 ? window.innerWidth - 16 - r.right : 0;
    if (shift) el.style.transform = `translateX(${shift}px)`;
  }, [open, grain]);
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('[data-selected="true"]')?.focus();
    const outside = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (!selected || !first) return null;
  const active = viewMonth >= first && viewMonth <= last ? viewMonth : first;
  const choose = (d: string) => {
    onChange(d);
    setOpen(false);
    trigger.current?.focus();
  };
  const year = Number(active.slice(0, 4)),
    month = Number(active.slice(5));
  const offset = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const days = Array.from({ length: 42 }, (_, i) => new Date(Date.UTC(year, month - 1, i - offset + 1)).toISOString().slice(0, 10));
  const inMonth = periods.filter((p) => periodFrom(p).slice(0, 7) <= active && periodTo(p).slice(0, 7) >= active);
  const go = (n: number) => {
    const t = monthOffset(active, grain === "month" ? n * 12 : n);
    setViewMonth(t < first ? first : t > last ? last : t);
  };
  const prevOff = grain === "month" ? year <= Number(first.slice(0, 4)) : active <= first;
  const nextOff = grain === "month" ? year >= Number(last.slice(0, 4)) : active >= last;
  return (
    <div ref={root} className="tm-picker">
      <button ref={trigger} type="button" className="tm-picker-btn" aria-label={ariaLabel} aria-expanded={open} aria-controls={id} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)}>
        <CalendarDays size={16} aria-hidden="true" />
        <span>{placeholder || pickerLabel(selected, grain)}</span>
        <ChevronDown size={14} className="tm-faint" aria-hidden="true" />
      </button>
      {open && (
        <div ref={panel} id={id} role="dialog" aria-label="工时明细周期选择" className={`tm-picker-pop ${align}`}>
          <div className="tm-picker-head">
            <button type="button" aria-label={grain === "month" ? "上一年" : "上个月"} disabled={prevOff} onClick={() => go(-1)}>
              <ChevronLeft size={16} />
            </button>
            <b>
              {year}年{grain === "month" ? "" : `${month}月`}
            </b>
            <button type="button" aria-label={grain === "month" ? "下一年" : "下个月"} disabled={nextOff} onClick={() => go(1)}>
              <ChevronRight size={16} />
            </button>
          </div>
          {grain === "day" ? (
            <>
              <div className="tm-picker-week">
                {WEEKDAYS.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </div>
              <div className="tm-picker-days">
                {days.map((d) => {
                  const p = periods.find((x) => x.date === d),
                    on = d === value;
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-label={`选择${d}`}
                      aria-pressed={on}
                      data-selected={on}
                      className={on ? "on" : ""}
                      disabled={!p || d.slice(0, 7) !== active}
                      onClick={() => choose(d)}
                    >
                      {Number(d.slice(8))}
                      {p?.partial && <i aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </>
          ) : grain === "month" ? (
            <div className="tm-picker-months">
              {Array.from({ length: 12 }, (_, i) => {
                const d = `${year}-${String(i + 1).padStart(2, "0")}`,
                  p = periods.find((x) => x.date === d),
                  on = d === value;
                return (
                  <button key={d} type="button" aria-label={`选择${d}`} aria-pressed={on} data-selected={on} className={on ? "on" : ""} disabled={!p} onClick={() => choose(d)}>
                    {i + 1}月{p?.partial && <i aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="tm-picker-weeks">
              {inMonth.map((p) => {
                const on = p.date === value;
                return (
                  <button key={p.date} type="button" aria-label={`选择${periodFrom(p)}至${periodTo(p)}`} aria-pressed={on} data-selected={on} className={on ? "on" : ""} onClick={() => choose(p.date)}>
                    <span>
                      {slash(periodFrom(p))} — {slash(periodTo(p))}
                    </span>
                    {on ? <Check size={14} /> : (p.partial || p.clipped) && <i aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}
          <p className="tm-picker-tip">仅可选择当前分析范围内的{grain === "day" ? "日期" : grain === "week" ? "周" : "月份"}</p>
        </div>
      )}
    </div>
  );
}
