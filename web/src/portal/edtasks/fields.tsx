// ED运维任务表单里共用的几块：具体环境、版本、类型专属字段、关联运维治理、客户备注提醒、升级执行结果。逻辑照旧系统
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Info } from "lucide-react";
import {
  fetchCustomerRemark,
  fetchEnvironments,
  fetchGovernance,
  fetchVersions,
  listGovernance,
  type EDEnvironment,
  type EDVersion,
  type EDVersionChange,
  type Governance,
  type TypeFieldSpec,
  type WorkTask,
} from "./api";
import { GOVERNANCE_STATUS, bindEnvironment, edLink, governanceURL, toDatetimeLocal, unbind, versionsURL, type VersionsState } from "./logic";

/* ---------- 取数 ---------- */

/** 旧系统 ED 页面的链接：已搬进工作台的在本页打开，没搬的新开旧系统（arrow 时带个出站箭头） */
export function EdLink({ path, className, arrow = false, children }: { path: string; className?: string; arrow?: boolean; children: ReactNode }) {
  const { href, here } = edLink(path);
  if (here)
    return (
      <a className={className} href={href}>
        {children}
      </a>
    );
  return (
    <a className={className} href={href} target="_blank" rel="noreferrer">
      {children}
      {arrow && <ArrowUpRight size={12} aria-hidden="true" />}
    </a>
  );
}

export function useVersions(active: boolean): VersionsState & { reload: () => void } {
  const [items, setItems] = useState<EDVersion[]>([]);
  const [loading, setLoading] = useState(active);
  const [error, setError] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    let stop = false;
    setLoading(true);
    setError("");
    fetchVersions(n > 0)
      .then((v) => !stop && setItems(v))
      .catch((e: Error) => {
        if (stop) return;
        setItems([]);
        setError(e.message || "加载版本失败");
      })
      .finally(() => !stop && setLoading(false));
    return () => {
      stop = true;
    };
  }, [active, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { items, loading, error, reload };
}

/** 版本台账里的具体环境；all 为真时按客户精确匹配并把所有页读全（照旧系统，读到一半变了就报错让人刷新） */
function useEnvironments(active: boolean, params: Record<string, string>, all: boolean) {
  const [items, setItems] = useState<EDEnvironment[]>([]);
  const [customerID, setCustomerID] = useState(0);
  const [loading, setLoading] = useState(active);
  const [error, setError] = useState("");
  const [n, setN] = useState(0);
  const query = JSON.stringify(params);
  useEffect(() => {
    if (!active) {
      setItems([]);
      setCustomerID(0);
      setLoading(false);
      setError("");
      return;
    }
    let stop = false;
    setLoading(true);
    setError("");
    setItems([]);
    setCustomerID(0);
    (async () => {
      const p: Record<string, string> = JSON.parse(query);
      if (!all) return fetchEnvironments(p);
      let page = 1;
      const first = await fetchEnvironments({ ...p, page: "1", page_size: "200" });
      const list = [...(first?.items ?? [])];
      const total = Number(first?.total ?? list.length);
      if (!Number.isSafeInteger(total) || total < 0) throw new Error("环境列表响应不完整，请刷新重试");
      while (list.length < total) {
        page++;
        const next = await fetchEnvironments({ ...p, page: String(page), page_size: "200" });
        if (Number(next?.total) !== total || !next?.items?.length) throw new Error("环境列表已变化或读取不完整，请刷新重试");
        list.push(...next.items);
      }
      if (new Set(list.map((i) => i.instance_id)).size !== list.length || list.length !== total) throw new Error("环境列表已变化，请刷新重试");
      return { ...first, items: list };
    })()
      .then((d) => {
        if (stop) return;
        setItems(d?.items ?? []);
        setCustomerID(Number(d?.customer_id) || 0);
      })
      .catch((e: Error) => {
        if (stop) return;
        setItems([]);
        setError(e.message || "版本台账加载失败");
      })
      .finally(() => !stop && setLoading(false));
    return () => {
      stop = true;
    };
  }, [active, query, all, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { items, customerID, loading, error, reload };
}

const envName = (i: EDEnvironment) => [i.business_line, i.name || `环境 #${i.instance_id}`].filter(Boolean).join(" · ");

/* ---------- 具体环境（ED平台） ---------- */

export function EnvironmentField({
  active,
  customer,
  environment,
  fields,
  onChange,
  versioned = true,
  historical = false,
  locked = false,
  autoMatch = true,
  ariaLabel = "升级任务具体环境",
}: {
  active: boolean;
  customer: string;
  environment: string;
  fields: Record<string, string>;
  onChange: (fields: Record<string, string>) => void;
  versioned?: boolean;
  historical?: boolean;
  locked?: boolean;
  autoMatch?: boolean;
  ariaLabel?: string;
}) {
  const name = customer.trim();
  const params = useMemo(() => ({ customer: name, customer_exact: "1", environment }), [name, environment]);
  const data = useEnvironments(active && Boolean(name && environment), params, true);
  const refreshItems = useRef<EDEnvironment[] | null>(null);
  const items = useMemo(() => data.items.filter((i) => i.customer_name === name && i.environment === environment && !i.archived), [data.items, name, environment]);
  const selected = items.find((i) => String(i.instance_id) === fields.environment_instance_id);
  const bindingOutdated = Boolean(selected && fields.environment_revision !== String(selected.revision));
  const noInstances = !data.loading && !data.error && Boolean(name && environment) && !items.length;

  useEffect(() => {
    if (!active || data.loading || data.error || !name || !environment) return;
    // 刷新后要等新数据回来：重新读的第一下还是旧数据
    const refreshed = refreshItems.current !== null && refreshItems.current !== data.items;
    if (refreshed) refreshItems.current = null;
    if (selected) {
      // 恢复的草稿：已核实版本没变就悄悄续上；版本变了要人点「刷新环境」
      const sameVersion = selected.confirmed && selected.current_version_id > 0 && fields.current_version === selected.current_version;
      if (!versioned && fields.business_line !== (selected.business_line || "")) {
        onChange(bindEnvironment(fields, selected, true));
        return;
      }
      if (versioned && !historical && (!fields.current_version_origin || refreshed || (bindingOutdated && sameVersion))) onChange(bindEnvironment(fields, selected, !versioned));
      return;
    }
    if (historical && fields.environment_instance_id) return;
    if (!items.length) {
      if (fields.environment_binding_status === "pending" && !fields.environment_instance_id && Number(fields.customer_id || 0) === data.customerID) return;
      onChange({
        ...unbind(fields),
        current_version: fields.environment_instance_id && !historical ? "" : fields.current_version || "",
        environment_binding_status: "pending",
        current_version_origin: "manual",
        ...(data.customerID ? { customer_id: String(data.customerID) } : {}),
      });
      return;
    }
    if (autoMatch && items.length === 1) {
      onChange(bindEnvironment(fields, items[0], historical || !versioned));
      return;
    }
    if (fields.environment_instance_id || fields.environment_binding_status === "pending") onChange(unbind(fields, historical));
  }, [active, data.loading, data.error, data.customerID, data.items, name, environment, selected, items, fields, historical, autoMatch, onChange, bindingOutdated, versioned]);

  if (!active) return null;
  const required = autoMatch || Boolean(fields.environment_instance_id);
  return (
    <div className="et-envbox">
      {noInstances ? (
        <p className="dt-amber">
          该客户此类型尚未维护具体实例，本次先登记任务，后续需核对关联。{versioned ? "请手动选择当前版本和目标版本。" : "后续维护具体环境后再补关联。"}
        </p>
      ) : items.length === 1 && selected ? (
        <p>
          <strong>已匹配环境：</strong>
          {envName(selected)}
          <span className="et-envbox-note">该客户仅一套{environment}，已自动关联</span>
        </p>
      ) : (
        <label className="dt-field">
          <span>
            {items.length > 1
              ? `该客户有 ${items.length} 套${environment}，${locked ? "本次已绑定环境" : `请选择本次操作的环境${required ? " *" : "（可选）"}`}`
              : "操作的环境实例"}
          </span>
          <select
            aria-label={ariaLabel}
            required={required}
            value={selected?.instance_id || fields.environment_instance_id || ""}
            disabled={locked || data.loading || !name || !environment || Boolean(data.error)}
            onChange={(e) => {
              const item = items.find((i) => i.instance_id === Number(e.target.value));
              onChange(item ? bindEnvironment(fields, item, historical || !versioned) : unbind(fields));
            }}
          >
            <option value="">{data.loading ? "环境加载中…" : "请选择本次操作的环境实例"}</option>
            {!selected && fields.environment_instance_id && (
              <option value={fields.environment_instance_id} disabled>
                已绑定：{fields.environment_name || "历史环境"}（可从版本台账查看）
              </option>
            )}
            {items.map((i) => (
              <option key={i.instance_id} value={i.instance_id}>
                {envName(i)}
                {versioned ? ` · ${i.current_version || "未登记版本"}${i.confirmed ? "" : "（待核实）"}` : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      {versioned && selected?.confirmed && (
        <p>
          已核实当前版本：{selected.current_version || "未登记"}
          {!historical && (
            <>
              <span className="et-envbox-note">{!bindingOutdated && fields.current_version === selected.current_version ? "已默认带入" : "尚未同步到本任务"}</span>
              <button type="button" className="dt-link et-inline" onClick={() => onChange(bindEnvironment(fields, selected, !versioned))}>
                恢复台账版本
              </button>
            </>
          )}
        </p>
      )}
      {versioned && !historical && bindingOutdated && (
        <p role="alert" className="dt-amber">
          客户ED环境版本已更新，请点击“刷新环境”核对并带入最新当前版本；已填写的标题、目标版本和任务说明会保留。
        </p>
      )}
      {versioned && historical && (
        <p>{locked ? "已完成升级任务的环境及版本已锁定；如需更正请在版本历史中追加记录。" : "已完成升级会按目标版本同步到所选环境；早于当前确认版本的补录只保留历史。"}</p>
      )}
      {data.error && (
        <p role="alert" className="et-red">
          {data.error}
        </p>
      )}
      {versioned && selected && !selected.confirmed && !historical && (
        <p className="dt-amber">没有已核实的当前版本，请在下方选择；选择仅用于登记任务，成功执行并确认后才更新环境版本。</p>
      )}
      <div className="et-envbox-links">
        <a href="#customers" target="_blank" rel="noreferrer">
          维护客户环境
        </a>
        <a href={versionsURL(selected?.instance_id || fields.environment_instance_id)} target="_blank" rel="noreferrer">
          当前版本 / 历史
        </a>
        <button
          type="button"
          className="dt-link quiet"
          onClick={() => {
            refreshItems.current = data.items;
            data.reload();
          }}
        >
          刷新环境
        </button>
      </div>
    </div>
  );
}

/* ---------- 类型专属字段（版本升级的当前/目标版本从版本台账里选） ---------- */

export function TypeField({
  spec,
  value,
  onChange,
  ariaLabel,
  versions,
  retainedValue,
  historical = false,
  locked = false,
  customerID = 0,
}: {
  spec: TypeFieldSpec;
  value: string;
  onChange: (v: string) => void;
  ariaLabel?: string;
  versions?: VersionsState & { reload: () => void };
  retainedValue?: string;
  historical?: boolean;
  locked?: boolean;
  customerID?: number;
}) {
  const id = useId();
  if (versions && (spec.key === "current_version" || spec.key === "target_version")) {
    const current = spec.key === "current_version";
    const available = versions.items.filter(
      (v) =>
        (current || historical || v.enabled || v.version === retainedValue) &&
        (current || historical || !v.customer_ids?.length || v.customer_ids.includes(customerID)),
    );
    return (
      <>
        <input
          list={id}
          aria-label={ariaLabel || spec.label}
          required={spec.required}
          value={value}
          disabled={locked || versions.loading || Boolean(versions.error)}
          placeholder={versions.loading ? "版本加载中…" : `输入关键词搜索${spec.label}`}
          onChange={(e) => onChange(e.target.value)}
        />
        <datalist id={id}>
          {available.map((v) => (
            <option key={v.id} value={v.version}>
              {[v.enabled ? "" : "已停用", v.notes].filter(Boolean).join(" · ")}
            </option>
          ))}
        </datalist>
        {versions.error ? (
          <span role="alert" className="et-red">
            版本加载失败
            <button type="button" className="dt-link et-inline" onClick={versions.reload}>
              重试
            </button>
          </span>
        ) : !versions.loading && !available.length ? (
          <span className="dt-amber">暂无可选版本，请先登记</span>
        ) : null}
        <span className="et-field-links">
          <a href={versionsURL()} target="_blank" rel="noreferrer">
            登记 / 管理版本
          </a>
          <button type="button" className="dt-link quiet" disabled={versions.loading} onClick={versions.reload}>
            刷新版本列表
          </button>
        </span>
      </>
    );
  }
  return spec.type === "textarea" ? (
    <textarea aria-label={ariaLabel || spec.label} rows={2} value={value} placeholder={spec.placeholder} onChange={(e) => onChange(e.target.value)} />
  ) : (
    <input aria-label={ariaLabel || spec.label} type={spec.type} value={value} placeholder={spec.placeholder} onChange={(e) => onChange(e.target.value)} />
  );
}

/* ---------- 关联运维治理 ---------- */

function governanceScope(g: Governance, customer: string, environment: string) {
  const c = customer.trim(),
    env = environment.trim();
  if (!c || !g.targets?.length) return "unscoped";
  const hit = g.targets.filter((t) => t.kind === "common" || (t.customer_name === c && (!t.environment || !env || t.environment === env)));
  if (!hit.length) return "out_of_scope";
  if (hit.every((t) => t.excluded)) return "excluded";
  return "matched";
}

export function GovernancePicker({
  value,
  onChange,
  label = "关联运维治理（可选）",
  customerName = "",
  environment = "",
}: {
  value: number;
  onChange: (id: number) => void;
  label?: string;
  customerName?: string;
  environment?: string;
}) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Governance[]>([]);
  useEffect(() => {
    let stop = false;
    const t = setTimeout(() => {
      listGovernance(q.trim())
        .then((d) => !stop && setItems(d))
        .catch(() => !stop && setItems([]));
    }, 250);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [q]);
  useEffect(() => {
    if (!value || items.some((g) => g.id === value)) return;
    fetchGovernance(value)
      .then((g) => g?.id && setItems((prev) => (prev.some((x) => x.id === g.id) ? prev : [g, ...prev])))
      .catch(() => undefined);
  }, [items, value]);
  const sorted = useMemo(() => {
    const rank = (g: Governance) => {
      if (g.id === value) return 0;
      const s = governanceScope(g, customerName, environment);
      return 1 + (g.status === "completed" ? 10 : 0) + (s === "matched" ? 0 : s === "unscoped" ? 1 : s === "out_of_scope" ? 2 : 3);
    };
    return [...items].sort((a, b) => rank(a) - rank(b) || b.id - a.id);
  }, [items, value, customerName, environment]);
  const picked = value ? items.find((g) => g.id === value) || null : null;
  const scope = picked ? governanceScope(picked, customerName, environment) : "unscoped";
  const optionLabel = (g: Governance) => {
    const st = g.status ? GOVERNANCE_STATUS[g.status] || g.status : "";
    const s = governanceScope(g, customerName, environment);
    return `#${g.id} ${g.title}${st ? ` [${st}]` : ""}${g.owner ? ` · ${g.owner}` : ""}${s === "matched" ? " · 范围匹配" : s === "excluded" ? " · 已排除" : ""}`;
  };
  return (
    <div className="dt-field">
      <span>{label}</span>
      <div className="et-gov">
        <input type="text" value={q} aria-label={`${label}搜索`} placeholder="搜索治理标题、原因或措施" onChange={(e) => setQ(e.target.value)} />
        <select aria-label={label} value={value || ""} onChange={(e) => onChange(Number(e.target.value) || 0)}>
          <option value="">不关联运维治理</option>
          {sorted.map((g) => (
            <option key={g.id} value={g.id}>
              {optionLabel(g)}
            </option>
          ))}
        </select>
      </div>
      {picked && (
        <div className="et-gov-picked">
          <div>
            <strong>
              已选 #{picked.id} {picked.title}
            </strong>
            {picked.status && <span className={`et-gov-st ${picked.status}`}>{GOVERNANCE_STATUS[picked.status] || picked.status}</span>}
            {picked.owner && <span>负责人：{picked.owner}</span>}
            {scope === "matched" && <span className="et-ok">匹配当前客户执行范围</span>}
            {scope === "excluded" && <span className="dt-amber">提示：当前客户/环境在该治理范围中已标记不适用</span>}
            {scope === "out_of_scope" && <span className="dt-amber">提示：当前客户「{customerName}」不在该治理事项的初始执行范围中</span>}
          </div>
          <div>
            <a href={governanceURL(picked.id)} target="_blank" rel="noreferrer">
              查看治理
            </a>
            <button type="button" className="dt-link quiet" onClick={() => onChange(0)}>
              取消关联
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- 客户备注提醒 ---------- */

export function CustomerRemarkHint({ active, customerID, customerName, productType }: { active: boolean; customerID: number; customerName: string; productType: string }) {
  const product = productType === "ED平台" ? "数开平台" : productType === "有数BI" ? "有数BI" : "";
  if (!active || !customerID || !product) return null;
  return <RemarkBox key={`${customerID}:${product}`} customerID={customerID} customerName={customerName} product={product} />;
}
function RemarkBox({ customerID, customerName, product }: { customerID: number; customerName: string; product: string }) {
  const [remark, setRemark] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stop = false;
    setLoading(true);
    setError("");
    const t = setTimeout(() => {
      fetchCustomerRemark(customerID, product)
        .then((d) => {
          if (d?.customer_id !== customerID || d?.product_type !== product || typeof d?.remark !== "string") throw new Error("客户备注响应异常");
          if (!stop) setRemark(d.remark);
        })
        .catch(() => !stop && setError("客户备注加载失败，可重试查看"))
        .finally(() => !stop && setLoading(false));
    }, 250);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [customerID, product, retry]);
  if (!loading && !error && !remark.trim()) return null;
  return (
    <section aria-label="客户备注提醒" className="et-remark">
      <div className="et-remark-head">
        <Info size={14} aria-hidden="true" />
        {customerName} · {product}备注
      </div>
      {loading ? (
        <p role="status" className="dt-muted">
          正在读取客户备注…
        </p>
      ) : error ? (
        <p role="alert">
          {error}
          <button type="button" className="dt-link et-inline" onClick={() => setRetry((x) => x + 1)}>
            重试
          </button>
        </p>
      ) : (
        <p className="et-remark-text">{remark}</p>
      )}
    </section>
  );
}

/* ---------- 完成版本升级任务时的执行结果 ---------- */

export function UpgradeCompletionFields({ task, active, note, onChange }: { task: WorkTask; active: boolean; note: string; onChange: (c: EDVersionChange | undefined) => void }) {
  const bound = Number(task.type_fields?.environment_instance_id || 0);
  const params = useMemo(
    () => ({ customer: bound ? "" : task.customer_name, environment: task.environment || "", instance_id: String(bound), page_size: "200" }),
    [bound, task.customer_name, task.environment],
  );
  const envs = useEnvironments(active, params, false);
  const versions = useVersions(active);
  const [instance, setInstance] = useState(bound);
  const [result, setResult] = useState("");
  const [kind, setKind] = useState("upgrade");
  const [at, setAt] = useState("");
  useEffect(() => {
    if (!active) return;
    setInstance(bound);
    setResult("");
    setKind("upgrade");
    setAt(toDatetimeLocal(new Date().toISOString()));
  }, [active, task.id, bound]);
  const matching = useMemo(
    () => envs.items.filter((i) => (i.customer_name === task.customer_name || i.customer_id === Number(task.type_fields?.customer_id)) && i.environment === task.environment),
    [envs.items, task.customer_name, task.type_fields?.customer_id, task.environment],
  );
  useEffect(() => {
    if (active && !bound && instance === 0 && matching.length === 1) setInstance(matching[0].instance_id);
  }, [active, bound, instance, matching]);
  const selected = matching.find((i) => i.instance_id === instance);
  const target = versions.items.find((v) => v.version === task.type_fields?.target_version);
  const rawRevision = task.type_fields?.environment_revision ? Number(task.type_fields.environment_revision) : undefined;
  const revision = selected?.revision ?? (Number.isFinite(rawRevision) ? rawRevision : undefined);
  const selectedID = selected?.instance_id,
    targetID = target?.id;
  useEffect(() => {
    const time = new Date(at);
    if (!active || !selectedID || !targetID || !result || !Number.isFinite(time.getTime()) || envs.error || versions.error || envs.loading || versions.loading || revision === undefined) {
      onChange(undefined);
      return;
    }
    onChange({ instance_id: selectedID, expected_revision: revision, kind, result, to_version_id: targetID, effective_at: time.toISOString(), note });
  }, [active, selectedID, targetID, revision, kind, result, at, note, envs.error, versions.error, envs.loading, versions.loading, onChange]);
  return (
    <div className="et-envbox">
      <strong>升级执行结果 *</strong>
      <label className="dt-field">
        <span>具体环境</span>
        <select aria-label="完成升级具体环境" value={instance} disabled={bound > 0 || envs.loading} onChange={(e) => setInstance(Number(e.target.value))}>
          <option value={0}>请选择实际操作的环境</option>
          {matching.map((i) => (
            <option key={i.instance_id} value={i.instance_id}>
              {i.environment} · {i.name}
            </option>
          ))}
        </select>
      </label>
      <p>
        计划：{task.type_fields?.current_version || "未记录"} → {task.type_fields?.target_version || "未记录"}；台账当前：{selected?.current_version || "未加载"}
      </p>
      <div className="bc-grid">
        <label className="dt-field">
          <span>操作类型</span>
          <select aria-label="完成升级操作类型" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="upgrade">升级</option>
            <option value="rollback">回滚到计划目标版本</option>
          </select>
        </label>
        <label className="dt-field">
          <span>实际执行结果 *</span>
          <select aria-label="完成升级实际结果" value={result} onChange={(e) => setResult(e.target.value)}>
            <option value="">请选择实际结果</option>
            <option value="success">成功并确认生效</option>
            <option value="failed">失败 / 已回退原版本</option>
            <option value="cancelled">取消执行</option>
          </select>
        </label>
      </div>
      <label className="dt-field">
        <span>实际生效 / 执行时间 *</span>
        <input aria-label="完成升级实际时间" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
      </label>
      <p className="dt-foot-hint">成功后同步更新环境当前版本；失败或取消只记录结果。请在完成内容中填写确认依据。</p>
      {(envs.error || versions.error) && (
        <p role="alert" className="et-red">
          {envs.error || versions.error}
          <button
            type="button"
            className="dt-link et-inline"
            onClick={() => {
              envs.reload();
              versions.reload();
            }}
          >
            重试
          </button>
        </p>
      )}
    </div>
  );
}
