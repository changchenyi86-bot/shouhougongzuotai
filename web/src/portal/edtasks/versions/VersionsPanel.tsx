// 版本台账（旧系统「ED版本管理」）：从 ED运维任务的「任务配置 → 版本管理」进来，任务表单里的「当前版本 / 历史」「登记 / 管理版本」也到这里。
// 四个页签、筛选、表格、三个弹窗（版本历史、登记变更 / 核实、登记版本）都照旧系统，颜色、字体走工作台
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ClipboardCheck, History, Layers, Plus, RefreshCw, Search, Server } from "lucide-react";
import type { PortalUser } from "../../api";
import Modal from "../../duty/Modal";
import { fetchTags, type CustomerTag } from "../../customers/api";
import { canReport, fetchVersions, fmtDateTime, type EDVersion, type WorkTask } from "../api";
import { toDatetimeLocal } from "../logic";
import {
  EVENT_LABELS,
  LEDGER_ENVS,
  PAGE_SIZE,
  RESULT_LABELS,
  VERSION_TABS,
  archiveEnv,
  createVersion,
  fetchHistory,
  fetchLedger,
  fetchPending,
  requestKey,
  saveChange,
  updateVersion,
  usePaged,
  type DirVersion,
  type LedgerEnv,
  type VersionTab,
  type VersionsRoute,
} from "./api";
import "../incidents/incidents.css";
import "./versions.css";

const TAB_ICON: Record<VersionTab, typeof Server> = { ledger: Server, history: History, pending: ClipboardCheck, directory: Layers };
const LEDGER_DESC = "按客户及具体环境管理当前版本，追踪实际升级、回滚和更正。";
const when = (v?: string | null) => (v ? fmtDateTime(v) : "未记录");
const taskHref = (id: number) => `#ed-tasks/task/${id}`;

export default function VersionsPanel({
  me,
  notify,
  route,
  onRoute,
  onBack,
}: {
  me: PortalUser;
  notify: (t: string) => void;
  route: VersionsRoute;
  onRoute: (r: VersionsRoute) => void;
  onBack: () => void;
}) {
  const canManage = canReport(me);
  return (
    <section className="vl-page" aria-label="ED版本管理">
      <div className="vl-top">
        <div className="ic-subnav dt-card" role="tablist" aria-label="ED版本管理模块">
          {VERSION_TABS.map(([key, label]) => {
            const Icon = TAB_ICON[key];
            return (
              <button key={key} type="button" role="tab" aria-selected={route.tab === key} className={route.tab === key ? "on" : ""} onClick={() => onRoute({ ...route, tab: key })}>
                <Icon size={15} aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </div>
        {route.instance > 0 && (
          <button type="button" className="dt-link vl-all" onClick={() => onRoute({ ...route, instance: 0 })}>
            查看全部环境
          </button>
        )}
        <button type="button" className="dt-link vl-back" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          返回 ED运维任务
        </button>
      </div>
      {route.tab === "ledger" ? (
        <Ledger key={route.instance} instance={route.instance} canManage={canManage} notify={notify} />
      ) : route.tab === "history" ? (
        <>
          <Head tab="history" desc={LEDGER_DESC} />
          <HistoryTable key={route.instance} instance={route.instance} />
        </>
      ) : route.tab === "pending" ? (
        <Pending canManage={canManage} notify={notify} />
      ) : (
        <Directory canManage={canManage} notify={notify} />
      )}
    </section>
  );
}

function Head({ tab, desc, children }: { tab: VersionTab; desc: string; children?: ReactNode }) {
  return (
    <div className="bc-head">
      <div>
        <h2 className="bc-h2">{VERSION_TABS.find(([k]) => k === tab)?.[2]}</h2>
        <p className="dt-sub">{desc}</p>
      </div>
      {children && <div className="bc-head-btns">{children}</div>}
    </div>
  );
}

function Pager({ total, page, unit, loading, onPage }: { total: number; page: number; unit: string; loading: boolean; onPage: (p: number) => void }) {
  return (
    <div className="bc-pager">
      <span>
        共 {total} {unit}
      </span>
      <div className="bc-pager-btns">
        <button type="button" className="tk-btn" disabled={page <= 1 || loading} onClick={() => onPage(page - 1)}>
          上一页
        </button>
        <span className="vl-page-no">{page}</span>
        <button type="button" className="tk-btn" disabled={page * PAGE_SIZE >= total || loading} onClick={() => onPage(page + 1)}>
          下一页
        </button>
      </div>
    </div>
  );
}

function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <button type="button" className="tk-btn dt-tall" onClick={onClick}>
      <RefreshCw size={14} className={loading ? "dt-spin" : ""} aria-hidden="true" />
      刷新
    </button>
  );
}

/** 表格外壳：表头、加载中、没有数据 */
function Table({ cols, loading, empty, colsClass = "", children }: { cols: string[]; loading: boolean; empty: ReactNode | null; colsClass?: string; children: ReactNode }) {
  return (
    <section className="dt-card vl-card">
      <div className={`bc-table-wrap ${loading && !empty ? "dim" : ""}`}>
        <table className={`bc-table vl-table ${colsClass}`}>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {empty !== null ? (
              <tr>
                <td colSpan={cols.length} className="vl-state">
                  {empty}
                </td>
              </tr>
            ) : (
              children
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
/** 没有行时显示什么：第一次加载显示「加载中…」 */
const emptyState = (d: { loading: boolean; items: unknown[] }, none: ReactNode) => (d.items.length ? null : d.loading ? "加载中…" : none);

/* ---------- 客户环境版本 ---------- */

function Ledger({ instance, canManage, notify }: { instance: number; canManage: boolean; notify: (t: string) => void }) {
  const [customer, setCustomer] = useState("");
  const [environment, setEnvironment] = useState("");
  const [version, setVersion] = useState("");
  const [used, setUsed] = useState("");
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<LedgerEnv | null>(null);
  const [editing, setEditing] = useState<LedgerEnv | null>(null);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState("");
  const params = {
    customer: customer.trim(),
    environment,
    version: version.trim(),
    historical_version: used.trim(),
    instance_id: instance || undefined,
    include_archived: archived ? "1" : "0",
    page,
    page_size: PAGE_SIZE,
  };
  const data = usePaged(() => fetchLedger(params), JSON.stringify(params));
  const set = (fn: (v: string) => void) => (v: string) => {
    fn(v);
    setPage(1);
  };
  const archive = async (item: LedgerEnv) => {
    if (busy) return;
    setBusy(item.instance_id);
    setError("");
    try {
      await archiveEnv(item.instance_id, item.revision, !item.archived);
      notify(item.archived ? "环境已恢复" : "环境已归档，版本历史已保留");
      data.reload();
    } catch (e) {
      setError((e as Error).message || "归档失败");
    } finally {
      setBusy(0);
    }
  };
  return (
    <>
      <Head tab="ledger" desc={LEDGER_DESC} />
      <div className="vl-filters">
        <input className="bc-input" aria-label="版本台账客户" placeholder="客户名称" value={customer} onChange={(e) => set(setCustomer)(e.target.value)} />
        <select className="bc-input" aria-label="版本台账环境类型" value={environment} onChange={(e) => set(setEnvironment)(e.target.value)}>
          <option value="">全部环境类型</option>
          {LEDGER_ENVS.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <input className="bc-input" aria-label="台账当前版本" placeholder="当前版本" value={version} onChange={(e) => set(setVersion)(e.target.value)} />
        <input className="bc-input vl-wide" aria-label="台账曾用版本" placeholder="成功使用过的历史版本" value={used} onChange={(e) => set(setUsed)(e.target.value)} />
        <label className="dt-check">
          <input
            type="checkbox"
            checked={archived}
            onChange={(e) => {
              setArchived(e.target.checked);
              setPage(1);
            }}
          />
          含已归档环境
        </label>
        <RefreshButton loading={data.loading} onClick={data.reload} />
      </div>
      <p className="dt-foot-hint">每行对应客户的一套具体ED环境。初始登记、更正、升级及回滚均保留记录；历史登记值核实后才能用于新升级计划。</p>
      {(error || data.error) && (
        <p role="alert" className="dt-err">
          {error || data.error}
        </p>
      )}
      <Table
        cols={["客户", "环境类型 / 名称", "当前版本", "确认状态", "最近确认 / 人员", "操作"]}
        loading={data.loading}
        empty={emptyState(
          data,
          <>
            暂无匹配环境，可先在
            <a className="dt-link vl-inline" href="#customers">
              客户资料
            </a>
            维护具体环境。
          </>,
        )}
      >
        {data.items.map((item) => (
          <tr key={item.instance_id}>
            <td className="vl-nowrap">
              <span className="vl-strong">{item.customer_name}</span>
              <span className="bc-sub-line faint">{item.owner || "未维护运维负责人"}</span>
            </td>
            <td className="vl-env">
              <span className="vl-strong">{item.environment}</span>
              <span className="bc-sub-line">
                {item.name || `环境 #${item.instance_id}`}
                {item.archived ? " · 已归档" : ""}
              </span>
            </td>
            <td className="vl-mono vl-version">{item.current_version || <span className="vl-none">未登记</span>}</td>
            <td>
              <span className={`ic-pill ${item.confirmed ? "ok" : "warn"}`}>{item.confirmed ? "已确认" : "待核实"}</span>
            </td>
            <td className="vl-nowrap vl-small">
              {when(item.confirmed_at)}
              <span className="bc-sub-line">{item.confirmed_by || "—"}</span>
            </td>
            <td>
              <div className="vl-acts">
                <button type="button" className="dt-link" onClick={() => setHistory(item)}>
                  版本历史
                </button>
                {canManage && (
                  <>
                    {!item.archived && (
                      <button type="button" className="dt-link" onClick={() => setEditing(item)}>
                        登记变更 / 核实
                      </button>
                    )}
                    <button type="button" className="dt-link quiet" disabled={busy > 0} onClick={() => void archive(item)}>
                      {busy === item.instance_id ? "处理中…" : item.archived ? "恢复" : "归档"}
                    </button>
                  </>
                )}
              </div>
            </td>
          </tr>
        ))}
      </Table>
      <Pager total={data.total} page={page} unit="套环境" loading={data.loading} onPage={setPage} />
      {history && (
        <Modal title={`版本历史 · ${history.customer_name} · ${history.name}`} size="5xl" className="vl-history-modal" onClose={() => setHistory(null)}>
          <HistoryTable instance={history.instance_id} inModal />
        </Modal>
      )}
      {editing && (
        <ChangeModal
          target={editing}
          task={null}
          onClose={() => setEditing(null)}
          onSaved={() => {
            notify("版本变更已保存");
            data.reload();
          }}
        />
      )}
    </>
  );
}

/* ---------- 版本变更历史（页签和弹窗共用；弹窗标题已写明环境，表里不再重复客户 / 环境一列） ---------- */

function HistoryTable({ instance, inModal = false }: { instance: number; inModal?: boolean }) {
  const [version, setVersion] = useState("");
  const [result, setResult] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [page, setPage] = useState(1);
  const params = { instance_id: instance || undefined, version: version.trim(), result, start, end, page, page_size: PAGE_SIZE };
  const data = usePaged(() => fetchHistory(params), JSON.stringify(params));
  const set = (fn: (v: string) => void) => (v: string) => {
    fn(v);
    setPage(1);
  };
  return (
    <div className="vl-history">
      <p className="dt-foot-hint">记录实际生效/执行时间与登记时间。失败、取消和待核实登记值均单独标记；历史补录保留当前版本。</p>
      <div className="vl-filters">
        <input className="bc-input" aria-label="查询历史版本" placeholder="原版本或目标版本" value={version} onChange={(e) => set(setVersion)(e.target.value)} />
        <select className="bc-input" aria-label="历史执行结果" value={result} onChange={(e) => set(setResult)(e.target.value)}>
          <option value="">全部结果</option>
          {Object.entries(RESULT_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input className="bc-input vl-date" type="date" aria-label="历史开始日期" max={end || undefined} value={start} onChange={(e) => set(setStart)(e.target.value)} />
        <input className="bc-input vl-date" type="date" aria-label="历史结束日期" min={start || undefined} value={end} onChange={(e) => set(setEnd)(e.target.value)} />
        <RefreshButton loading={data.loading} onClick={data.reload} />
      </div>
      {data.error && (
        <p role="alert" className="dt-err">
          {data.error}
        </p>
      )}
      <Table
        cols={[...(inModal ? [] : ["客户 / 环境"]), "变更", "版本", "结果", "生效/执行时间", "登记时间 / 人员", "任务 / 说明"]}
        loading={data.loading}
        empty={emptyState(data, "暂无匹配的版本记录")}
      >
        {data.items.map((e) => (
          <tr key={e.id}>
            {!inModal && (
              <td className="vl-env">
                <span className="vl-strong">{e.customer_name}</span>
                <span className="bc-sub-line">
                  {e.environment} · {e.environment_name}
                </span>
              </td>
            )}
            <td className="vl-nowrap">
              <span className="vl-strong">{EVENT_LABELS[e.kind] || e.kind}</span>
              <span className="bc-sub-line faint">{e.affects_current ? "更新台账" : "历史/执行记录"}</span>
            </td>
            <td className="vl-mono vl-nowrap">
              {e.from_version || "未登记"} → {e.to_version || "—"}
            </td>
            <td>
              <span className={`ic-pill ${e.result === "success" ? "ok" : "warn"}`}>{RESULT_LABELS[e.result] || e.result}</span>
            </td>
            <td className="vl-nowrap">{when(e.effective_at)}</td>
            <td className="vl-nowrap vl-small">
              {when(e.recorded_at)}
              <span className="bc-sub-line">{e.operator}</span>
            </td>
            <td className="vl-note">
              {e.task_id > 0 && (
                <a className="dt-link vl-task" href={taskHref(e.task_id)}>
                  任务 #{e.task_id}
                </a>
              )}
              {e.note}
            </td>
          </tr>
        ))}
      </Table>
      <Pager total={data.total} page={page} unit="条记录" loading={data.loading} onPage={setPage} />
    </div>
  );
}

/* ---------- 待核实任务 ---------- */

function Pending({ canManage, notify }: { canManage: boolean; notify: (t: string) => void }) {
  const [customer, setCustomer] = useState("");
  const [page, setPage] = useState(1);
  const [task, setTask] = useState<WorkTask | null>(null);
  const params = { customer: customer.trim(), page, page_size: PAGE_SIZE };
  const data = usePaged(() => fetchPending(params), JSON.stringify(params));
  return (
    <>
      <Head tab="pending" desc={LEDGER_DESC} />
      <p className="dt-amber-box vl-pending-note">这些任务已登记为完成，但尚未确认具体环境、实际版本和执行结果。核实后仅补充历史，保留当前版本；当前值需通过台账单独确认。</p>
      <div className="vl-filters">
        <input
          className="bc-input"
          aria-label="待核实客户"
          placeholder="客户名称"
          value={customer}
          onChange={(e) => {
            setCustomer(e.target.value);
            setPage(1);
          }}
        />
        <RefreshButton loading={data.loading} onClick={data.reload} />
      </div>
      {data.error && (
        <p role="alert" className="dt-err">
          {data.error}
        </p>
      )}
      <Table cols={["任务", "客户 / 环境类型", "登记版本", "完成日期", "操作"]} loading={data.loading} empty={emptyState(data, "暂无待核实任务")}>
        {data.items.map((t) => (
          <tr key={t.id}>
            <td className="vl-task-cell">
              <a className="vl-task-title" href={taskHref(t.id)}>
                <span className="vl-id">#{t.id}</span> {t.title}
              </a>
            </td>
            <td className="vl-nowrap">
              <span className="vl-strong">{t.customer_name}</span>
              <span className="bc-sub-line">{t.environment}</span>
            </td>
            <td className="vl-mono vl-nowrap">
              {t.type_fields?.current_version || "未记录"} → {t.type_fields?.target_version || "未记录"}
            </td>
            <td className="vl-nowrap">{when(t.completed_at)}</td>
            <td>
              {canManage && (
                <button type="button" className="dt-link" onClick={() => setTask(t)}>
                  核实并补录历史
                </button>
              )}
            </td>
          </tr>
        ))}
      </Table>
      <Pager total={data.total} page={page} unit="条" loading={data.loading} onPage={setPage} />
      {task && (
        <ChangeModal
          target={null}
          task={task}
          onClose={() => setTask(null)}
          onSaved={() => {
            notify("任务结果已核实，历史已补录，当前版本保持原值");
            data.reload();
          }}
        />
      )}
    </>
  );
}

/* ---------- 登记变更 / 核实升级任务 ---------- */

function ChangeModal({ target, task, onClose, onSaved }: { target: LedgerEnv | null; task: WorkTask | null; onClose: () => void; onSaved: () => void }) {
  const [versions, setVersions] = useState<EDVersion[] | null>(null);
  const [versionsError, setVersionsError] = useState("");
  const loadVersions = () => {
    setVersionsError("");
    fetchVersions(true)
      .then(setVersions)
      .catch((e: Error) => setVersionsError(e.message || "版本列表加载失败"));
  };
  useEffect(loadVersions, []);
  // 核实任务：按任务绑定的环境，或任务的客户和环境类型列出可选的具体环境
  const bound = task?.type_fields?.environment_instance_id || "";
  const candidates = usePaged(
    task ? () => fetchLedger({ instance_id: bound || undefined, customer: bound ? "" : task.customer_name, environment: task.environment || "", page_size: 200 }) : null,
    `candidates:${task?.id ?? 0}`,
  );
  const matching = useMemo(
    () =>
      task
        ? candidates.items.filter((i) => (i.customer_name === task.customer_name || i.customer_id === Number(task.type_fields?.customer_id)) && i.environment === task.environment)
        : [],
    [candidates.items, task],
  );
  const [instance, setInstance] = useState(target?.instance_id || 0);
  const [kind, setKind] = useState(task ? "upgrade" : target?.current_version ? (target.confirmed ? "upgrade" : "correction") : "initial");
  const [result, setResult] = useState(task ? "" : "success");
  const [historical, setHistorical] = useState(Boolean(task));
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [at, setAt] = useState(task ? "" : toDatetimeLocal(new Date().toISOString()));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const key = useRef(requestKey());
  // 核实任务时带出任务登记的原版本、目标版本（目录里有的才带）
  useEffect(() => {
    if (!task || !versions) return;
    const has = (v?: string) => (v && versions.some((x) => x.version === v) ? v : "");
    setFrom(has(task.type_fields?.current_version));
    setTo(has(task.type_fields?.target_version));
  }, [task, versions]);
  const selected = target || matching.find((i) => i.instance_id === instance);
  const byName = (v: string) => versions?.find((x) => x.version === v);
  const targets = (versions ?? []).filter(
    (v) => (v.enabled || historical || kind !== "upgrade") && (historical || !v.customer_ids?.length || v.customer_ids.includes(selected?.customer_id || 0)),
  );
  const save = async () => {
    if (saving) return;
    const toID = byName(to)?.id || 0,
      fromID = byName(from)?.id || 0;
    if (!selected || !result || !toID || !at || !note.trim() || (historical && kind !== "initial" && !fromID)) {
      setError("请选择具体环境、版本、实际时间并填写依据");
      return;
    }
    const time = new Date(at);
    if (!Number.isFinite(time.getTime())) {
      setError("时间格式无效");
      return;
    }
    if (!versions || versionsError) {
      setError("请先加载版本列表");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await saveChange({
        instance_id: selected.instance_id,
        expected_revision: selected.revision,
        kind,
        result,
        from_version_id: fromID,
        to_version_id: toID,
        effective_at: time.toISOString(),
        note: note.trim(),
        request_key: key.current,
        task_id: task?.id || 0,
        historical,
      });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message || "保存失败");
    } finally {
      setSaving(false);
    }
  };
  const loadingVersions = !versions && !versionsError;
  const picker = (label: string, value: string, onChange: (v: string) => void, items: EDVersion[], listId: string) => (
    <label className="dt-field">
      <span>{label}</span>
      <input
        list={listId}
        aria-label={label.replace(" *", "")}
        value={value}
        disabled={loadingVersions || Boolean(versionsError)}
        placeholder={loadingVersions ? "版本加载中…" : `输入关键词搜索${label.includes("原版本") ? "实际原版本" : "目标版本"}`}
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id={listId}>
        {items.map((v) => (
          <option key={v.id} value={v.version}>
            {[v.enabled ? "" : "已停用", v.notes].filter(Boolean).join(" · ")}
          </option>
        ))}
      </datalist>
    </label>
  );
  const loadError = error || versionsError || candidates.error;
  return (
    <Modal
      title={task ? `核实升级任务 #${task.id}` : "登记环境版本变更"}
      description={task ? `${task.customer_name} · ${task.title}` : `${target?.customer_name || ""} · ${target?.environment || ""} · ${target?.name || ""}`}
      size="xl"
      busy={saving}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn dt-tall" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary dt-tall" disabled={saving || loadingVersions} onClick={() => void save()}>
            {saving ? "保存中…" : "保存变更记录"}
          </button>
        </>
      }
    >
      <fieldset className="vl-form" disabled={saving}>
        {task && (
          <label className="dt-field">
            <span>关联具体环境 *</span>
            <select aria-label="核实任务环境" value={instance} onChange={(e) => setInstance(Number(e.target.value))}>
              <option value={0}>{candidates.loading ? "环境加载中…" : "请选择客户的实际环境"}</option>
              {matching.map((i) => (
                <option key={i.instance_id} value={i.instance_id}>
                  {i.name} · {i.current_version || "未维护"}
                </option>
              ))}
            </select>
          </label>
        )}
        {selected && (
          <p className="vl-current">
            台账当前版本：<span className="vl-mono">{selected.current_version || "未登记"}</span> · {selected.confirmed ? "已确认" : "待核实"}
          </p>
        )}
        <div className="vl-grid">
          <label className="dt-field">
            <span>变更类型</span>
            <select aria-label="版本变更类型" value={kind} onChange={(e) => setKind(e.target.value)}>
              {["initial", "upgrade", "rollback", "correction"].map((v) => (
                <option key={v} value={v}>
                  {EVENT_LABELS[v]}
                </option>
              ))}
            </select>
          </label>
          <label className="dt-field">
            <span>执行结果</span>
            <select aria-label="版本执行结果" value={result} onChange={(e) => setResult(e.target.value)}>
              <option value="">请选择实际结果</option>
              <option value="success">成功</option>
              <option value="failed">失败</option>
              <option value="cancelled">取消</option>
            </select>
          </label>
        </div>
        <label className="dt-check">
          <input type="checkbox" aria-label="仅补录历史" checked={historical} disabled={Boolean(task)} onChange={(e) => setHistorical(e.target.checked)} />
          仅补录历史，保留当前版本
        </label>
        {historical && kind !== "initial" && picker("实际原版本 *", from, setFrom, versions ?? [], "vl-from-versions")}
        {picker("目标 / 更正后版本 *", to, setTo, targets, "vl-to-versions")}
        <label className="dt-field">
          <span>实际生效 / 执行时间 *</span>
          <input aria-label="版本实际时间" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <label className="dt-field">
          <span>变更依据 / 说明 *</span>
          <textarea aria-label="版本变更说明" maxLength={4000} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="dt-foot-hint">
          {historical
            ? "本次只补充历史。无法确认实际时间或原版本时，请保留待核实状态。"
            : result === "success"
              ? "成功后更新当前版本，并保留原版本及变更记录。"
              : "本次保存执行结果，当前版本保持原值。"}
        </p>
        {loadError && (
          <p role="alert" className="dt-err">
            {loadError}
            {versionsError && !error && (
              <button type="button" className="dt-link vl-inline" onClick={loadVersions}>
                重试
              </button>
            )}
          </p>
        )}
      </fieldset>
    </Modal>
  );
}

/* ---------- ED版本目录 ---------- */

function Directory({ canManage, notify }: { canManage: boolean; notify: (t: string) => void }) {
  const [items, setItems] = useState<DirVersion[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [customers, setCustomers] = useState<CustomerTag[]>([]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState<DirVersion | "new" | null>(null);
  const load = () => {
    setLoading(true);
    setError("");
    fetchVersions(true)
      .then((v) => setItems(v as DirVersion[]))
      .catch((e: Error) => setError(e.message || "加载版本失败"))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);
  useEffect(() => {
    fetchTags()
      .then(setCustomers)
      .catch(() => setError("客户列表加载失败，请稍后重试"));
  }, []);
  const q = query.trim().toLowerCase();
  const shown = (items ?? []).filter((v) => (!status || (status === "enabled") === v.enabled) && `${v.version} ${v.notes}`.toLowerCase().includes(q));
  const customerNames = (ids: number[]) => customers.filter((c) => ids.includes(c.id)).map((c) => c.name).join("、") || `指定 ${ids.length} 个客户`;
  return (
    <>
      <Head tab="directory" desc="统一登记 ED 平台版本，版本升级任务直接选择。停用版本保留历史记录，可继续作为当前版本。">
        {canManage && (
          <button type="button" className="tk-btn primary dt-tall" onClick={() => setEditing("new")}>
            <Plus size={14} aria-hidden="true" />
            登记版本
          </button>
        )}
      </Head>
      {!canManage && <p className="dt-info vl-quiet-note">当前账号可查看版本；运维组成员及任务管理员可登记和维护。</p>}
      <div className="vl-filters">
        <span className="bc-search-box vl-search">
          <Search size={15} aria-hidden="true" />
          <input aria-label="搜索版本" placeholder="搜索版本号或说明" value={query} onChange={(e) => setQuery(e.target.value)} />
        </span>
        <select className="bc-input" aria-label="版本状态" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="enabled">启用</option>
          <option value="disabled">已停用</option>
        </select>
        <RefreshButton loading={loading} onClick={load} />
      </div>
      {error && (
        <p role="alert" className="dt-err">
          {error}
        </p>
      )}
      <Table
        cols={["版本号", "版本说明", "适用客户", "状态", "登记人", "登记时间", "操作"]}
        loading={loading}
        empty={
          shown.length
            ? null
            : loading && !items
              ? "加载中…"
              : query || status
                ? "没有匹配的版本，可调整搜索关键词或状态筛选条件。"
                : error
                  ? "版本加载失败，请点击刷新按钮重试。"
                  : canManage
                    ? "暂无登记版本，点击右上角「登记版本」维护 ED 版本清单。"
                    : "暂无已登记的 ED 版本。"
        }
      >
        {shown.map((v) => (
          <tr key={v.id}>
            <td className="vl-mono vl-strong vl-nowrap">{v.version}</td>
            <td className="vl-notes">{v.notes || "—"}</td>
            <td className="vl-small vl-nowrap">{v.customer_ids?.length ? customerNames(v.customer_ids) : "全客户通用"}</td>
            <td>
              <span className={`ic-pill ${v.enabled ? "ok" : ""}`}>{v.enabled ? "启用" : "已停用"}</span>
            </td>
            <td className="vl-nowrap">{v.created_by || "—"}</td>
            <td className="vl-nowrap">{when(v.created_at)}</td>
            <td>
              {canManage && (
                <button type="button" className="dt-link" onClick={() => setEditing(v)}>
                  编辑
                </button>
              )}
            </td>
          </tr>
        ))}
      </Table>
      <p className="dt-foot-hint">共 {shown.length} 个版本。登记后版本号固定；如登记有误，可停用后重新登记。</p>
      {editing && (
        <VersionModal
          item={editing === "new" ? null : editing}
          customers={customers}
          onClose={() => setEditing(null)}
          onSaved={(text) => {
            notify(text);
            load();
          }}
        />
      )}
    </>
  );
}

function VersionModal({ item, customers, onClose, onSaved }: { item: DirVersion | null; customers: CustomerTag[]; onClose: () => void; onSaved: (text: string) => void }) {
  const [version, setVersion] = useState(item?.version || "");
  const [notes, setNotes] = useState(item?.notes || "");
  const [enabled, setEnabled] = useState(item?.enabled ?? true);
  const [scoped, setScoped] = useState(Boolean(item?.customer_ids?.length));
  const [ids, setIds] = useState<number[]>(item?.customer_ids || []);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    if (saving) return;
    if (!version.trim()) return setError("请填写版本号");
    if (scoped && !ids.length) return setError("请至少选择一个适用客户");
    setSaving(true);
    setError("");
    try {
      const customer_ids = scoped ? ids : [];
      if (item) await updateVersion(item.id, { notes: notes.trim(), enabled, customer_ids });
      else await createVersion({ version: version.trim(), notes: notes.trim(), customer_ids });
      onSaved(item ? "版本信息已更新" : `版本 ${version.trim()} 已登记，可在升级任务中选择`);
      onClose();
    } catch (e) {
      setError((e as Error).message || "保存失败");
    } finally {
      setSaving(false);
    }
  };
  const k = search.trim();
  return (
    <Modal
      title={item ? `编辑版本 · ${item.version}` : "登记ED版本"}
      description="登记后即可在版本升级任务中选择。"
      size="lg"
      busy={saving}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn dt-tall" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary dt-tall" disabled={saving} onClick={() => void save()}>
            {saving ? "保存中…" : "保存"}
          </button>
        </>
      }
    >
      <fieldset className="vl-form" disabled={saving}>
        <label className="dt-field">
          <span>版本号 *</span>
          <input aria-label="版本号" maxLength={128} disabled={Boolean(item)} value={version} placeholder="如：v2.4.0" onChange={(e) => setVersion(e.target.value)} />
        </label>
        <label className="dt-field">
          <span>版本说明</span>
          <textarea aria-label="版本说明" maxLength={4000} rows={4} value={notes} placeholder="可填写升级内容、适用范围等" onChange={(e) => setNotes(e.target.value)} />
        </label>
        <label className="dt-check">
          <input type="checkbox" aria-label="限定版本适用客户" checked={scoped} onChange={(e) => setScoped(e.target.checked)} />
          限定适用客户（用于客户定制版本）
        </label>
        {scoped && (
          <div className="vl-scope">
            <span className="bc-search-box">
              <Search size={15} aria-hidden="true" />
              <input aria-label="搜索版本适用客户" placeholder="搜索客户名称" value={search} onChange={(e) => setSearch(e.target.value)} />
            </span>
            <div className="vl-scope-list">
              {customers
                .filter((c) => c.name.includes(k))
                .map((c) => (
                  <label key={c.id} className="dt-check">
                    <input type="checkbox" checked={ids.includes(c.id)} onChange={(e) => setIds((cur) => (e.target.checked ? [...cur, c.id] : cur.filter((x) => x !== c.id)))} />
                    {c.name}
                  </label>
                ))}
            </div>
            <p className="dt-foot-hint">已选择 {ids.length} 个客户</p>
          </div>
        )}
        {item && (
          <label className="dt-check">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            启用（可作为新计划的目标版本）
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
