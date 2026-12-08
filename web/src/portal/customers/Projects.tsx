// 一家客户的项目（旧系统「客户标签关联」）：项目编号、名称、签约方式、产品线、结项、维保月数；客户管理员能新增和修改
import { useEffect, useState } from "react";
import type { PortalUser } from "../api";
import { fetchCodes, fetchTags, isCustomerAdmin, saveProject, splitProducts, type CustomerTag, type ProjectRelation } from "./api";

interface Props {
  customerName: string;
  me: PortalUser;
  items: ProjectRelation[] | null;
  error: string | null;
  onReload: () => void;
  notify: (t: string) => void;
}

export default function Projects({ customerName, me, items, error, onReload, notify }: Props) {
  const admin = isCustomerAdmin(me);
  const [form, setForm] = useState<{ item: ProjectRelation | null } | null>(null);
  const sorted = [...(items ?? [])].sort((a, b) => (b.create_time || "").localeCompare(a.create_time || "") || b.id - a.id);
  return (
    <>
      {admin && (
        <div className="tk-d-bar">
          <button className="tk-btn primary" onClick={() => setForm({ item: null })}>
            新增项目
          </button>
          <span className="muted cu-bar-note">项目编号对上 FPM，发布售后任务时按它关联</span>
        </div>
      )}
      <div className="tk-d-scroll">
        {error && (
          <p className="tk-warn pt-err">
            项目加载失败：{error}
            <button className="link" onClick={onReload}>
              重试
            </button>
          </p>
        )}
        {!items && !error && <p className="empty pad">加载中…</p>}
        {items && items.length === 0 && <p className="empty pad">这家客户还没有关联项目{admin ? "，点「新增项目」登记" : ""}</p>}
        <div className="cu-projects">
          {sorted.map((p) => (
            <div key={p.id} className="cu-project">
              <div className="cu-env-head">
                <b className="cu-mono">{p.project_no_oa}</b>
                <span>{p.project_name || "—"}</span>
                {p.sign_type && <span className={`pt-tag ${p.sign_type === "复购" ? "value_added" : ""}`}>{p.sign_type}</span>}
                {p.is_agent === "是" && <span className="pt-tag">代理商</span>}
                {admin && (
                  <button className="link cu-small cu-right" onClick={() => setForm({ item: p })}>
                    修改
                  </button>
                )}
              </div>
              <dl className="cu-env-rows">
                {p.company_name && (
                  <>
                    <dt>签约公司</dt>
                    <dd>{p.company_name}</dd>
                  </>
                )}
                <dt>产品线</dt>
                <dd>{splitProducts(p.product_lines).join("、") || <span className="muted">未设置</span>}</dd>
                <dt>结项</dt>
                <dd>
                  {p.closing_standard || <span className="muted">结项标准未设置</span>}
                  {p.closing_time && <span className="muted"> · {p.closing_time}</span>}
                </dd>
                <dt>维保</dt>
                <dd>{p.maintenance_months ? `${p.maintenance_months} 个月` : <span className="muted">未设置</span>}</dd>
                {p.remark && (
                  <>
                    <dt>备注</dt>
                    <dd className="cu-memo">{p.remark}</dd>
                  </>
                )}
              </dl>
            </div>
          ))}
        </div>
      </div>
      {form && (
        <ProjectDialog
          item={form.item}
          customerName={customerName}
          onClose={() => setForm(null)}
          onSaved={(msg) => {
            setForm(null);
            notify(msg);
            onReload();
          }}
        />
      )}
    </>
  );
}

function ProjectDialog({ item, customerName, onClose, onSaved }: { item: ProjectRelation | null; customerName: string; onClose: () => void; onSaved: (msg: string) => void }) {
  const [f, setF] = useState(() => ({
    project_no_oa: item?.project_no_oa ?? "",
    project_name: item?.project_name ?? "",
    company_name: item?.company_name ?? "",
    simple_name: item?.simple_name || customerName,
    is_agent: item?.is_agent ?? "",
    sign_type: item?.sign_type ?? "",
    product_lines: splitProducts(item?.product_lines),
    closing_standard: item?.closing_standard ?? "",
    closing_time: item?.closing_time ?? "",
    maintenance_months: item?.maintenance_months ? String(item.maintenance_months) : "",
    remark: item?.remark ?? "",
  }));
  const [codes, setCodes] = useState<{ productLines: string[]; closingStandards: string[] }>({ productLines: [], closingStandards: [] });
  const [tags, setTags] = useState<CustomerTag[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetchCodes().then(setCodes);
    fetchTags()
      .then(setTags)
      .catch(() => {});
  }, []);
  useEffect(() => setErr(null), [f]);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const lines = [...new Set([...(codes.productLines.length ? codes.productLines : ["有数BI", "知数", "指标平台", "ChatBI", "数开平台", "NDH", "实时计算", "数据服务", "标签画像"]), ...f.product_lines])];

  const submit = () => {
    if (!f.project_no_oa.trim()) return setErr("请填写项目编号");
    if (!f.simple_name.trim()) return setErr("请选择客户");
    if (tags.length && !tags.some((t) => t.name === f.simple_name.trim())) return setErr("客户要从已有客户里选，新客户请先在列表上方新建");
    const months = f.maintenance_months.trim() ? Number(f.maintenance_months) : 0;
    if (!Number.isInteger(months) || months < 0) return setErr("维保月数要填 0 或正整数");
    if (f.closing_time && !/^\d{4}-\d{2}-\d{2}$/.test(f.closing_time)) return setErr("结项时间格式不对");
    const body = {
      project_no_oa: f.project_no_oa.trim(),
      project_name: f.project_name.trim(),
      company_name: f.company_name.trim(),
      simple_name: f.simple_name.trim(),
      is_agent: f.is_agent,
      sign_type: f.sign_type,
      product_lines: f.product_lines.join(","),
      closing_standard: f.closing_standard.trim(),
      closing_time: f.closing_time,
      maintenance_months: months,
      remark: f.remark.trim(),
    };
    // 旧系统把“没改任何字段”的保存当成找不到项目报错，没改就直接关掉
    if (item && (Object.keys(body) as (keyof typeof body)[]).every((k) => String(body[k]) === String(k === "product_lines" ? splitProducts(item.product_lines).join(",") : (item[k] ?? "")))) return onClose();
    setBusy(true);
    saveProject(item?.id ?? null, body)
      .then(() => onSaved(item ? "已保存项目修改" : "已新增项目"))
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={`dialog tk-dialog pt-form-dialog ${busy ? "tk-form-busy" : ""}`} role="dialog" aria-label={item ? "修改项目" : "新增项目"}>
        <h3>{item ? "修改项目" : "新增项目"}</h3>
        <div className="tk-form">
          <label>
            <span>
              项目编号<em className="pt-req">*</em>
            </span>
            <input value={f.project_no_oa} disabled={!!item} placeholder="FPM / OA 项目编号" onChange={(e) => set({ project_no_oa: e.target.value })} />
          </label>
          <label className="pt-span2">
            项目名称
            <input value={f.project_name} disabled={!!item} onChange={(e) => set({ project_name: e.target.value })} />
          </label>
          <label className="pt-span2">
            签约公司
            <input value={f.company_name} disabled={!!item} onChange={(e) => set({ company_name: e.target.value })} />
          </label>
          <label>
            <span>
              客户<em className="pt-req">*</em>
            </span>
            <input list="cu-tag-names" value={f.simple_name} onChange={(e) => set({ simple_name: e.target.value })} />
            <datalist id="cu-tag-names">
              {tags.map((t) => (
                <option key={t.id} value={t.name} />
              ))}
            </datalist>
          </label>
          <label>
            新签 / 复购
            <select value={f.sign_type} onChange={(e) => set({ sign_type: e.target.value })}>
              <option value="">未设置</option>
              <option value="新签">新签</option>
              <option value="复购">复购</option>
            </select>
          </label>
          <label>
            是否代理商
            <select value={f.is_agent} onChange={(e) => set({ is_agent: e.target.value })}>
              <option value="">未设置</option>
              <option value="是">是</option>
              <option value="否">否</option>
            </select>
          </label>
          <label>
            维保月数
            <input type="number" min={0} step={1} value={f.maintenance_months} onChange={(e) => set({ maintenance_months: e.target.value })} />
          </label>
          <div className="pt-span3 pt-field-row">
            <span className="pt-label">产品线</span>
            <div className="pt-opts">
              {lines.map((p) => {
                const on = f.product_lines.includes(p);
                return (
                  <button key={p} type="button" className={on ? "on" : ""} onClick={() => set({ product_lines: on ? f.product_lines.filter((x) => x !== p) : [...f.product_lines, p] })}>
                    {p}
                  </button>
                );
              })}
            </div>
          </div>
          <label>
            结项标准
            {codes.closingStandards.length ? (
              <select value={f.closing_standard} onChange={(e) => set({ closing_standard: e.target.value })}>
                <option value="">未设置</option>
                {[...new Set([...codes.closingStandards, ...(f.closing_standard ? [f.closing_standard] : [])])].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            ) : (
              <input value={f.closing_standard} placeholder="比如软件终验" onChange={(e) => set({ closing_standard: e.target.value })} />
            )}
          </label>
          <label>
            结项时间
            <input type="date" value={f.closing_time} onChange={(e) => set({ closing_time: e.target.value })} />
          </label>
          <label className="pt-span3">
            备注
            <textarea rows={2} value={f.remark} onChange={(e) => set({ remark: e.target.value })} />
          </label>
        </div>
        {item && <p className="pt-hint">项目编号、名称、签约公司建好后不能改；要改请联系旧系统管理员。</p>}
        {err && <p className="error pt-form-err">{err}</p>}
        <div className="dialog-actions">
          <button className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}
