// 指标明细：照旧系统的弹窗（上面是统计结果和口径，下面是逐条记录，每页 20 条，底部翻页）
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ClipboardList, RefreshCw } from "lucide-react";
import Modal from "../duty/Modal";
import { envLabel } from "../customers/api";
import { RecordLink, RecordTitle } from "./Records";
import {
  DETAIL_LABELS,
  SOURCE_LABELS,
  fetchDetails,
  metricValue,
  outcomeTone,
  timeLabel,
  type DashboardDetails,
  type DashboardFilter,
  type DashboardMetric,
  type DashboardRecord,
} from "./api";

export default function MetricDetails({ metric, filter, onClose }: { metric: DashboardMetric; filter: DashboardFilter; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<DashboardDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stop = false;
    setLoading(true);
    setError("");
    fetchDetails(filter, metric.key, page)
      .then((d) => {
        if (stop) return;
        if (!d) throw new Error("数据读取失败，请重试");
        setData(d);
      })
      .catch((e: Error) => !stop && setError(e.message || "数据读取失败，请重试"))
      .finally(() => !stop && setLoading(false));
    return () => {
      stop = true;
    };
  }, [filter, metric.key, page, retry]);

  const current = data?.metric || metric;
  const [numLabel, denLabel, basisLabel, doneLabel] = DETAIL_LABELS[metric.key] || ["符合条件", "适用记录", "统计依据时间", "完成时间"];
  const pages = Math.max(1, Math.ceil((data?.total || 0) / (data?.page_size || 20)));
  const delivery = metric.key.startsWith("delivery_");
  const license = metric.key === "license_coverage";
  const doneText = (r: DashboardRecord) =>
    license ? timeLabel(r.due_at, "未记录") : r.completed_at ? timeLabel(r.completed_at) : /未完成|待完成/.test(r.status) ? "尚未完成" : "未记录";
  const scope =
    metric.scope === "current"
      ? license
        ? "当前环境台账 · 仅维保中客户 · 北京时间"
        : "当前环境台账 · 北京时间"
      : `${filter.start} 至 ${filter.end} · 北京时间`;
  const items = data?.items ?? [];
  const Status = ({ r }: { r: DashboardRecord }) => <span className={`gd-outcome ${outcomeTone(r.status)}`}>{r.status || "待核实"}</span>;

  return (
    <Modal
      title={`${metric.label} · 明细`}
      description={[scope, filter.customer, filter.environment && envLabel(filter.environment)].filter(Boolean).join(" · ")}
      size="5xl"
      className="gd-detail-modal"
      onClose={onClose}
      footer={
        <div className="gd-detail-foot">
          <p role="status" aria-live="polite">
            {data ? `共 ${data.total} 项 · 第 ${page} / ${pages} 页` : loading ? "正在读取明细…" : "明细读取失败"}
          </p>
          <div className="gd-detail-pages">
            <button type="button" className="tk-btn" aria-label="指标明细上一页" disabled={loading || !data || page <= 1} onClick={() => setPage((p) => p - 1)}>
              <ChevronLeft size={14} aria-hidden="true" />
              上一页
            </button>
            <button type="button" className="tk-btn" aria-label="指标明细下一页" disabled={loading || !data || page >= pages} onClick={() => setPage((p) => p + 1)}>
              下一页
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      }
    >
      <section className="gd-detail-sum" aria-label="指标统计摘要">
        <div className="gd-detail-result">
          <p className="dt-faint gd-small">统计结果</p>
          <p className={`gd-value ${current.actual == null ? "small" : ""}`}>{metricValue(current)}</p>
          <p className="gd-small dt-muted">
            {numLabel} {current.numerator} 项 / {denLabel} {current.denominator} 项
          </p>
        </div>
        <div>
          <p className="gd-def">{metric.definition}</p>
          <div className="gd-detail-meta">
            <span>来源：{SOURCE_LABELS[metric.source] || metric.source}</span>
            {data && <span>更新于 {timeLabel(data.as_of, "未记录")}</span>}
            {current.unverified > 0 && <span className="dt-amber">{current.unverified} 项待核实</span>}
          </div>
        </div>
      </section>
      <section className="gd-detail-list" aria-label="指标明细记录" aria-busy={loading}>
        <div className="gd-detail-list-head">
          <h4>
            <ClipboardList size={16} aria-hidden="true" />
            {delivery ? "交付记录" : "业务记录"}
          </h4>
          <p>{delivery ? "按当前截止、宽限期和投诉标记统计" : "对应当前指标及筛选条件"}</p>
        </div>
        {loading ? (
          <div role="status" className="gd-empty">
            <RefreshCw size={16} className="dt-spin" aria-hidden="true" />
            正在读取指标明细…
          </div>
        ) : error ? (
          <div role="alert" className="dt-alert gd-detail-err">
            <span>{error}</span>
            <button type="button" className="tk-btn" onClick={() => setRetry((v) => v + 1)}>
              <RefreshCw size={14} aria-hidden="true" />
              重新加载
            </button>
          </div>
        ) : !items.length ? (
          <div className="gd-empty">
            <ClipboardList size={28} aria-hidden="true" />
            <p>当前筛选下无适用记录</p>
          </div>
        ) : (
          <div className="gd-detail-scroll" tabIndex={0} role="region" aria-label="可滚动的指标记录">
            <table className="tm-table gd-detail-table">
              <thead>
                <tr>
                  <th>事项 / 客户 / 环境</th>
                  <th>负责人</th>
                  <th>{delivery ? "交付结果" : "当前状态"}</th>
                  <th>{basisLabel}</th>
                  {doneLabel && <th>{doneLabel}</th>}
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <RecordTitle row={r} />
                    </td>
                    <td className="gd-owner">{r.owner || "待明确"}</td>
                    <td>
                      <Status r={r} />
                      {r.assessment_note && <p className="gd-note">{r.assessment_note}</p>}
                    </td>
                    <td className="gd-time">{timeLabel(r.basis_at, "未记录")}</td>
                    {doneLabel && <td className={`gd-time ${r.completed_at || license ? "" : "faint"}`}>{doneText(r)}</td>}
                    <td>
                      <RecordLink row={r} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="gd-detail-cards">
              {items.map((r) => (
                <li key={r.id}>
                  <RecordTitle row={r} />
                  <div className="gd-card-row">
                    <span className="dt-faint gd-small">负责人：{r.owner || "待明确"}</span>
                    <Status r={r} />
                  </div>
                  {r.assessment_note && <p className="gd-note">{r.assessment_note}</p>}
                  <dl>
                    <div>
                      <dt>{basisLabel}</dt>
                      <dd>{timeLabel(r.basis_at, "未记录")}</dd>
                    </div>
                    {doneLabel && (
                      <div>
                        <dt>{doneLabel}</dt>
                        <dd>{doneText(r)}</dd>
                      </div>
                    )}
                  </dl>
                  <div className="gd-card-act">
                    <RecordLink row={r} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </Modal>
  );
}
