import { useEffect, useRef, useState } from "react";

export type Series = { key: string; label: string; color: string };
type Point = { label: string; tooltipLabel?: string } & Record<string, unknown>;

const H = 232;
const PAD = { top: 12, right: 16, bottom: 26, left: 40 };

/** 好看的刻度：0 到 max 之间 4 段左右，取 1/2/5×10ⁿ 的整数步长 */
function ticks(max: number) {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? pow * 10);
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(Math.round(v));
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

/** 每条线最后一个有值的点；标注挨得太近时上下错开，免得叠在一起 */
function ends(data: Point[], series: Series[], x: (i: number) => number, y: (v: number) => number) {
  const out = series.flatMap((s) => {
    for (let i = data.length - 1; i >= 0; i -= 1) {
      const v = data[i][s.key];
      if (typeof v === "number") return [{ key: s.key, label: s.label, value: v, x: x(i), labelY: y(v) }];
    }
    return [];
  });
  out.sort((a, b) => a.labelY - b.labelY);
  for (let i = 1; i < out.length; i += 1) out[i].labelY = Math.max(out[i].labelY, out[i - 1].labelY + 15);
  return out;
}

/** 折线图：自己画的 SVG，颜色跟着工作台主题变量走；鼠标移上去显示这一点的数值。

yMax 固定纵轴上限（如百分比 100）；format 改数值显示（刻度、提示框、线尾标注）；endLabels 在每条线最后一个点旁标出名字和数值。 */
export default function LineChart({ data, series, ariaLabel, yMax: fixedMax, format, endLabels }: {
  data: Point[];
  series: Series[];
  ariaLabel: string;
  yMax?: number;
  format?: (v: number) => string;
  endLabels?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const values = data.flatMap((d) => series.map((s) => d[s.key])).filter((v): v is number => typeof v === "number");
  const yt = ticks(fixedMax ?? Math.max(0, ...values));
  const yMax = yt[yt.length - 1] || 1;
  const fmt = format ?? ((v: number) => v.toLocaleString("zh-CN"));
  // 线尾标注要在右边留出位置
  const right = endLabels ? 112 : PAD.right;
  const innerW = width - PAD.left - right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (data.length <= 1 ? innerW / 2 : (i / (data.length - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - (v / yMax) * innerH;
  // 横轴标签太密时隔几个显示一个
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(innerW / 56))));

  const pick = (clientX: number) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || !data.length) return;
    const px = clientX - rect.left;
    const i = data.length <= 1 ? 0 : Math.round(((px - PAD.left) / innerW) * (data.length - 1));
    setHover(Math.min(data.length - 1, Math.max(0, i)));
  };

  const tip = hover !== null ? data[hover] : null;
  const tipLeft = hover !== null ? x(hover) : 0;

  return (
    <div className="ops-chart" ref={box} onMouseMove={(e) => pick(e.clientX)} onMouseLeave={() => setHover(null)} role="img" aria-label={ariaLabel}>
      <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`}>
        {yt.map((v) => (
          <g key={v}>
            <line className="ops-grid" x1={PAD.left} x2={width - right} y1={y(v)} y2={y(v)} />
            <text className="ops-axis" x={PAD.left - 8} y={y(v)} dy="0.32em" textAnchor="end">{fmt(v)}</text>
          </g>
        ))}
        {data.map((d, i) =>
          i % every === 0 || i === data.length - 1 ? (
            <text key={i} className="ops-axis" x={x(i)} y={H - 6} textAnchor={data.length > 1 && i === data.length - 1 ? "end" : i === 0 && data.length > 1 ? "start" : "middle"}>
              {d.label}
            </text>
          ) : null,
        )}
        {hover !== null && <line className="ops-cursor" x1={tipLeft} x2={tipLeft} y1={PAD.top} y2={PAD.top + innerH} />}
        {series.map((s) => {
          const pts = data.map((d, i) => (typeof d[s.key] === "number" ? [x(i), y(d[s.key] as number)] : null));
          // 历史不足的点是 null：断开，不硬连
          let path = "";
          let pen = false;
          for (const p of pts) {
            if (!p) {
              pen = false;
              continue;
            }
            path += `${pen ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`;
            pen = true;
          }
          return (
            <g key={s.key}>
              <path d={path} fill="none" stroke={s.color} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
              {data.length <= 45 &&
                pts.map((p, i) => p && <circle key={i} cx={p[0]} cy={p[1]} r={hover === i ? 4.5 : 2.8} fill="var(--panel)" stroke={s.color} strokeWidth={2} />)}
            </g>
          );
        })}
        {endLabels && ends(data, series, x, y).map((e) => (
          <text key={e.key} className="ops-end-label" x={e.x + 8} y={e.labelY} dy="0.32em">
            {e.label} <tspan className="ops-end-value">{fmt(e.value)}</tspan>
          </text>
        ))}
      </svg>
      {tip && (
        <div className={`ops-tip ${tipLeft > width * 0.6 ? "left" : ""}`} style={{ left: tipLeft }}>
          <b>{tip.tooltipLabel || tip.label}</b>
          {series.map((s) => (
            <span key={s.key}>
              <i style={{ background: s.color }} />
              {s.label}
              <em>{typeof tip[s.key] === "number" ? fmt(tip[s.key] as number) : "—"}</em>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
