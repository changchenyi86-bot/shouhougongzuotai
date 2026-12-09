// 团队分析的图：旧系统用 Chart.js，这里照它的样子自己画 SVG（柱形、环形、折线），颜色和字体走工作台；
// 鼠标移上去显示这一格的数值，点柱形 / 扇区和旧系统一样下钻或选中周期
import { useEffect, useRef, useState, type ReactNode } from "react";

/** 跟着容器宽度走 */
function useWidth(min = 260) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(min, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [box, width] as const;
}

/** 0 到 max 之间 4 段左右的整齐刻度 */
function ticks(max: number, integer: boolean) {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? pow * 10;
  if (integer) step = Math.max(1, Math.ceil(step));
  const out: number[] = [];
  for (let v = 0; v <= max + step * 1e-6; v += step) out.push(+v.toFixed(6));
  if (out[out.length - 1] < max - 1e-9) out.push(+(out[out.length - 1] + step).toFixed(6));
  return out;
}
/** 横轴文字大概占多宽（11.5px 字号：汉字和全角符号按一个字宽，其余按半个），用来决定每隔几个标一次、放不下时横向滚动 */
const labelWidth = (labels: string[]) => Math.max(0, ...labels.map((l) => [...l].reduce((w, c) => w + (/[\u3000-\uffff]/.test(c) ? 11.5 : 6.6), 0))) + 14;
const num = (v: number) => new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(v);

/** 柱子：顶上 4px 圆角，底边贴着横轴 */
function barPath(x: number, y: number, w: number, h: number) {
  if (h <= 0 || w <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export type TipLine = { color?: string; label: string; value: string };
function Tip({ left, width, title, lines, extra }: { left: number; width: number; title: string; lines: TipLine[]; extra?: string[] }) {
  return (
    <div className={`ops-tip ${left > width * 0.6 ? "left" : ""}`} style={{ left }}>
      <b>{title}</b>
      {lines.map((l, i) => (
        <span key={i}>
          {l.color && <i style={{ background: l.color }} />}
          {l.label}
          <em>{l.value}</em>
        </span>
      ))}
      {extra?.map((t) => (
        <span key={t} className="tm-tip-extra">
          {t}
        </span>
      ))}
    </div>
  );
}

const PAD = { top: 22, right: 12, bottom: 28, left: 52 };

/* ---------- 一组数一根柱：每日完成量 ---------- */

export function ColumnChart({
  labels,
  values,
  yTitle,
  ariaLabel,
  height = 236,
  tip,
  onPick,
}: {
  labels: string[];
  values: number[];
  yTitle: string;
  ariaLabel: string;
  height?: number;
  tip: (i: number) => { title: string; lines: TipLine[] };
  onPick?: (i: number) => void;
}) {
  const [box, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const yt = ticks(Math.max(0, ...values), true);
  const yMax = yt[yt.length - 1] || 1;
  const innerW = width - PAD.left - PAD.right,
    innerH = height - PAD.top - PAD.bottom;
  const n = Math.max(1, values.length);
  const band = innerW / n;
  const barW = Math.min(32, band * 0.62);
  const y = (v: number) => PAD.top + innerH - (v / yMax) * innerH;
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.min(12, Math.floor(innerW / Math.max(64, labelWidth(labels)))))));
  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return null;
    const i = Math.floor((clientX - r.left - PAD.left) / band);
    return i >= 0 && i < n ? i : null;
  };
  const t = hover !== null ? tip(hover) : null;
  return (
    <div
      ref={box}
      className={`tm-chart ${onPick ? "clickable" : ""}`}
      style={{ height }}
      role="img"
      aria-label={ariaLabel}
      onMouseMove={(e) => setHover(pick(e.clientX))}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => {
        const i = pick(e.clientX);
        if (i !== null && onPick) onPick(i);
      }}
    >
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {yt.map((v) => (
          <g key={v}>
            <line className="tm-grid" x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} />
            <text className="ops-axis" x={PAD.left - 8} y={y(v)} dy="0.32em" textAnchor="end">
              {num(v)}
            </text>
          </g>
        ))}
        <text className="ops-axis" transform={`translate(12 ${PAD.top + innerH / 2}) rotate(-90)`} textAnchor="middle">
          {yTitle}
        </text>
        {hover !== null && <rect className="tm-hover-band" x={PAD.left + hover * band} y={PAD.top} width={band} height={innerH} />}
        {values.map((v, i) => (
          <path key={i} className="tm-bar" d={barPath(PAD.left + i * band + (band - barW) / 2, y(v), barW, PAD.top + innerH - y(v))} />
        ))}
        <line className="tm-axis-line" x1={PAD.left} x2={width - PAD.right} y1={PAD.top + innerH} y2={PAD.top + innerH} />
        {labels.map((l, i) =>
          i % every === 0 ? (
            <text key={i} className="ops-axis" x={PAD.left + i * band + band / 2} y={height - 8} textAnchor="middle">
              {l}
            </text>
          ) : null,
        )}
      </svg>
      {t && hover !== null && <Tip left={PAD.left + hover * band + band / 2} width={width} title={t.title} lines={t.lines} />}
    </div>
  );
}

/* ---------- 每天一个点的折线：目标看板的期间业务趋势 ---------- */

export type LineSeries = { name: string; color: string; values: number[] };

export function LineChart({
  labels,
  series,
  ariaLabel,
  height = 224,
  tip,
}: {
  labels: string[];
  series: LineSeries[];
  ariaLabel: string;
  height?: number;
  tip: (i: number) => { title: string; lines: TipLine[] };
}) {
  const [box, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const yt = ticks(Math.max(0, ...series.flatMap((s) => s.values)), true);
  const yMax = yt[yt.length - 1] || 1;
  const pad = { ...PAD, left: 40, right: 16 };
  const innerW = width - pad.left - pad.right,
    innerH = height - pad.top - pad.bottom;
  const n = Math.max(1, labels.length);
  const step = n > 1 ? innerW / (n - 1) : 0;
  const cx = (i: number) => (n > 1 ? pad.left + i * step : pad.left + innerW / 2);
  const y = (v: number) => pad.top + innerH - (v / yMax) * innerH;
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.min(10, Math.floor(innerW / Math.max(64, labelWidth(labels)))))));
  const r = n > 60 ? 0 : 3;
  const pick = (clientX: number) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || !labels.length) return null;
    const i = n > 1 ? Math.round((clientX - rect.left - pad.left) / step) : 0;
    return Math.max(0, Math.min(n - 1, i));
  };
  const t = hover !== null ? tip(hover) : null;
  return (
    <div>
      <div
        ref={box}
        className="tm-chart"
        style={{ height }}
        role="img"
        aria-label={ariaLabel}
        onMouseMove={(e) => setHover(pick(e.clientX))}
        onMouseLeave={() => setHover(null)}
      >
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
          {yt.map((v) => (
            <g key={v}>
              <line className="tm-grid" x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} />
              <text className="ops-axis" x={pad.left - 8} y={y(v)} dy="0.32em" textAnchor="end">
                {num(v)}
              </text>
            </g>
          ))}
          <line className="tm-axis-line" x1={pad.left} x2={width - pad.right} y1={pad.top + innerH} y2={pad.top + innerH} />
          {hover !== null && <line className="tm-crosshair" x1={cx(hover)} x2={cx(hover)} y1={pad.top} y2={pad.top + innerH} />}
          {series.map((s) => (
            <g key={s.name}>
              <path d={s.values.map((v, i) => `${i ? "L" : "M"}${cx(i).toFixed(1)},${y(v).toFixed(1)}`).join("")} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
              {s.values.map((v, i) =>
                r || hover === i ? <circle key={i} cx={cx(i)} cy={y(v)} r={hover === i ? 4.5 : r} fill={s.color} stroke="var(--panel)" strokeWidth={hover === i ? 2 : 1.5} /> : null,
              )}
            </g>
          ))}
          {labels.map((l, i) =>
            i % every === 0 ? (
              <text key={i} className="ops-axis" x={cx(i)} y={height - 8} textAnchor={i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}>
                {l}
              </text>
            ) : null,
          )}
        </svg>
        {t && hover !== null && <Tip left={cx(hover)} width={width} title={t.title} lines={t.lines} />}
      </div>
      {series.length > 1 && (
        <div className="tm-line-legend">
          {series.map((s) => (
            <span key={s.name}>
              <i style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- 人员登记工时：每人一根柱（柱状对比）或一条线（趋势对比） ---------- */

export type MemberSeries = { name: string; color: string; values: (number | null)[] };
export function MemberChart({
  labels,
  series,
  muted,
  mode,
  axisMax,
  selected,
  ariaLabel,
  tip,
  onPick,
}: {
  labels: string[];
  series: MemberSeries[];
  /** 当前周期更新中：柱子淡一些，折线点换三角 */
  muted: boolean[];
  mode: "composition" | "compare";
  axisMax: number;
  selected: number;
  ariaLabel: string;
  tip: (i: number) => { title: string; lines: TipLine[]; extra?: string[] };
  onPick: (i: number) => void;
}) {
  const height = 280;
  const n = Math.max(1, labels.length);
  // 柱状对比每个周期至少留出每人一根柱和横轴文字的宽度，放不下就横向滚动
  const labelW = Math.max(76, labelWidth(labels));
  const minWidth = mode === "composition" ? Math.max(320, n * Math.max(labelW, series.length * 18 + 32) + 56) : 320;
  const [box, boxWidth] = useWidth(minWidth);
  const width = Math.max(boxWidth, minWidth);
  const [hover, setHover] = useState<number | null>(null);
  // 纵轴顶到 axisMax（各视图共用），刻度只标整步长，顶端不再单独标数，免得和最近的刻度挤在一起
  const yt = ticks(axisMax, false).filter((v) => v <= axisMax + 1e-9);
  const yMax = axisMax || 1;
  const pad = { ...PAD, left: 56 };
  const innerW = width - pad.left - pad.right,
    innerH = height - pad.top - pad.bottom;
  const band = innerW / n;
  const y = (v: number) => pad.top + innerH - (Math.min(v, yMax) / yMax) * innerH;
  const group = band * 0.76;
  const barW = series.length ? Math.min(32, (group / series.length) * 0.88) : 0;
  const slot = series.length ? group / series.length : 0;
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.min(12, Math.floor(innerW / labelW)))));
  const cx = (i: number) => pad.left + i * band + band / 2;
  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return null;
    const i = Math.floor((clientX - r.left + (box.current?.scrollLeft || 0) - pad.left) / band);
    return i >= 0 && i < n ? i : null;
  };
  const t = hover !== null ? tip(hover) : null;
  return (
    <div className="tm-scroll">
      <div
        ref={box}
        className="tm-chart clickable"
        style={{ height, minWidth }}
        role="img"
        aria-label={ariaLabel}
        onMouseMove={(e) => setHover(pick(e.clientX))}
        onMouseLeave={() => setHover(null)}
        onClick={(e) => {
          const i = pick(e.clientX);
          if (i !== null) onPick(i);
        }}
      >
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
          {selected >= 0 && <rect className="tm-selected-band" x={pad.left + selected * band} y={pad.top} width={band} height={innerH} />}
          {hover !== null && <rect className="tm-hover-band" x={pad.left + hover * band} y={pad.top} width={band} height={innerH} />}
          {yt.map((v) => (
            <g key={v}>
              <line className="tm-grid" x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} />
              <text className="ops-axis" x={pad.left - 8} y={y(v)} dy="0.32em" textAnchor="end">
                {num(v)}
              </text>
            </g>
          ))}
          <text className="ops-axis" transform={`translate(12 ${pad.top + innerH / 2}) rotate(-90)`} textAnchor="middle">
            登记工时（小时）
          </text>
          {mode === "composition"
            ? series.map((s, k) =>
                s.values.map((v, i) => {
                  if (typeof v !== "number" || v <= 0) return null;
                  const x = pad.left + i * band + (band - group) / 2 + k * slot + (slot - barW) / 2;
                  const label = num(v);
                  return (
                    <g key={`${k}-${i}`}>
                      <path d={barPath(x, y(v), barW, pad.top + innerH - y(v))} fill={s.color} fillOpacity={muted[i] ? 0.45 : 1} />
                      {barW >= label.length * 6.5 + 4 && (
                        <text className="tm-bar-label" x={x + barW / 2} y={y(v) - 5} textAnchor="middle">
                          {label}
                        </text>
                      )}
                    </g>
                  );
                }),
              )
            : series.map((s) => {
                let d = "",
                  pen = false;
                s.values.forEach((v, i) => {
                  if (typeof v !== "number") {
                    pen = false;
                    return;
                  }
                  d += `${pen ? "L" : "M"}${cx(i).toFixed(1)},${y(v).toFixed(1)}`;
                  pen = true;
                });
                const r = n > 31 ? 2 : 4;
                return (
                  <g key={s.name}>
                    <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
                    {s.values.map((v, i) =>
                      typeof v !== "number" ? null : muted[i] ? (
                        <path key={i} d={`M${cx(i)},${y(v) - r - 1}L${cx(i) + r + 1},${y(v) + r}L${cx(i) - r - 1},${y(v) + r}Z`} fill={s.color} stroke="var(--panel)" strokeWidth={2} />
                      ) : (
                        <circle key={i} cx={cx(i)} cy={y(v)} r={hover === i ? r + 1.5 : r} fill={s.color} stroke="var(--panel)" strokeWidth={2} />
                      ),
                    )}
                  </g>
                );
              })}
          <line className="tm-axis-line" x1={pad.left} x2={width - pad.right} y1={pad.top + innerH} y2={pad.top + innerH} />
          {labels.map((l, i) =>
            i % every === 0 ? (
              <text key={i} className="ops-axis" x={cx(i)} y={height - 8} textAnchor="middle">
                {l}
              </text>
            ) : null,
          )}
        </svg>
        {t && hover !== null && <Tip left={cx(hover)} width={width} title={t.title} lines={t.lines} extra={t.extra} />}
      </div>
    </div>
  );
}

/* ---------- 环形：TOP5 加其他 ---------- */

export function Donut({
  values,
  colors,
  ariaLabel,
  tip,
  onPick,
  center,
}: {
  values: number[];
  colors: string[];
  ariaLabel: string;
  tip: (i: number) => { title: string; lines: TipLine[] };
  onPick?: (i: number) => void;
  center?: ReactNode;
}) {
  const size = 200,
    r = 92,
    inner = r * 0.68,
    c = size / 2;
  const [hover, setHover] = useState<number | null>(null);
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  let start = -Math.PI / 2;
  const arcs = values.map((v) => {
    const a = total > 0 ? (Math.max(0, v) / total) * Math.PI * 2 : 0;
    const arc = { from: start, to: start + a };
    start += a;
    return arc;
  });
  const point = (rad: number, angle: number) => [c + rad * Math.cos(angle), c + rad * Math.sin(angle)];
  const path = (from: number, to: number) => {
    if (to - from >= Math.PI * 2 - 1e-6) to = from + Math.PI * 2 - 1e-4;
    const large = to - from > Math.PI ? 1 : 0;
    const [x1, y1] = point(r, from),
      [x2, y2] = point(r, to),
      [x3, y3] = point(inner, to),
      [x4, y4] = point(inner, from);
    return `M${x1},${y1}A${r},${r} 0 ${large} 1 ${x2},${y2}L${x3},${y3}A${inner},${inner} 0 ${large} 0 ${x4},${y4}Z`;
  };
  const t = hover !== null ? tip(hover) : null;
  return (
    <div className="tm-donut" role="img" aria-label={ariaLabel} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${size} ${size}`}>
        {arcs.map((a, i) =>
          a.to - a.from > 0 ? (
            <path
              key={i}
              d={path(a.from, a.to)}
              fill={colors[i]}
              className={`tm-slice ${onPick ? "clickable" : ""} ${hover === i ? "on" : ""}`}
              onMouseEnter={() => setHover(i)}
              onClick={() => onPick?.(i)}
            />
          ) : null,
        )}
      </svg>
      {center && <div className="tm-donut-center">{center}</div>}
      {t && (
        <div className="ops-tip tm-donut-tip">
          <b>{t.title}</b>
          {t.lines.map((l, i) => (
            <span key={i}>
              {l.color && <i style={{ background: l.color }} />}
              {l.label}
              <em>{l.value}</em>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
