// License：一个环境当前在用的授权（编号、主授权状态、到期日、模块和服务期限、变更记录），以及粘贴原文导入
import { useEffect, useRef, useState } from "react";
import { fmtDateTime } from "../api";
import {
  LICENSE_LABEL,
  fetchLicenseCandidates,
  fetchLicenseHistory,
  importLicense,
  licenseDate,
  licenseLongTerm,
  licenseStatus,
  parseLicense,
  scopePeriod,
  type LicenseDecoded,
  type LicenseEvent,
  type LicenseRecord,
  type LicenseState,
  type LicenseStatus,
} from "./api";

export function LicenseChip({ status, longTerm }: { status: LicenseStatus; longTerm?: boolean }) {
  const cls = status === "valid" ? "ok" : status === "expired" || status === "invalid" ? "bad" : "warn";
  return <span className={`cu-lic ${cls}`}>{longTerm ? "长期授权" : LICENSE_LABEL[status]}</span>;
}

/** 环境卡片上的一行：编号、状态、到期日、没确认在用的提醒 */
export function LicenseLine({ state }: { state?: LicenseState }) {
  const r = state?.record;
  if (!r) return <span className="muted">未登记</span>;
  const st = licenseStatus(r);
  const scopes = r.services ?? [];
  const expired = scopes.filter((s) => s.status === "expired").length;
  const expiring = scopes.filter((s) => s.status === "expiring").length;
  return (
    <span className="cu-lic-line">
      <span className="cu-mono">{r.license_number || "编号未提供"}</span>
      <LicenseChip status={st} longTerm={licenseLongTerm(r)} />
      <span className="muted">{licenseLongTerm(r) ? "" : `到 ${licenseDate(r.expires_at)}`}</span>
      {!state?.confirmed && <span className="cu-flag warn">没确认在用</span>}
      {expired > 0 && <span className="cu-flag bad">{expired} 项服务已到期</span>}
      {!expired && expiring > 0 && <span className="cu-flag warn">{expiring} 项服务快到期</span>}
    </span>
  );
}

/** 展开看的详情：起止日期、节点、模块和服务期限、原文解析出来的明文、关联变更记录 */
export function LicenseDetails({ record: r, state, customerId, product, instanceId }: { record: LicenseRecord; state?: LicenseState; customerId: number; product: string; instanceId: number }) {
  const scopes = [...(r.modules ?? []), ...(r.services ?? [])];
  const [history, setHistory] = useState<LicenseEvent[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  useEffect(() => {
    if (!instanceId) return;
    fetchLicenseHistory(customerId, product, instanceId)
      .then((d) => setHistory(d?.items ?? []))
      .catch((e: Error) => setHistoryError(e.message));
  }, [customerId, product, instanceId]);
  const d = r.decoded;
  return (
    <div className="cu-lic-detail">
      <dl className="cu-kv">
        <dt>授权开始</dt>
        <dd>{licenseDate(r.starts_at)}</dd>
        <dt>授权到期</dt>
        <dd>{licenseDate(r.expires_at)}</dd>
        {r.node_size != null && (
          <>
            <dt>节点数</dt>
            <dd>{r.node_size}</dd>
          </>
        )}
        {r.core_size != null && (
          <>
            <dt>核数</dt>
            <dd>{r.core_size}</dd>
          </>
        )}
        {r.apply_type && (
          <>
            <dt>申请类型</dt>
            <dd>{r.apply_type}</dd>
          </>
        )}
        {r.project_name && (
          <>
            <dt>项目</dt>
            <dd>{r.project_name}</dd>
          </>
        )}
        {d?.machine_ids && (
          <>
            <dt>机器码</dt>
            <dd className="cu-mono cu-break">{d.machine_ids}</dd>
          </>
        )}
        {d?.owner && (
          <>
            <dt>申请人</dt>
            <dd>{d.owner}</dd>
          </>
        )}
        <dt>导入</dt>
        <dd>
          {licenseDate(r.imported_at)}
          {r.imported_by && ` · ${r.imported_by}`}
        </dd>
        {state?.confirmed && state.confirmed_at && (
          <>
            <dt>确认在用</dt>
            <dd>
              {licenseDate(state.confirmed_at)}
              {state.confirmed_by && ` · ${state.confirmed_by}`}
            </dd>
          </>
        )}
      </dl>
      {(r.invalid || (r.warnings ?? []).length > 0) && (
        <div className="tk-warn cu-lic-warn">
          {r.invalid && <p>授权数据需要核对。</p>}
          {(r.warnings ?? []).map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </div>
      )}
      <table className="cu-table">
        <thead>
          <tr>
            <th>模块 / 服务</th>
            <th>授权期限</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          {scopes.length ? (
            scopes.map((s, i) => (
              <tr key={`${s.kind}:${s.name}:${i}`}>
                <td>
                  {s.name}
                  <small className="muted"> {s.kind === "service" ? "服务" : "模块"}</small>
                </td>
                <td>
                  {scopePeriod(s, r)}
                  {s.warning && <small className="cu-warn-text"> {s.warning}</small>}
                </td>
                <td>{s.period_source === "unknown" ? <span className="muted">期限待核实</span> : <LicenseChip status={s.status} />}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={3} className="muted">
                没写模块或服务范围
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="cu-note muted">模块在主授权有效期内长期有效，不单独算到期；服务按各自登记的期限。</p>
      {instanceId > 0 && (
        <div className="cu-sub">
          <h5>关联变更</h5>
          {historyError && <p className="error">{historyError}</p>}
          {!history && !historyError && <p className="muted">加载中…</p>}
          {history && history.length === 0 && <p className="muted">还没有变更记录</p>}
          {history && history.length > 0 && (
            <ol className="tk-log">
              {history.map((e) => (
                <li key={e.id}>
                  <time>{fmtDateTime(e.recorded_at).slice(0, 10)}</time>
                  <span>
                    {e.operator} {e.action === "confirm" ? "确认在用" : e.action === "clear" ? "取消关联" : "更换为"}{" "}
                    <span className="cu-mono">{e.action === "clear" ? e.from_license_number : e.to_license_number || "未登记"}</span>
                    {e.action === "select" && e.from_license_number && <span className="muted">（原 {e.from_license_number}）</span>}
                    {e.note && <span className="muted"> · {e.note}</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

/** 编辑时选这个环境在用哪份 License（只列归属这个环境的），选了要勾确认 */
export function LicensePicker({
  customerId,
  product,
  instanceId,
  environmentType,
  current,
  selection,
  draft,
  onChange,
}: {
  customerId: number;
  product: string;
  instanceId: number;
  environmentType: string;
  current?: LicenseState;
  selection?: { record_id: number; confirmed: boolean };
  draft?: LicenseRecord;
  onChange: (sel: { record_id: number; confirmed: boolean }, record?: LicenseRecord) => void;
}) {
  const [items, setItems] = useState<LicenseRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setError(null);
    fetchLicenseCandidates(customerId, product, instanceId, environmentType, "")
      .then((d) =>
        setItems(
          (d?.items ?? []).filter(
            (r) =>
              r.customer_id === customerId &&
              r.product_type === product &&
              ((instanceId > 0 && r.instance_id === instanceId) || (!r.instance_id && r.environment_type === environmentType)),
          ),
        ),
      )
      .catch((e: Error) => setError(e.message));
  }, [customerId, product, instanceId, environmentType, retry]);
  const chosen = selection ? (selection.record_id ? (draft ?? (current?.record?.id === selection.record_id ? current.record : undefined)) : undefined) : (current?.record ?? undefined);
  const confirmed = selection?.confirmed ?? current?.confirmed ?? false;
  const options = [...(items ?? [])];
  if (chosen && !options.some((r) => r.id === chosen.id)) options.unshift(chosen);
  return (
    <div className="cu-lic-pick">
      <select
        value={chosen?.id ?? 0}
        disabled={!items && !error}
        onChange={(e) => {
          const id = Number(e.target.value);
          if (!id) return onChange({ record_id: 0, confirmed: false });
          const r = options.find((x) => x.id === id);
          if (r && !r.invalid) onChange({ record_id: id, confirmed: false }, r);
        }}
        aria-label="这个环境在用的 License"
      >
        <option value={0}>{items || error ? "暂不登记" : "正在读这个环境的 License…"}</option>
        {options.map((r) => (
          <option key={r.id} value={r.id} disabled={r.invalid}>
            {r.license_number || "编号未提供"} · {licenseDate(r.expires_at)} 到期{r.invalid ? " · 数据待核对" : ""}
            {r.id === current?.record?.id ? " · 现在关联的" : ""}
          </option>
        ))}
      </select>
      {error && (
        <p className="error cu-small">
          读 License 列表失败：{error}
          <button type="button" className="link" onClick={() => setRetry((n) => n + 1)}>
            重试
          </button>
        </p>
      )}
      {chosen && (
        <label className="cu-check">
          <input type="checkbox" checked={confirmed} disabled={chosen.invalid} onChange={(e) => onChange({ record_id: chosen.id, confirmed: e.target.checked }, chosen)} />
          已核对，这是这个环境当前在用的 License
        </label>
      )}
    </div>
  );
}

/** 拿到新的 License 原文：粘贴或选文件，先解析看一眼，再导入并设为这个环境在用的 */
export function ImportLicenseDialog({
  customerId,
  product,
  instanceId,
  environmentType,
  title,
  onClose,
  onDone,
}: {
  customerId: number;
  product: string;
  instanceId: number;
  environmentType: string;
  /** 「示例星河制造 · 数开平台 · 生产环境」 */
  title: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [decoded, setDecoded] = useState<LicenseDecoded | null>(null);
  const [busy, setBusy] = useState<"parse" | "import" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const run = <T,>(kind: "parse" | "import", p: Promise<T>, then: (v: T) => void) => {
    setBusy(kind);
    setErr(null);
    p.then(then)
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(null));
  };
  const fields: [string, string | undefined][] = decoded
    ? [
        ["License 编号", decoded.license_number],
        ["客户", decoded.customer_name],
        ["项目", decoded.project_name],
        ["环境", decoded.environment],
        ["生效时间", decoded.start_time],
        ["到期时间", decoded.expire_date],
        ["有效天数", decoded.effective_days],
        ["节点数", decoded.node_size],
        ["机器码", decoded.machine_ids],
        ["申请类型", decoded.apply_type],
        ["申请人", decoded.owner],
        ["备注", decoded.notes],
      ]
    : [];
  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog tk-dialog cu-import" role="dialog" aria-label="导入 License">
        <h3>导入 License</h3>
        <p className="muted pt-tip">{title}：解析没问题就存进 License 台账，并设为这个环境当前在用的。</p>
        <label className="pt-field">
          <span className="cu-field-head">
            License 原文
            <button type="button" className="link" onClick={() => file.current?.click()}>
              选文件
            </button>
          </span>
          <textarea
            rows={7}
            className="cu-mono"
            placeholder="粘贴 -----BEGIN PGP MESSAGE----- 到 -----END PGP MESSAGE----- 的全文"
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              setDecoded(null);
            }}
          />
        </label>
        <input
          ref={file}
          type="file"
          accept=".txt,.pgp,.license,text/plain"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            f.text()
              .then((t) => {
                setContent(t);
                setFileName(f.name);
                setDecoded(null);
                setErr(null);
              })
              .catch(() => setErr("读不了这个文件，请直接粘贴内容"));
          }}
        />
        {fileName && <p className="muted cu-small">文件：{fileName}</p>}
        {err && <p className="error pt-form-err">{err}</p>}
        {decoded && (
          <div className="cu-decoded">
            <dl className="cu-kv">
              {fields
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="cu-kv-row">
                    <dt>{k}</dt>
                    <dd className={k === "机器码" ? "cu-mono cu-break" : ""}>{v}</dd>
                  </div>
                ))}
            </dl>
            {(decoded.modules ?? []).length > 0 && (
              <table className="cu-table">
                <thead>
                  <tr>
                    <th>模块</th>
                    <th>生效时间</th>
                    <th>有效天数</th>
                    <th>授权规格</th>
                  </tr>
                </thead>
                <tbody>
                  {decoded.modules!.map((m, i) => (
                    <tr key={`${m.module}:${i}`}>
                      <td>{m.module || "—"}</td>
                      <td>{m.start_time || "—"}</td>
                      <td>{m.effective_days || "—"}</td>
                      <td>{m.auth_spec || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        <div className="dialog-actions">
          <button className="tk-btn" disabled={!!busy} onClick={onClose}>
            取消
          </button>
          {!decoded ? (
            <button className="tk-btn primary" disabled={!content.trim() || !!busy} onClick={() => run("parse", parseLicense(content), setDecoded)}>
              {busy === "parse" ? "解析中…" : "解析看看"}
            </button>
          ) : (
            <button
              className="tk-btn primary"
              disabled={!!busy}
              onClick={() =>
                run(
                  "import",
                  importLicense({ customer_id: customerId, product_type: product, instance_id: instanceId, environment_type: environmentType, content, file_name: fileName }),
                  onDone,
                )
              }
            >
              {busy === "import" ? "导入中…" : "导入并设为在用"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
