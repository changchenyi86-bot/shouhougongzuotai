// 任务记录页签：筛选、列表、详情、更新进度、核实版本、新建和编辑，流程和旧系统一样
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { PortalError, type PortalUser } from "../api";
import PeopleInput from "../PeopleInput";
import { fetchCustomerTags } from "../tasks/api";
import { ChangeDetail, ProgressDialog, ProgressTag, VersionDialog, envText } from "./ChangeDialogs";
import ChangeFormModal from "./ChangeFormModal";
import {
  DATE_PRESETS,
  DEFAULT_FILTERS,
  EMPTY_FORM,
  FILTER_NAMES,
  PROGRESS_OPTIONS,
  QUICK_VIEWS,
  RISK_LABELS,
  SORTS,
  canCreateChange,
  canEditChange,
  confirmVersion,
  datePresetRange,
  displayTime,
  fetchChange,
  fetchSchedule,
  listChanges,
  quickFilters,
  readSavedFilters,
  restoreDraft,
  saveChange,
  saveProgress,
  toChangeForm,
  type Change,
  type ChangeFilters,
  type ChangeForm,
  type DatePreset,
} from "./api";

const COLUMNS = [
  ["script_upgrade", "脚本升级"],
  ["versions", "版本"],
  ["window", "计划窗口"],
  ["environment", "环境"],
  ["risk_level", "风险"],
  ["background", "变更背景"],
  ["remark", "备注"],
  ["created_at", "创建时间"],
  ["updated_at", "更新时间"],
] as const;
const ALL_COLUMNS: string[] = COLUMNS.map(([k]) => k);

function readJSON<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "null");
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
function writeJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function cell(row: Change, key: string) {
  switch (key) {
    case "script_upgrade":
      return row.script_upgrade || "-";
    case "versions":
      return `${row.current_version || "-"} → ${row.target_version || "-"}`;
    case "window":
      return (
        <span title={`${displayTime(row.plan_start_time)} 至 ${displayTime(row.plan_end_time)}`}>
          {displayTime(row.plan_start_time)}
          <small className="bc-sub-line">至 {displayTime(row.plan_end_time)}</small>
        </span>
      );
    case "environment":
      return (
        <div>
          {row.environment || "未标注"}
          {row.business_line && <small className="bc-sub-line">{row.business_line}</small>}
          {row.environment_name && row.environment_name !== row.environment && <small className="bc-sub-line">{row.environment_name}</small>}
        </div>
      );
    case "risk_level":
      return RISK_LABELS[row.risk_level] || row.risk_level || "-";
    case "background":
      return row.change_background || row.issue || "-";
    case "remark":
      return row.remark || row.background || "-";
    case "created_at":
    case "updated_at":
      return displayTime(row[key]);
    default:
      return "-";
  }
}

export default function RecordsView({ me, notify, jump }: { me: PortalUser; notify: (t: string) => void; jump: { record: Change; key: number } | null }) {
  const canCreate = canCreateChange(me);
  const canEdit = canEditChange(me);
  const viewKey = `bi-change-view:${me.id}`,
    columnsKey = `bi-change-columns:${me.id}`,
    draftKey = `bi-change-draft:${me.id}`,
    recentKey = `bi-change-recent:${me.id}`;

  /* ---------- 列表 ---------- */
  const [saved] = useState(() => readSavedFilters(viewKey));
  const [filters, setFilters] = useState<ChangeFilters>(saved.filters);
  const [pageSize, setPageSize] = useState(saved.pageSize);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Change[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const seq = useRef(0);
  const [advanced, setAdvanced] = useState(false);
  const [visible, setVisible] = useState<string[]>(() => {
    const v = readJSON<unknown>(columnsKey, null);
    return Array.isArray(v) ? ALL_COLUMNS.filter((c) => v.includes(c)) : ALL_COLUMNS;
  });
  const setColumns = (next: string[]) => {
    setVisible(next);
    writeJSON(columnsKey, next);
  };

  useEffect(() => {
    writeJSON(viewKey, { filters, pageSize });
  }, [viewKey, filters, pageSize]);

  const load = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    setError("");
    try {
      const d = await listChanges(filters, page, pageSize);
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
    const t = setTimeout(() => void load(), 300);
    return () => {
      clearTimeout(t);
      seq.current++;
    };
  }, [load]);
  const applyFilter = (patch: Partial<ChangeFilters>) => {
    setFilters((p) => ({ ...p, ...patch }));
    setPage(1);
  };
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  /* ---------- 新建时的客户选项 ---------- */
  const [customers, setCustomers] = useState<{ id: number; name: string }[]>([]);
  const [lookupError, setLookupError] = useState("");
  useEffect(() => {
    fetchCustomerTags()
      .then((list) => setCustomers((list ?? []).map((c) => ({ id: c.id, name: c.name }))))
      .catch(() => setLookupError("客户或人员选项暂时无法读取，仍可手动填写。"));
  }, []);

  /* ---------- 详情和各个弹窗 ---------- */
  const [detail, setDetail] = useState<Change | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const detailSeq = useRef(0);
  const [formOpen, setFormOpen] = useState(false);
  const [editingID, setEditingID] = useState<number | null>(null);
  const [initial, setInitial] = useState<ChangeForm>(EMPTY_FORM);
  const [progressTarget, setProgressTarget] = useState<Change | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<Change | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [actionError, setActionError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [scheduleRecords, setScheduleRecords] = useState<Change[]>([]);
  const [scheduleError, setScheduleError] = useState("");
  const scheduleSeq = useRef(0);

  const openDetail = useCallback(async (row: Change) => {
    const id = ++detailSeq.current;
    setDetail(row);
    setDetailLoading(true);
    setDetailError("");
    try {
      const fresh = await fetchChange(row.id);
      if (id === detailSeq.current) setDetail(fresh);
    } catch (e) {
      if (id === detailSeq.current) setDetailError(e instanceof Error ? e.message : "读取失败");
    } finally {
      if (id === detailSeq.current) setDetailLoading(false);
    }
  }, []);
  const opened = useRef(0);
  useEffect(() => {
    if (jump && opened.current !== jump.key) {
      opened.current = jump.key;
      void openDetail(jump.record);
    }
  }, [jump, openDetail]);

  const loadSchedule = async () => {
    const id = ++scheduleSeq.current;
    setScheduleError("正在读取最新排期，冲突检查尚未完成。");
    try {
      const d = await fetchSchedule();
      if (id !== scheduleSeq.current) return;
      setScheduleRecords(d.records);
      setScheduleError("");
    } catch {
      if (id === scheduleSeq.current) {
        setScheduleRecords([]);
        setScheduleError("排期数据读取失败，本次无法检查冲突或推荐历史版本。可稍后重试。");
      }
    }
  };
  const resetAction = () => {
    setActionError("");
    setConflict(false);
  };
  const openCreate = () => {
    if (!canCreate) return;
    resetAction();
    setEditingID(null);
    const draft = restoreDraft(localStorage.getItem(draftKey));
    const recent = readJSON<Partial<ChangeForm>>(recentKey, {});
    setInitial(
      draft || {
        ...EMPTY_FORM,
        customer_name: recent.customer_name || "",
        environment: recent.environment || "",
        executors: recent.executors || me.name || "",
        system_name: recent.system_name || "有数BI",
      },
    );
    setFormOpen(true);
    void loadSchedule();
  };
  const openEdit = async (row: Pick<Change, "id">) => {
    resetAction();
    try {
      const fresh = await fetchChange(row.id);
      setEditingID(row.id);
      setInitial(toChangeForm(fresh));
      setFormOpen(true);
      void loadSchedule();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "读取失败");
    }
  };
  const openCopy = (row: Change) => {
    if (!canCreate) return;
    resetAction();
    setEditingID(null);
    setInitial(toChangeForm(row, true));
    setFormOpen(true);
    void loadSchedule();
  };
  const openProgress = async (row: Change) => {
    resetAction();
    try {
      setProgressTarget(await fetchChange(row.id));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "读取失败");
    }
  };
  const openConfirm = async (row: Change) => {
    resetAction();
    try {
      setConfirmTarget(await fetchChange(row.id));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "读取失败");
    }
  };
  const mutate = async (run: () => Promise<unknown>) => {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    resetAction();
    try {
      await run();
      await load();
      return true;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "操作失败");
      if (e instanceof PortalError && e.status === 409) {
        setConflict(true);
        await load();
      }
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const submitForm = async (body: ReturnType<typeof import("./api").buildChangeBody>) => {
    if (!(await mutate(() => saveChange(editingID, body)))) return;
    if (!editingID) localStorage.removeItem(draftKey);
    writeJSON(recentKey, { customer_name: body.customer_name, environment: body.environment, executors: body.executors.join("、"), system_name: body.system_name });
    setFormOpen(false);
    setDetail(null);
    detailSeq.current++;
    notify("运维任务已保存");
  };
  const submitProgress = async (body: Record<string, unknown>) => {
    if (!progressTarget || !(await mutate(() => saveProgress(progressTarget.id, body)))) return;
    const id = progressTarget.id;
    setProgressTarget(null);
    notify("进度已更新");
    if (detail?.id === id) void openDetail(detail);
  };
  const submitConfirm = async (body: Record<string, unknown>) => {
    if (!confirmTarget || !(await mutate(() => confirmVersion(confirmTarget.id, body)))) return;
    const id = confirmTarget.id;
    setConfirmTarget(null);
    notify("环境版本已核实");
    if (detail?.id === id) void openDetail(detail);
  };

  /* ---------- 画面 ---------- */
  const chips = (Object.entries(filters) as [keyof ChangeFilters, string | boolean][]).filter(
    ([k, v]) => FILTER_NAMES[k] && v !== "" && v !== false && !(k === "scope" && v === "all"),
  );
  const refreshing = loading && items.length > 0;
  const actions = (row: Change) => (
    <div className="bc-actions">
      <button
        type="button"
        className="bc-act-main"
        disabled={!row.can_update}
        title={row.can_update ? undefined : "仅创建人、执行人或运维管理员可更新"}
        onClick={() => void openProgress(row)}
      >
        更新进度
      </button>
      <button type="button" className="dt-link quiet" disabled={!canCreate} onClick={() => openCopy(row)}>
        复制
      </button>
      {canEdit && (
        <button type="button" className="dt-link" onClick={() => void openEdit(row)}>
          编辑
        </button>
      )}
    </div>
  );

  return (
    <div className="dt-view bc-view">
      <div className="bc-head">
        <div>
          <h2 className="bc-h2">任务记录</h2>
          <p className="dt-sub">记录变更窗口、执行方案、进度和环境版本依据。</p>
        </div>
        <div className="bc-head-btns">
          <button type="button" className="tk-btn primary dt-tall" disabled={!canCreate} onClick={openCreate}>
            新建记录
          </button>
          <button type="button" className="tk-btn dt-tall" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} className={loading ? "dt-spin" : ""} aria-hidden="true" />
            {loading ? "加载中…" : "刷新"}
          </button>
        </div>
      </div>
      {lookupError && <p className="dt-amber dt-small">{lookupError}</p>}
      {(error || (!formOpen && !progressTarget && !confirmTarget && actionError)) && (
        <p role="alert" className="dt-err">
          {error || actionError}
        </p>
      )}

      <section className="dt-card dt-pad bc-filters">
        <div className="bc-quick" aria-label="快捷变更视图">
          {QUICK_VIEWS.map(([k, label]) => (
            <button key={k} type="button" onClick={() => applyFilter(quickFilters(k))}>
              {label}
            </button>
          ))}
        </div>
        <div className="bc-filter-row">
          <input
            type="text"
            className="bc-input bc-search"
            aria-label="搜索运维任务"
            value={filters.keyword}
            onChange={(e) => applyFilter({ keyword: e.target.value })}
            placeholder="搜索客户、单号、版本、标题或备注"
          />
          <select className="bc-input" aria-label="进度筛选" value={filters.progress} onChange={(e) => applyFilter({ progress: e.target.value })}>
            <option value="">全部进度</option>
            {PROGRESS_OPTIONS.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <select className="bc-input" aria-label="范围" value={filters.scope} onChange={(e) => applyFilter({ scope: e.target.value })}>
            <option value="all">全部执行人</option>
            <option value="mine">我的记录</option>
          </select>
          <select
            className="bc-input"
            aria-label="排序"
            value={`${filters.sort_by}:${filters.sort_order}`}
            onChange={(e) => {
              const [sort_by, sort_order] = e.target.value.split(":");
              applyFilter({ sort_by, sort_order });
            }}
          >
            {SORTS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          <button type="button" className="tk-btn dt-tall" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            {advanced ? "收起筛选" : "更多筛选"}
          </button>
        </div>
        {advanced && (
          <div className="bc-advanced">
            <div className="bc-filter-row">
              <PeopleInput
                className="bc-people"
                ariaLabel="执行人筛选"
                value={filters.executor}
                disabled={filters.scope === "mine"}
                onChange={(v) => applyFilter({ executor: v })}
                placeholder="执行人，支持模糊搜索"
              />
              <input
                type="text"
                className="bc-input"
                aria-label="环境筛选"
                value={filters.environment}
                onChange={(e) => applyFilter({ environment: e.target.value })}
                placeholder="环境名称或地址（精确匹配）"
              />
              <select className="bc-input" aria-label="风险筛选" value={filters.risk_level} onChange={(e) => applyFilter({ risk_level: e.target.value })}>
                <option value="">全部风险</option>
                {Object.entries(RISK_LABELS).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
              <select className="bc-input" aria-label="脚本升级筛选" value={filters.script_upgrade} onChange={(e) => applyFilter({ script_upgrade: e.target.value })}>
                <option value="">脚本升级不限</option>
                <option>是</option>
                <option>否</option>
              </select>
              {(
                [
                  ["active_only", "只看未结束"],
                  ["needs_review", "只看待核实"],
                  ["issue_only", "只看有背景"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="dt-check">
                  <input type="checkbox" checked={filters[k]} onChange={(e) => applyFilter({ [k]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </div>
            {(
              [
                ["created", "创建时间"],
                ["plan", "计划窗口"],
                ["actual", "实际完成时间"],
              ] as const
            ).map(([prefix, label]) => {
              const s = `${prefix}_start` as const,
                e = `${prefix}_end` as const;
              return (
                <div key={prefix} className="bc-date-row">
                  <span className="bc-date-label">{label}</span>
                  <input
                    type="date"
                    aria-label={label + "开始日期"}
                    value={filters[s]}
                    onChange={(ev) => applyFilter({ [s]: ev.target.value, [e]: filters[e] && ev.target.value > filters[e] ? "" : filters[e] })}
                  />
                  <span className="dt-small">至</span>
                  <input
                    type="date"
                    aria-label={label + "结束日期"}
                    value={filters[e]}
                    onChange={(ev) => applyFilter({ [e]: ev.target.value, [s]: ev.target.value && filters[s] > ev.target.value ? "" : filters[s] })}
                  />
                  {DATE_PRESETS.map(([preset, name]) => (
                    <button
                      key={preset}
                      type="button"
                      className="bc-preset"
                      aria-label={label + name}
                      onClick={() => {
                        const [a, b] = datePresetRange(preset as DatePreset);
                        applyFilter({ [s]: a, [e]: b });
                      }}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        )}
        {chips.length > 0 && (
          <div className="bc-chips" aria-label="已选筛选条件">
            {chips.map(([k, v]) => (
              <button key={k} type="button" aria-label={`清除${FILTER_NAMES[k]}`} onClick={() => applyFilter({ [k]: DEFAULT_FILTERS[k] })}>
                {FILTER_NAMES[k]}：{v === true ? "是" : k === "scope" ? "我的" : k === "risk_level" ? RISK_LABELS[String(v)] : String(v)} ×
              </button>
            ))}
            <button type="button" className="bc-clear" onClick={() => applyFilter(DEFAULT_FILTERS)}>
              清除全部
            </button>
          </div>
        )}
      </section>

      <section className="dt-card bc-table-card">
        <div className="bc-table-top">
          <span className="dt-small dt-muted">
            点击客户查看任务详情
            {refreshing && (
              <span role="status" className="bc-loading-mark">
                加载中…
              </span>
            )}
          </span>
          <details className="bc-columns">
            <summary>显示列</summary>
            <div className="bc-columns-pop">
              {COLUMNS.map(([k, label]) => (
                <label key={k} className="dt-check">
                  <input type="checkbox" checked={visible.includes(k)} onChange={(e) => setColumns(e.target.checked ? [...visible, k] : visible.filter((v) => v !== k))} />
                  {label}
                </label>
              ))}
              <button type="button" className="dt-link" onClick={() => setColumns(ALL_COLUMNS)}>
                恢复默认列
              </button>
            </div>
          </details>
        </div>
        {items.length > 0 && (
          <>
            <div className={`bc-table-wrap ${refreshing ? "dim" : ""}`}>
              <table className="bc-table">
                <thead>
                  <tr>
                    <th className="bc-sticky-l">客户 / 任务</th>
                    <th>进度</th>
                    <th>执行人</th>
                    {COLUMNS.filter(([k]) => visible.includes(k)).map(([k, label]) => (
                      <th key={k}>{label}</th>
                    ))}
                    <th className="bc-sticky-r">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => (
                    <tr key={row.id}>
                      <td className="bc-sticky-l bc-name-cell">
                        <button type="button" className="bc-name" onClick={() => void openDetail(row)}>
                          {row.customer_name || row.title}
                        </button>
                        <small className="bc-sub-line">{row.title}</small>
                        <small className="bc-sub-line faint">{row.change_id}</small>
                      </td>
                      <td>
                        <ProgressTag progress={row.progress} />
                      </td>
                      <td className="bc-people-cell">{(row.executors || []).join("、") || "未指定"}</td>
                      {COLUMNS.filter(([k]) => visible.includes(k)).map(([k]) => (
                        <td key={k} className={k === "background" || k === "remark" ? "bc-long" : "bc-nowrap"}>
                          <div className="bc-clamp">{cell(row, k)}</div>
                        </td>
                      ))}
                      <td className="bc-sticky-r">{actions(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className={`bc-cards ${refreshing ? "dim" : ""}`}>
              {items.map((row) => (
                <article key={row.id} className="bc-card">
                  <div className="bc-card-top">
                    <button type="button" className="bc-name" onClick={() => void openDetail(row)}>
                      {row.customer_name || row.title}
                    </button>
                    <ProgressTag progress={row.progress} />
                  </div>
                  <p className="dt-small dt-muted">
                    {row.current_version || "-"} → {row.target_version || "-"} · {envText(row)}
                  </p>
                  <p className="dt-small dt-muted">
                    {displayTime(row.plan_start_time)} · {(row.executors || []).join("、") || "未指定执行人"}
                  </p>
                  {actions(row)}
                </article>
              ))}
            </div>
          </>
        )}
        {loading && !items.length && (
          <div className="tk-loading bc-table-loading">
            <span className="spinner" />
            正在读取运维任务…
          </div>
        )}
        {!loading && !items.length && !error && (
          <div className="dt-empty">
            <strong className="bc-empty-title">没有符合条件的运维任务</strong>
            <p className="dt-small">可调整筛选条件，或新建一条运维任务。</p>
          </div>
        )}
      </section>

      <div className="bc-pager">
        <span>
          共 {total} 条 · 第 {page}/{lastPage} 页
        </span>
        <div className="bc-pager-btns">
          <select
            className="bc-input"
            aria-label="每页条数"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
          >
            {[20, 50, 100].map((v) => (
              <option key={v} value={v}>
                每页 {v} 条
              </option>
            ))}
          </select>
          <button type="button" className="tk-btn dt-tall" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
            上一页
          </button>
          <button type="button" className="tk-btn dt-tall" disabled={page >= lastPage || loading} onClick={() => setPage(page + 1)}>
            下一页
          </button>
        </div>
      </div>

      {detail && (
        <ChangeDetail
          record={detail}
          loading={detailLoading}
          error={detailError || actionError}
          canEdit={canEdit}
          canCreate={canCreate}
          onClose={() => {
            detailSeq.current++;
            setDetail(null);
          }}
          onProgress={(r) => void openProgress(r)}
          onEdit={(r) => void openEdit(r)}
          onCopy={openCopy}
          onConfirm={(r) => void openConfirm(r)}
        />
      )}
      {formOpen && (
        <ChangeFormModal
          initial={initial}
          editingID={editingID}
          draftKey={draftKey}
          customers={customers}
          records={scheduleRecords}
          scheduleError={scheduleError}
          submitting={saving}
          error={actionError}
          onReload={conflict && editingID ? () => void openEdit({ id: editingID }) : undefined}
          onClose={() => setFormOpen(false)}
          onSubmit={(body) => void submitForm(body)}
        />
      )}
      {progressTarget && (
        <ProgressDialog
          key={`${progressTarget.id}:${progressTarget.revision}`}
          record={progressTarget}
          busy={saving}
          error={actionError}
          onReload={conflict ? () => void openProgress(progressTarget) : undefined}
          onClose={() => setProgressTarget(null)}
          onSubmit={(body) => void submitProgress(body)}
        />
      )}
      {confirmTarget && (
        <VersionDialog
          key={`${confirmTarget.id}:${confirmTarget.revision}`}
          record={confirmTarget}
          busy={saving}
          error={actionError}
          onReload={conflict ? () => void openConfirm(confirmTarget) : undefined}
          onClose={() => setConfirmTarget(null)}
          onSubmit={(body) => void submitConfirm(body)}
        />
      )}
    </div>
  );
}

