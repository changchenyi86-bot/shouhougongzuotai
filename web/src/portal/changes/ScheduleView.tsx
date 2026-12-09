// 排期与版本看板页签：筛选、四个统计、升级排期日历、客户环境版本台账、详情，照旧系统
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowRight,
  CalendarDays,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ExternalLink,
  Filter,
  Info,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
} from "lucide-react";
import Modal from "../duty/Modal";
import {
  EMPTY_SCHEDULE_FILTERS,
  FIELD_LABELS,
  NEEDS_REVIEW,
  RISK_LABELS,
  displayTime,
  fetchSchedule,
  filterCalendar,
  filterInventory,
  flowText,
  identity,
  monthDays,
  monthRows,
  progressOf,
  recordsOnDay,
  scheduleTime,
  toneOf,
  uniqueSorted,
  versionText,
  type Change,
  type Inventory,
  type Schedule,
  type ScheduleFilters,
} from "./api";

const PAGE_SIZE = 10;
const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const todayBJ = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());

export function ScheduleTag({ row }: { row: Change }) {
  return <span className={`bc-tag ${toneOf(row)}`}>{progressOf(row)}</span>;
}
function VersionChip({ value }: { value: string }) {
  return <span className={`bc-ver ${value === "待核实" ? "pending" : ""}`}>{value}</span>;
}

type Detail = { kind: "record"; record: Change } | { kind: "inventory"; inventory: Inventory } | { kind: "recordFromInventory"; record: Change; inventory: Inventory } | null;

export default function ScheduleView({ uid, onGoRecord }: { uid: number; onGoRecord: (r: Change) => void }) {
  const key = `bi-change-schedule:${uid}`;
  const today = todayBJ();
  const [snapshot, setSnapshot] = useState<Schedule | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [state, setState] = useState(() => {
    let saved: { filters?: Partial<ScheduleFilters>; month?: string; day?: string; page?: number } = {};
    try {
      saved = JSON.parse(localStorage.getItem(key) || "{}") || {};
    } catch {
      /* 坏了就用默认 */
    }
    const filters = { ...EMPTY_SCHEDULE_FILTERS };
    for (const k of Object.keys(filters) as (keyof ScheduleFilters)[]) if (typeof saved.filters?.[k] === "string") filters[k] = saved.filters[k] as string;
    const month = typeof saved.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(saved.month) ? saved.month : today.slice(0, 7);
    const day = typeof saved.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(saved.day) ? saved.day : month === today.slice(0, 7) ? today : `${month}-01`;
    const page = Number.isSafeInteger(saved.page) && (saved.page as number) > 0 ? (saved.page as number) : 1;
    return { filters, month, day, page };
  });
  const { filters, month, day, page } = state;
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      /* 存不下就算了 */
    }
  }, [key, state]);
  const [detail, setDetail] = useState<Detail>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSnapshot(await fetchSchedule());
      setError("");
    } catch {
      setError(snapshot ? "暂时无法读取刷新后的排期数据，请重试。已有数据仍保留在页面中。" : "暂时无法读取排期数据，请重新读取。");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => void load(), [load]);

  const records = useMemo(() => snapshot?.records ?? [], [snapshot]);
  const inventory = useMemo(() => snapshot?.inventory ?? [], [snapshot]);
  const applyFilter = (patch: Partial<ScheduleFilters>) => setState((s) => ({ ...s, filters: { ...s.filters, ...patch }, page: 1 }));
  const calendarRows = useMemo(() => filterCalendar(filters, records), [filters, records]);
  const shown = useMemo(() => filterInventory(filters, inventory), [filters, inventory]);
  const inMonth = useMemo(() => monthRows(calendarRows, month), [calendarRows, month]);
  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const curPage = Math.min(page, pageCount);
  const pageItems = shown.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE);
  const hasFilters = Object.values(filters).some(Boolean);

  const select = (label: string, k: keyof ScheduleFilters, all: string, options: string[]) => (
    <label className="bc-sel">
      <span>{label}</span>
      <select aria-label={label} value={filters[k]} onChange={(e) => applyFilter({ [k]: e.target.value })}>
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="dt-view bc-view">
      <div className="bc-source">
        <span className="dt-small dt-muted">
          {snapshot ? `数据来源：${snapshot.metadata.source} · 更新于 ${scheduleTime(snapshot.metadata.syncedAt)} · 北京时间` : "正在读取排期数据"}
        </span>
        <button type="button" className="tk-btn dt-tall" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={14} className={loading ? "dt-spin" : ""} aria-hidden="true" />
          刷新数据
        </button>
      </div>
      {error && (
        <p role="alert" className="dt-err">
          {error}
        </p>
      )}
      {!snapshot ? (
        <div className="dt-card dt-empty">{loading ? "正在读取排期与版本记录…" : "数据未加载，请点击「刷新数据」。"}</div>
      ) : (
        <>
          <section className="dt-card dt-pad bc-sfilters">
            <Filter size={16} className="bc-filter-ic" aria-hidden="true" />
            <label className="bc-sel bc-grow">
              <span>客户 / 项目</span>
              <span className="bc-search-box">
                <Search size={15} aria-hidden="true" />
                <input type="text" aria-label="搜索客户或项目" placeholder="搜索客户、项目或变更编号" value={filters.search} onChange={(e) => applyFilter({ search: e.target.value })} />
              </span>
            </label>
            {select("产品", "product", "全部产品", uniqueSorted(records.map((r) => r.product_type || "未填写")))}
            {select("环境", "environment", "全部环境", uniqueSorted(inventory.map((i) => i.environment)))}
            {select("执行人", "executor", "全部执行人", uniqueSorted(records.flatMap((r) => r.executors || [])))}
            <button type="button" className="tk-btn dt-tall" disabled={!hasFilters} onClick={() => setState((s) => ({ ...s, filters: EMPTY_SCHEDULE_FILTERS, page: 1 }))}>
              <RotateCcw size={14} aria-hidden="true" />
              重置筛选
            </button>
          </section>

          <div className="bc-stats">
            <Stat icon={<CalendarDays size={20} />} label="本月排期" value={inMonth.length} unit="项" desc={`${month.replace("-", " 年 ")} 月 · 按计划窗口`} tone="blue" />
            <Stat icon={<CheckCheck size={20} />} label="本月登记完成" value={inMonth.filter((r) => progressOf(r) === "已完成").length} unit="项" desc="按业务进度统计" tone="green" />
            <Stat icon={<Server size={20} />} label="客户环境记录" value={shown.length} unit="组" desc="客户 × 环境 × 产品 / 系统" tone="gray" />
            <Stat icon={<Info size={20} />} label="版本或环境待核实" value={shown.filter((i) => i.needsReview).length} unit="组" desc="含环境未标注、流程待完成" tone="amber" />
          </div>

          <section className="dt-card dt-pad bc-sfilters">
            {select("排期进度（仅作用于日历）", "progress", "全部进度", uniqueSorted(records.map(progressOf)))}
            {select("当前版本（仅作用于台账）", "version", "全部版本", uniqueSorted(inventory.map((i) => i.version)))}
            {select("核实状态（仅作用于台账）", "basis", "全部状态", [NEEDS_REVIEW, ...uniqueSorted(inventory.map((i) => i.basis))])}
          </section>

          <Calendar
            month={month}
            day={day}
            rows={calendarRows}
            today={today}
            onMonth={(m, d) => setState((s) => ({ ...s, month: m, day: d }))}
            onDay={(d) => setState((s) => ({ ...s, day: d }))}
            onOpen={(r) => setDetail({ kind: "record", record: r })}
          />

          <InventoryTable items={pageItems} total={shown.length} page={curPage} pageCount={pageCount} onPage={(p) => setState((s) => ({ ...s, page: p }))} onOpen={(i) => setDetail({ kind: "inventory", inventory: i })} />
        </>
      )}

      {detail && (
        <Modal
          title={detail.kind === "inventory" ? "客户环境 · 版本追溯" : "升级排期详情"}
          size="3xl"
          onClose={() => setDetail(null)}
          footer={
            <>
              {detail.kind === "recordFromInventory" && (
                <button type="button" className="tk-btn" onClick={() => setDetail({ kind: "inventory", inventory: detail.inventory })}>
                  返回版本追溯
                </button>
              )}
              <button
                type="button"
                className="tk-btn primary"
                onClick={() => {
                  const r = detail.kind === "inventory" ? detail.inventory.evidence : detail.record;
                  setDetail(null);
                  onGoRecord(r);
                }}
              >
                前往记录处理 / 核实版本
              </button>
            </>
          }
        >
          {detail.kind === "inventory" ? (
            <InventoryDetail item={detail.inventory} onSelect={(r) => setDetail({ kind: "recordFromInventory", record: r, inventory: detail.inventory })} />
          ) : (
            <RecordDetail row={detail.record} />
          )}
        </Modal>
      )}
    </div>
  );
}

function Stat({ icon, label, value, unit, desc, tone }: { icon: ReactNode; label: string; value: number; unit: string; desc: string; tone: string }) {
  return (
    <div className="dt-card bc-stat">
      <span className={`bc-stat-ic ${tone}`}>{icon}</span>
      <div>
        <div className="dt-small dt-muted">{label}</div>
        <div className="bc-stat-num">
          {value}
          <small>{unit}</small>
        </div>
        <p className="bc-stat-desc">{desc}</p>
      </div>
    </div>
  );
}

function Calendar({
  month,
  day,
  rows,
  today,
  onMonth,
  onDay,
  onOpen,
}: {
  month: string;
  day: string;
  rows: Change[];
  today: string;
  onMonth: (month: string, day: string) => void;
  onDay: (day: string) => void;
  onOpen: (r: Change) => void;
}) {
  const days = monthDays(month);
  const dayRows = recordsOnDay(rows, day);
  const inMonth = monthRows(rows, month);
  const shift = (delta: number) => {
    const [y, m] = month.split("-").map(Number);
    const next = new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
    onMonth(next, `${next}-01`);
  };
  return (
    <section className="dt-card bc-section" aria-labelledby="bc-schedule-title">
      <div className="bc-section-head">
        <div>
          <div className="bc-eyebrow">SCHEDULE</div>
          <h3 id="bc-schedule-title">升级排期日历</h3>
          <p className="dt-sub">项目、目标版本与执行进度，按天查看。</p>
        </div>
        <div className="bc-month">
          <button type="button" className="bc-icon-btn" aria-label="上个月" onClick={() => shift(-1)}>
            <ChevronLeft size={16} />
          </button>
          <input
            type="month"
            aria-label="排期月份"
            value={month}
            onChange={(e) => /^\d{4}-\d{2}$/.test(e.target.value) && onMonth(e.target.value, `${e.target.value}-01`)}
          />
          <button type="button" className="bc-icon-btn" aria-label="下个月" onClick={() => shift(1)}>
            <ChevronRight size={16} />
          </button>
          <button type="button" className="tk-btn" onClick={() => onMonth(today.slice(0, 7), today)}>
            今天
          </button>
        </div>
      </div>
      <div className="bc-cal-body">
        <div className="bc-cal-main">
          <div className="bc-legend">
            {(
              [
                ["done", "已完成"],
                ["planned", "准备 / 未开始"],
                ["paused", "暂停"],
                ["danger", "回滚 / 有问题"],
              ] as const
            ).map(([tone, label]) => (
              <span key={tone}>
                <i className={`bc-dot ${tone}`} />
                {label}
              </span>
            ))}
          </div>
          <div className="bc-cal-scroll">
            <div className="bc-cal">
              {WEEKDAYS.map((w) => (
                <div key={w} className="bc-cal-wd">
                  {w}
                </div>
              ))}
              {days.map((date) => {
                const events = recordsOnDay(rows, date);
                const cls = ["bc-cal-day", !date.startsWith(month) && "outside", day === date && "selected"].filter(Boolean).join(" ");
                return (
                  <div key={date} className={cls}>
                    <button type="button" className="bc-cal-num" aria-label={`${date}，${events.length}项排期`} aria-pressed={day === date} onClick={() => onDay(date)}>
                      <span className={date === today ? "today" : ""}>{Number(date.slice(-2))}</span>
                      {date === today && <small className="bc-today">今天</small>}
                      {events.length > 0 && <b>{events.length} 项</b>}
                    </button>
                    <div className="bc-cal-events">
                      {events.slice(0, 2).map((r) => (
                        <button
                          key={r.change_id}
                          type="button"
                          className={`bc-ev ${toneOf(r)}`}
                          aria-label={`${date} ${identity(r).rawName} 升级至 ${versionText(r.target_version)} ${progressOf(r)}`}
                          onClick={() => {
                            onDay(date);
                            onOpen(r);
                          }}
                        >
                          <strong>{identity(r).rawName}</strong> → {versionText(r.target_version)} <small>{progressOf(r)}</small>
                        </button>
                      ))}
                      {events.length > 2 && (
                        <button type="button" className="dt-link bc-more" onClick={() => onDay(date)}>
                          查看全部 {events.length} 项
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          {inMonth.length === 0 && <p className="dt-foot-hint bc-gap-top">本月没有符合筛选条件的排期，可切换月份或重置筛选。</p>}
        </div>
        <section className="bc-day" aria-label="所选日期排期">
          <div className="bc-day-head">
            <span className="dt-small dt-muted">当日安排</span>
            <h4>
              {Number(day.slice(5, 7))} 月 {Number(day.slice(8))} 日<small>{dayRows.length} 项</small>
            </h4>
          </div>
          <div className="bc-day-list">
            {dayRows.length === 0 ? (
              <div className="bc-day-empty">
                <CalendarDays size={24} aria-hidden="true" />
                <strong>当天暂无排期</strong>
                <p>
                  选择日历中有记录的日期
                  <br />
                  查看项目和升级版本。
                </p>
              </div>
            ) : (
              dayRows.map((r) => (
                <button key={r.change_id} type="button" className="bc-day-item" onClick={() => onOpen(r)}>
                  <div className="bc-day-row">
                    <span className="bc-num">{scheduleTime(r.plan_start_time).slice(0, 10) === day ? scheduleTime(r.plan_start_time).slice(11, 16) : "跨日安排"}</span>
                    <ScheduleTag row={r} />
                  </div>
                  <h5>{identity(r).rawName}</h5>
                  <p className="bc-ellipsis">
                    {r.product_type || "产品未填写"} · {identity(r).environment}
                  </p>
                  <div className="bc-day-ver">
                    <span>{versionText(r.current_version)}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                    <strong>{versionText(r.target_version)}</strong>
                  </div>
                  <footer>
                    <span className="bc-ellipsis">{(r.executors || []).join("、") || "执行人未填写"}</span>
                    <span className="bc-day-go">
                      查看详情 <ChevronRight size={12} />
                    </span>
                  </footer>
                </button>
              ))
            )}
          </div>
          <div className="bc-day-note">
            <Clock3 size={14} aria-hidden="true" />
            计划时间不代表实际执行时间。
          </div>
        </section>
      </div>
    </section>
  );
}

function InventoryTable({
  items,
  total,
  page,
  pageCount,
  onPage,
  onOpen,
}: {
  items: Inventory[];
  total: number;
  page: number;
  pageCount: number;
  onPage: (p: number) => void;
  onOpen: (i: Inventory) => void;
}) {
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, total);
  return (
    <section className="dt-card bc-section" aria-labelledby="bc-versions-title">
      <div className="bc-section-head">
        <div>
          <div className="bc-eyebrow">VERSION INVENTORY</div>
          <h3 id="bc-versions-title">客户环境版本</h3>
          <p className="dt-sub">基于全部历史记录推定；不随日历月份或排期进度筛选回溯。</p>
        </div>
        <span className="bc-count">{total} 组记录</span>
      </div>
      <p className="bc-info-line">
        <Info size={15} aria-hidden="true" />
        当前版本为记录推定，非环境实时探测。未明确标注的环境独立保留。
      </p>
      <div className="bc-table-wrap">
        <table className="bc-table bc-inv">
          <thead>
            <tr>
              <th>客户 / 项目</th>
              <th>环境</th>
              <th>产品 / 系统</th>
              <th>当前版本</th>
              <th>版本依据</th>
              <th>依据时间</th>
              <th>后续排期</th>
              <th>追溯</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => {
              const next = i.upcoming[i.upcoming.length - 1];
              return (
                <tr key={i.key}>
                  <td>
                    <strong className="bc-strong">{i.customer}</strong>
                    <small className="bc-sub-line faint">{i.rawName !== i.customer ? i.rawName : "原始客户名称"}</small>
                  </td>
                  <td>
                    <span className={`bc-env-chip ${i.environment === "未标注" ? "none" : ""}`}>
                      {[i.evidence.business_line, i.environment, i.evidence.environment_name].filter((v, n, a) => v && a.indexOf(v) === n).join(" · ")}
                    </span>
                  </td>
                  <td>
                    {i.product}
                    {i.system !== i.product && <small className="bc-sub-line faint">{i.system}</small>}
                  </td>
                  <td>
                    <VersionChip value={i.version} />
                  </td>
                  <td>
                    <span className={`bc-basis ${i.basis === "已完成记录" ? "ok" : ""}`}>
                      {i.basis === "已完成记录" ? <CheckCheck size={14} /> : <Info size={14} />}
                      {i.basis}
                    </span>
                  </td>
                  <td className="dt-small dt-muted">
                    <span className="bc-num">{i.date.slice(0, 10) || "未确认"}</span>
                    <small className="bc-sub-line faint">{(i.evidence.executors || []).join("、") || "执行人未填写"}</small>
                  </td>
                  <td className="dt-small">
                    {next ? (
                      <>
                        <strong className="bc-next">→ {versionText(next.target_version)}</strong>
                        <small className="bc-sub-line faint">
                          {scheduleTime(next.plan_start_time).slice(5, 16)}
                          {i.upcoming.length > 1 ? ` 等 ${i.upcoming.length} 项` : ""}
                        </small>
                      </>
                    ) : (
                      <span className="dt-faint">—</span>
                    )}
                  </td>
                  <td>
                    <button type="button" className="dt-link" onClick={() => onOpen(i)}>
                      记录 <ExternalLink size={12} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {items.length === 0 && <p className="dt-empty">没有符合条件的客户环境。请调整关键词、版本或环境筛选。</p>}
      </div>
      <div className="bc-inv-foot">
        <span>{total ? `第 ${from}–${to} 条，共 ${total} 条` : "共 0 条"}</span>
        <div className="bc-inv-pager">
          <button type="button" className="tk-btn" aria-label="版本清单上一页" disabled={page === 1} onClick={() => onPage(page - 1)}>
            <ChevronLeft size={14} />
            上一页
          </button>
          <span className="bc-num">
            {page} / {pageCount}
          </span>
          <button type="button" className="tk-btn" aria-label="版本清单下一页" disabled={page === pageCount} onClick={() => onPage(page + 1)}>
            下一页
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
      <details className="bc-rules">
        <summary>版本与环境如何识别？</summary>
        <ul>
          <li>仅识别客户名称中明确的环境后缀；未标注环境不默认作为生产环境，也不与已命名环境合并。</li>
          <li>已完成变更采用目标版本；业务进度已完成但流程未完成，标记「完成待核实」。其他记录仅提供变更前登记版本，回滚记录需再次核实。</li>
          <li>
            完成记录优先使用实际结束时间，缺失时取计划开始与申请时间中较晚者；其他记录使用申请时间，按证据时间选取最新记录。未来完成记录不提前生效，同一证据时间存在不同版本则提示冲突。
          </li>
          <li>「当前版本」「默认版本」等占位值显示待核实；版本格式异常保留原值并提示核实。客户、产品、环境筛选同时作用于日历与本表；执行人筛选在本表按最新版本依据记录匹配。</li>
        </ul>
      </details>
    </section>
  );
}

function Notes({ fields }: { fields: [string, string | null | undefined][] }) {
  const filled = fields.filter(([, v]) => v?.trim());
  if (!filled.length) return null;
  return (
    <dl className="bc-notes">
      {filled.map(([label, v]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="dt-pre">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
function VersionChange({ label, before, after }: { label: string; before?: string; after?: string }) {
  if (before === after || (before === undefined && after === undefined)) return null;
  return (
    <div className="bc-vchange">
      <span className="dt-faint">{label}</span>
      <span>{before || "未填写"}</span>
      <ArrowRight size={14} aria-hidden="true" />
      <strong>{after || "未填写"}</strong>
    </div>
  );
}
const secondTime = (v?: string) => (v ? scheduleTime(v) : "更新时间未登记");

function RecordDetail({ row }: { row: Change }) {
  const id = identity(row);
  const logs = (row.progress_logs || []).map((log, index) => ({ log, index })).sort((a, b) => secondTime(b.log.at).localeCompare(secondTime(a.log.at)) || b.index - a.index);
  return (
    <div className="bc-sdetail">
      <div className="bc-detail-tags">
        <ScheduleTag row={row} />
        <span>{flowText(row.status)}</span>
        <span>{row.change_type === "release" ? "版本发布" : "配置变更"}</span>
      </div>
      <div>
        <h4 className="bc-detail-title">{id.rawName}</h4>
        <p className="dt-muted">{row.title}</p>
      </div>
      <div className="bc-ver-pair">
        <VersionChip value={versionText(row.current_version)} />
        <ArrowRight size={16} aria-hidden="true" />
        <VersionChip value={versionText(row.target_version)} />
      </div>
      <dl className="bc-info4">
        <div>
          <dt>产品 / 系统</dt>
          <dd>
            {row.product_type || "未填写"} / {row.system_name || "未填写"}
          </dd>
        </div>
        <div>
          <dt>客户环境</dt>
          <dd>{id.environment}</dd>
        </div>
        <div>
          <dt>计划窗口</dt>
          <dd className="bc-num">
            {displayTime(row.plan_start_time)}
            <br />至 {displayTime(row.plan_end_time)}
          </dd>
        </div>
        <div>
          <dt>执行人</dt>
          <dd>{(row.executors || []).join("、") || "未填写"}</dd>
        </div>
        <div>
          <dt>实际结束</dt>
          <dd className="bc-num">{displayTime(row.actual_end_time)}</dd>
        </div>
        <div>
          <dt>申请人</dt>
          <dd>{row.applicant_name || "未填写"}</dd>
        </div>
        <div>
          <dt>风险等级</dt>
          <dd>{RISK_LABELS[row.risk_level] || row.risk_level}</dd>
        </div>
        <div>
          <dt>记录更新时间</dt>
          <dd className="bc-num">{displayTime(row.updated_at)}</dd>
        </div>
      </dl>
      {row.progress === "已完成" && row.status !== "completed" && <p className="bc-amber-note">业务进度已完成，流程尚未完成，目标版本需核实。</p>}
      <Notes
        fields={[
          ["核实版本", row.confirmed_version],
          ["核实依据", row.version_confirmation_note],
          ["时间说明", row.time_note],
          ["脚本升级", row.script_upgrade],
          ["注意事项", row.attention_items],
          ["变更背景", row.issue || row.background],
          ["背景补充", row.issue && row.background && row.issue !== row.background ? row.background : undefined],
        ]}
      />
      <p className="dt-foot-hint">变更编号：{row.change_id}</p>
      <section className="bc-history" aria-label="进度更新记录">
        <div className="bc-history-head">
          <h4>
            <Clock3 size={15} aria-hidden="true" />
            进度更新记录
          </h4>
          <span className="dt-foot-hint">{logs.length} 条 · 最新在前 · 北京时间</span>
        </div>
        {logs.length === 0 ? (
          <p className="dt-foot-hint bc-history-empty">暂无进度更新记录。</p>
        ) : (
          <ol>
            {logs.map(({ log, index }) => (
              <li key={index}>
                <div className="bc-day-row">
                  <time className="bc-num">{secondTime(log.at)}</time>
                  <strong>{log.operator || "更新人未登记"}</strong>
                </div>
                <div className="bc-vchange big">
                  <span className="dt-muted">{log.from_progress || "未填写"}</span>
                  <ArrowRight size={14} aria-hidden="true" />
                  <strong>{log.to_progress || "未填写"}</strong>
                </div>
                {Object.entries(log.changed_fields || {}).map(([k, c]) => (
                  <p key={k} className="bc-log-field dt-pre">
                    {FIELD_LABELS[k] || k}：{c.before || "空"} → {c.after || "空"}
                  </p>
                ))}
                <VersionChange label="登记版本" before={log.from_current_version} after={log.to_current_version} />
                <VersionChange label="目标版本" before={log.from_target_version} after={log.to_target_version} />
                <Notes
                  fields={[
                    ["时间说明", log.time_note],
                    ["脚本升级", log.script_upgrade],
                    ["注意事项", log.attention_items],
                    ["变更背景", log.issue],
                    ["备注", log.note],
                  ]}
                />
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function InventoryDetail({ item, onSelect }: { item: Inventory; onSelect: (r: Change) => void }) {
  return (
    <div className="bc-sdetail">
      <div>
        <h4 className="bc-detail-title">{item.rawName}</h4>
        <p className="dt-muted">
          {item.product} · {item.environment}
        </p>
      </div>
      <div className="bc-inv-now">
        <span className="dt-faint">当前推定版本</span>
        <VersionChip value={item.version} />
        <span className="bc-basis-plain">
          {item.basis === "已完成记录" ? <CheckCheck size={14} /> : <Info size={14} />}
          {item.basis}
        </span>
      </div>
      <p className="dt-small dt-muted">
        依据时间：<span className="bc-num">{item.date || "未确认"}</span>
        <br />
        依据编号：<span className="bc-num">{item.evidence.change_id}</span>
      </p>
      <div>
        <h4 className="bc-h4">全部运维任务 · {item.history.length} 项</h4>
        <div className="bc-inv-history">
          {item.history.map((r) => (
            <button key={r.change_id} type="button" onClick={() => onSelect(r)}>
              <div className="bc-day-row">
                <strong className="bc-num">{scheduleTime(r.plan_start_time).slice(0, 10)}</strong>
                <ScheduleTag row={r} />
              </div>
              <p className="bc-vchange">
                {versionText(r.current_version)}
                <ArrowRight size={14} aria-hidden="true" />
                {versionText(r.target_version)}
              </p>
              <small className="dt-foot-hint">
                {(r.executors || []).join("、") || "执行人未填写"} · {flowText(r.status)} · {r.change_id}
                {r.change_id === item.evidence.change_id ? " · 当前版本依据" : " · 历史记录"}
              </small>
            </button>
          ))}
        </div>
      </div>
      <p className="bc-basis-plain dt-faint">
        <ExternalLink size={14} aria-hidden="true" />
        版本为记录推定，非环境实时探测。
      </p>
    </div>
  );
}
