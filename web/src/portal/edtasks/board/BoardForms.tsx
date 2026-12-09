// 平台缺陷、公共信息的表单：登记 / 编辑记录、追加客户案例、关联已有记录、问题截图。字段、必填、校验照旧系统
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import Modal from "../../duty/Modal";
import { fetchPeople, rolesOf, type PortalPerson, type PortalUser } from "../../api";
import { fetchTags } from "../../customers/api";
import { useVersions } from "../fields";
import {
  CASE_ENVIRONMENTS,
  CATEGORIES,
  COMMON_MODULES,
  KIND_LABEL,
  KIND_STATUSES,
  SCREENSHOT_LIMIT,
  SOURCE_LABELS,
  STATUSES,
  addCase,
  beijingDate,
  clipboardImages,
  listSources,
  prepareScreenshot,
  safeDocumentURL,
  saveRecord,
  splitValues,
  type BoardKind,
  type BoardRecord,
  type BoardSource,
  type Screenshot,
} from "./api";

const Field = ({ label, children, className = "" }: { label: ReactNode; children: ReactNode; className?: string }) => (
  <label className={`dt-field ${className}`}>
    <span>{label}</span>
    {children}
  </label>
);
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

/* ---------- 截图 ---------- */

export function Screenshots({ images, onRemove, disabled = false }: { images: Screenshot[]; onRemove?: (index: number) => void; disabled?: boolean }) {
  const [preview, setPreview] = useState<Screenshot | null>(null);
  if (!images.length) return null;
  return (
    <>
      <div className="tb-shots" aria-label="问题截图">
        {images.map((image, index) => (
          <div key={index} className="tb-shot">
            <button type="button" aria-label={`放大截图 ${index + 1}`} onClick={() => setPreview(image)}>
              <img src={image.data_url} alt={`问题截图 ${index + 1}`} />
            </button>
            <div className="tb-shot-foot">
              <span title={image.name}>{image.name}</span>
              {onRemove && (
                <button type="button" disabled={disabled} aria-label={`移除截图 ${index + 1}`} className="dt-link red" onClick={() => onRemove(index)}>
                  移除
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {preview && (
        <Modal title="问题截图" size="5xl" onClose={() => setPreview(null)}>
          <img src={preview.data_url} alt={preview.name} className="tb-shot-big" />
        </Modal>
      )}
    </>
  );
}

function ScreenshotInput({
  images,
  onChange,
  onProcessing,
  disabled,
  children,
}: {
  images: Screenshot[];
  onChange: (images: Screenshot[]) => void;
  onProcessing: (value: boolean) => void;
  disabled: boolean;
  children: ReactNode;
}) {
  const [error, setError] = useState("");
  const [processing, setProcessing] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const add = async (files: File[]) => {
    if (disabled || lock.current || !files.length) return;
    setError("");
    if (images.length + files.length > SCREENSHOT_LIMIT) {
      setError("问题截图最多4张，请先移除不需要的图片");
      return;
    }
    lock.current = true;
    setProcessing(true);
    onProcessing(true);
    try {
      const next: Screenshot[] = [];
      for (const file of files) next.push(await prepareScreenshot(file));
      if (mounted.current) onChange([...images, ...next]);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "截图读取失败，请重试");
    } finally {
      lock.current = false;
      if (mounted.current) {
        setProcessing(false);
        onProcessing(false);
      }
    }
  };
  return (
    <div
      onPaste={(event) => {
        const files = clipboardImages(event.clipboardData);
        // 粘贴普通文字照常进文本框
        if (files.length) {
          event.preventDefault();
          void add(files);
        }
      }}
    >
      {children}
      <div className="tb-shot-tools">
        <button type="button" className="tk-btn" disabled={disabled || processing || images.length >= SCREENSHOT_LIMIT} onClick={() => input.current?.click()}>
          添加截图
        </button>
        <input
          ref={input}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp"
          aria-label="选择问题截图"
          hidden
          disabled={disabled || processing}
          onChange={(event) => {
            const files = Array.from(event.target.files || []);
            event.target.value = "";
            void add(files);
          }}
        />
        <span className="dt-foot-hint" role="status">
          {processing ? "正在处理截图…" : `在描述框中 Ctrl+V 粘贴截图 · ${images.length}/4 张 · 大图自动压缩`}
        </span>
      </div>
      {error && (
        <p role="alert" className="dt-err tb-gap">
          {error}
        </p>
      )}
      <Screenshots
        images={images}
        disabled={disabled || processing}
        onRemove={(index) => {
          onChange(images.filter((_, i) => i !== index));
          setError("");
        }}
      />
    </div>
  );
}

/* ---------- 版本（可多个，可填登记外的完整版本号） ---------- */

function VersionsInput({
  value,
  onChange,
  ariaLabel,
  required = false,
  versions,
  placeholder = "完整版本号，多个版本用逗号分隔",
}: {
  value: string;
  onChange: (v: string) => void;
  ariaLabel: string;
  required?: boolean;
  versions: string[];
  placeholder?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const selected = splitValues(value);
  const known = useMemo(() => new Set(versions), [versions]);
  const commit = (raw: string) => {
    const next = splitValues([...selected, ...splitValues(raw)].join("，"));
    onChange(next.join("，"));
    setDraft("");
  };
  return (
    <div className="tb-multi">
      {selected.length > 0 && (
        <div className="tb-chips">
          {selected.map((v) => (
            <span key={v} className="tb-chip mono">
              {v}
              <button type="button" aria-label={`移除版本 ${v}`} onClick={() => onChange(selected.filter((x) => x !== v).join("，"))}>
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        list={id}
        aria-label={ariaLabel}
        required={required && !selected.length}
        value={draft}
        placeholder={selected.length ? "继续添加版本" : placeholder}
        onChange={(e) => {
          const v = e.target.value;
          // 从候选里点选的版本直接加上
          if (known.has(v.trim())) commit(v);
          else setDraft(v);
        }}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === "," || e.key === "，") && !e.nativeEvent.isComposing && draft.trim()) {
            e.preventDefault();
            commit(draft);
          } else if (e.key === "Backspace" && !draft && selected.length) {
            onChange(selected.slice(0, -1).join("，"));
          }
        }}
        onBlur={() => draft.trim() && commit(draft)}
      />
      <datalist id={id}>
        {versions
          .filter((v) => !selected.includes(v))
          .map((v) => (
            <option key={v} value={v} />
          ))}
      </datalist>
    </div>
  );
}

/* ---------- 关联已有记录 ---------- */

export function SourcePicker({
  value,
  onChange,
  allowed = ["task", "incident", "defect", "governance"],
}: {
  value: BoardSource[];
  onChange: (v: BoardSource[]) => void;
  allowed?: string[];
}) {
  const [kind, setKind] = useState(allowed[0]);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<BoardSource[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let stop = false;
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      listSources(kind, q)
        .then((d) => !stop && setItems(d))
        .catch((e: Error) => !stop && setError(e.message))
        .finally(() => !stop && setLoading(false));
    }, 200);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [kind, q]);
  return (
    <div className="tb-picker">
      {value.length > 0 && (
        <div className="tb-chips">
          {value.map((s) => (
            <span key={`${s.kind}:${s.id}`} className="tb-chip">
              <span className="tb-chip-text">
                {SOURCE_LABELS[s.kind]} #{s.id} · {s.title}
              </span>
              <button type="button" aria-label={`移除关联 ${s.title}`} onClick={() => onChange(value.filter((x) => x.kind !== s.kind || x.id !== s.id))}>
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="tb-picker-row">
        <select aria-label="关联来源类型" value={kind} onChange={(e) => setKind(e.target.value)}>
          {allowed.map((k) => (
            <option key={k} value={k}>
              {SOURCE_LABELS[k]}
            </option>
          ))}
        </select>
        <input type="search" aria-label="搜索关联记录" placeholder="按标题或客户查找已有记录" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {error ? (
        <p role="alert" className="dt-err">
          {error}
        </p>
      ) : (
        <div className="tb-picker-list">
          {loading ? (
            <p className="tb-picker-empty">正在查找…</p>
          ) : items.length ? (
            items.map((s) => {
              const added = value.some((x) => x.kind === s.kind && x.id === s.id);
              return (
                <button key={`${s.kind}:${s.id}`} type="button" disabled={added} onClick={() => onChange([...value, s])}>
                  <span className="tb-picker-main">
                    <strong>{s.title}</strong>
                    <span className="tb-picker-meta">
                      <span className="mono">#{s.id}</span>
                      {s.customer && <span>{s.customer}</span>}
                      {s.environment && <span>{s.environment}</span>}
                      {s.version && <span className="mono">{s.version}</span>}
                    </span>
                  </span>
                  <span className="tb-picker-act">{added ? "已关联" : "选择"}</span>
                </button>
              );
            })
          ) : (
            <p className="tb-picker-empty">没有匹配记录，试试其他关键词</p>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- 登记 / 编辑记录 ---------- */

const isOwnerCandidate = (p: PortalPerson) =>
  p.status !== "pending" &&
  p.status !== "disabled" &&
  p.status !== "rejected" &&
  !rolesOf(p).includes("readonly") &&
  ((p.org_group || "").trim() === "运维组" || rolesOf(p).some((r) => ["super_admin", "ops_admin", "task_center_admin"].includes(r)));

export function RecordForm({
  kind,
  me,
  record,
  initialSource,
  onClose,
  onSaved,
}: {
  kind: BoardKind;
  me: PortalUser;
  record?: BoardRecord | null;
  initialSource?: BoardSource | null;
  onClose: () => void;
  onSaved: (record: BoardRecord, message: string, isWarning?: boolean) => void;
}) {
  const versions = useVersions(true);
  const versionNames = useMemo(() => versions.items.map((v) => v.version), [versions.items]);
  const [requestKey] = useState(newKey);
  const [screenshots, setScreenshots] = useState<Screenshot[]>(record?.screenshots || []);
  const [imageProcessing, setImageProcessing] = useState(false);
  const [title, setTitle] = useState(record?.title || initialSource?.title || "");
  const [doc, setDoc] = useState(record?.document_url || initialSource?.document_url || "");
  const [summary, setSummary] = useState(record?.summary || "");
  const [category, setCategory] = useState(record?.category || initialSource?.suggested_category || "solution");
  const [status, setStatus] = useState(
    record?.status || (kind === "defect" ? "pending" : initialSource?.suggested_status || (initialSource ? "evolving" : "published")),
  );
  const [observed, setObserved] = useState(record?.versions?.join("，") || initialSource?.version || "");
  const [affected, setAffected] = useState(record?.affected_versions?.join("，") || "");
  const [fixed, setFixed] = useState(record?.fixed_versions?.join("，") || "");
  const [tags, setTags] = useState(record?.tags?.join("，") || "");
  const [moduleDraft, setModuleDraft] = useState("");
  const [owner, setOwner] = useState(record?.owner_id || me.id || 0);
  const [people, setPeople] = useState<PortalPerson[]>([]);
  const [peopleError, setPeopleError] = useState("");
  const [sources, setSources] = useState<BoardSource[]>(record?.sources || (initialSource ? [initialSource] : []));
  const [workaround, setWorkaround] = useState(record?.workaround_url || "");
  const [tracker, setTracker] = useState(record?.tracker_url || "");
  const [closeReason, setCloseReason] = useState(record?.close_reason || "not_defect");
  const [duplicate, setDuplicate] = useState(record?.duplicate_id || 0);
  const [pinned, setPinned] = useState(record?.pinned || false);
  const [expires, setExpires] = useState(record?.expires_at ? beijingDate(record.expires_at) : "");
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedModules = splitValues(tags);
  const moduleValues = () => splitValues([tags, moduleDraft].join("，"));

  useEffect(() => {
    let stop = false;
    fetchPeople()
      .then((list) => !stop && setPeople(list.filter(isOwnerCandidate)))
      .catch(() => !stop && setPeopleError("人员加载失败，保留当前负责人"));
    return () => {
      stop = true;
    };
  }, []);
  const ownerOptions = useMemo(() => {
    const list = owner && !people.some((p) => p.id === owner) ? [{ id: owner, name: record?.owner || me.name || "当前用户", org_group: me.org_group || "" }, ...people] : people;
    const groups = new Map<string, { id: number; name: string }[]>();
    for (const p of list) {
      const g = (p.org_group || "").trim() || "其他";
      groups.set(g, [...(groups.get(g) ?? []), p]);
    }
    return [...groups.entries()];
  }, [people, owner, record?.owner, me.name, me.org_group]);

  const validateModules = (values: string[]) => {
    if (values.length > 20 || values.some((v) => [...v].length > 128 || /[\x00-\x1f\x7f-\x9f]/.test(v))) {
      setError("服务模块最多20个，每个最多128字，请勿包含控制字符");
      return false;
    }
    return true;
  };
  const addModules = () => {
    const values = moduleValues();
    if (!validateModules(values)) return;
    setTags(values.join("，"));
    setModuleDraft("");
  };
  const changeSources = (next: BoardSource[]) => {
    const added = next.find((s) => !sources.some((x) => x.kind === s.kind && x.id === s.id));
    setSources(next);
    if (added) {
      if (!title) setTitle(added.title);
      if (!doc) setDoc(added.document_url);
      if (!observed) setObserved(added.version);
    }
  };

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || imageProcessing) return;
    setError("");
    if (!title.trim()) return setError("请填写标题");
    if (((kind === "info" && category !== "notice") || doc.trim()) && !safeDocumentURL(doc.trim())) return setError("请填写有效的 http/https 文档链接");
    if (kind === "defect" && (!summary.trim() || [...summary.trim()].length > 5000)) return setError("请描述具体问题现象（最多5000字）");
    const savedTags = kind === "defect" ? moduleValues() : splitValues(tags);
    if (kind === "defect" && !validateModules(savedTags)) return;
    if (kind === "defect" && !splitValues(observed).length) return setError("请填写发现版本");
    if (kind === "defect" && status === "fixed" && !splitValues(fixed).length) return setError("标记已修复时，请填写已验证的修复版本");
    if (kind === "info" && category === "notice" && !doc.trim() && !summary.trim()) return setError("请填写一句说明或文档链接");
    setBusy(true);
    try {
      const data = await saveRecord(record?.id || 0, {
        kind,
        revision: record?.revision || 0,
        title: title.trim(),
        document_url: doc.trim(),
        summary: summary.trim(),
        screenshots: kind === "defect" ? screenshots : undefined,
        category: kind === "defect" ? "defect" : category,
        status,
        versions: splitValues(observed),
        affected_versions: splitValues(affected),
        fixed_versions: splitValues(fixed),
        tags: savedTags,
        owner_id: owner,
        sources,
        workaround_url: workaround,
        tracker_url: tracker,
        close_reason: closeReason,
        duplicate_id: duplicate,
        pinned,
        expires_at: expires ? new Date(`${expires}T23:59:59+08:00`).toISOString() : null,
        notify,
        request_key: requestKey,
      });
      onSaved(
        data.record,
        data.warning || (data.existing ? "该来源已登记，已打开现有记录" : notify ? `已保存，已向 ${data.notification_count ?? 0} 位运维成员发送提醒` : "已保存"),
        Boolean(data.warning),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败，填写内容已保留");
    } finally {
      setBusy(false);
    }
  };

  const versionField = (label: string, value: string, set: (s: string) => void, required = false, className = "") => (
    <div className={`dt-field ${className}`}>
      <span>
        {label}
        {required ? " *" : ""}
      </span>
      <VersionsInput ariaLabel={label} value={value} onChange={set} required={required} versions={versionNames} />
    </div>
  );
  const locked = busy || imageProcessing;

  return (
    <Modal
      title={`${record ? "编辑" : "登记"}${KIND_LABEL[kind]}`}
      description={kind === "defect" ? "描述具体问题现象，标记发现版本与涉及模块；文档可稍后补充。" : "分享可复用的方案和团队须知，保留文档原链接。"}
      size="3xl"
      busy={locked}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={locked} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={locked} onClick={() => void save()}>
            {busy ? "保存中…" : imageProcessing ? "处理截图中…" : "保存记录"}
          </button>
        </>
      }
    >
      <form className="tb-form" onSubmit={save}>
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
        <Field label={`${kind === "defect" ? "问题标题" : "信息标题"} *`}>
          <input
            autoFocus
            aria-label="标题"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === "defect" ? "例如：指定版本执行导出时出现异常" : "例如：查询服务异常排查与恢复方案"}
          />
        </Field>
        {kind === "defect" && (
          <>
            <ScreenshotInput images={screenshots} onChange={setScreenshots} onProcessing={setImageProcessing} disabled={busy}>
              <Field label="具体问题现象 *">
                <textarea
                  aria-label="具体问题现象"
                  rows={4}
                  maxLength={5000}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="描述什么操作或场景下出现了什么问题、报错信息及影响。例如：执行数据导出时提示超时，无法下载结果文件。"
                />
                <span className="dt-foot-hint">填写问题现象即可，完整排查过程和方案可附文档。</span>
              </Field>
            </ScreenshotInput>
            <fieldset className="tb-fieldset">
              <legend>涉及服务模块（可多选）</legend>
              {selectedModules.length > 0 && (
                <div className="tb-chips">
                  {selectedModules.map((name) => (
                    <button
                      key={name}
                      type="button"
                      aria-label={`移除模块 ${name}`}
                      className="tb-chip accent"
                      onClick={() => setTags(selectedModules.filter((v) => v !== name).join("，"))}
                    >
                      {name}
                      <X size={12} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              )}
              <div className="tb-inline">
                <input
                  aria-label="添加服务模块"
                  value={moduleDraft}
                  onChange={(e) => setModuleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      addModules();
                    }
                  }}
                  placeholder="输入模块名称，多个用逗号分隔"
                />
                <button type="button" className="tk-btn" disabled={!moduleDraft.trim()} onClick={addModules}>
                  添加
                </button>
              </div>
              <div className="tb-common">
                <span>常用：</span>
                {COMMON_MODULES.map((name) => {
                  const on = selectedModules.includes(name);
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={on}
                      className={on ? "on" : ""}
                      onClick={() => {
                        const next = on ? selectedModules.filter((v) => v !== name) : [...selectedModules, name];
                        if (validateModules(next)) setTags(next.join("，"));
                      }}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          </>
        )}
        <div className="tb-doc-box">
          <Field label={`POPO / 文档链接 ${kind === "info" && category !== "notice" ? "*" : "（可选）"}`}>
            <input type="url" aria-label="文档链接" value={doc} onChange={(e) => setDoc(e.target.value)} placeholder="https://…" />
          </Field>
          <p className="dt-foot-hint">
            {kind === "defect" ? "可补充 POPO 文档中的排查过程、截图或处理方案，暂时没有文档也可登记。" : "详细内容在原文档中维护，无需在这里重复填写。"}
          </p>
        </div>
        {versions.error && <p className="dt-amber dt-small">版本目录暂不可用，可填写完整版本号。</p>}
        <div className="tb-grid2">
          {kind === "defect" ? (
            versionField("发现版本", observed, setObserved, true)
          ) : (
            <Field label="信息分类">
              <select aria-label="信息分类" value={category} onChange={(e) => setCategory(e.target.value)}>
                {Object.entries(CATEGORIES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="状态">
            <select aria-label="状态" value={status} onChange={(e) => setStatus(e.target.value)}>
              {KIND_STATUSES[kind].map((k) => (
                <option key={k} value={k}>
                  {STATUSES[k]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {kind === "defect" && status === "fixed" && versionField("已验证修复版本", fixed, setFixed, true)}
        {kind === "defect" && status === "closed" && (
          <div className="tb-sub-box">
            <Field label="关闭原因">
              <select aria-label="关闭原因" value={closeReason} onChange={(e) => setCloseReason(e.target.value)}>
                <option value="not_defect">确认非平台缺陷</option>
                <option value="duplicate">与已有缺陷重复</option>
              </select>
            </Field>
            {closeReason === "duplicate" && (
              <>
                <p className="dt-foot-hint">选择保留的缺陷{duplicate ? `（当前 #${duplicate}）` : ""}</p>
                <SourcePicker value={[]} allowed={["defect"]} onChange={(v) => setDuplicate(v[v.length - 1]?.id || 0)} />
              </>
            )}
          </div>
        )}
        {kind === "info" && category === "notice" && (
          <Field label={`一句说明${!doc ? " *" : ""}`}>
            <textarea
              aria-label="须知说明"
              rows={2}
              maxLength={1000}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="简短说明需要团队关注的事项；详细内容放在文档中"
            />
          </Field>
        )}
        <details className="tb-fold" open={(kind === "info" && pinned) || undefined}>
          <summary>适用范围与更多信息（可选）</summary>
          <div className="tb-fold-body">
            {kind === "defect" ? (
              <>
                {versionField("已确认受影响版本", affected, setAffected)}
                <p className="dt-foot-hint">仅登记已有证据确认的版本，未登记的版本不代表不受影响。</p>
                {status !== "fixed" && versionField("已验证修复版本", fixed, setFixed)}
                <div className="tb-grid2">
                  <Field label="临时规避方案链接">
                    <input type="url" value={workaround} onChange={(e) => setWorkaround(e.target.value)} placeholder="https://…" />
                  </Field>
                  <Field label="研发问题单链接">
                    <input type="url" value={tracker} onChange={(e) => setTracker(e.target.value)} placeholder="https://…" />
                  </Field>
                </div>
              </>
            ) : (
              versionField("适用版本", observed, setObserved)
            )}
            <div className="tb-grid2">
              {kind === "info" && (
                <Field label="组件 / 标签">
                  <input aria-label="组件标签" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="如 HDFS，导出，升级" />
                </Field>
              )}
              <Field label="维护负责人">
                <select aria-label="维护负责人" value={owner || ""} onChange={(e) => setOwner(Number(e.target.value) || 0)}>
                  <option value="">请选择维护负责人</option>
                  {ownerOptions.map(([group, list]) => (
                    <optgroup key={group} label={group}>
                      {list.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {peopleError && <span className="dt-amber dt-small">{peopleError}</span>}
              </Field>
            </div>
            {kind === "info" && (
              <div className="tb-grid2 tb-pin-row">
                <label className="dt-check">
                  <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
                  置顶展示
                </label>
                <Field label="有效期至">
                  <input type="date" aria-label="有效期至" value={expires} onChange={(e) => setExpires(e.target.value)} />
                  <span className="dt-foot-hint">到期退出置顶，保留历史记录；留空长期有效。</span>
                </Field>
              </div>
            )}
          </div>
        </details>
        <details className="tb-fold">
          <summary>关联已有记录{sources.length ? `（${sources.length}）` : "（可选）"}</summary>
          <div className="tb-fold-body">
            <SourcePicker value={sources} onChange={changeSources} />
          </div>
        </details>
        <label className="tb-notify">
          <span className="dt-check">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            保存后通知运维组
          </span>
          <span className="dt-foot-hint">仅站内提醒</span>
        </label>
      </form>
    </Modal>
  );
}

/* ---------- 追加客户案例 ---------- */

export function CaseForm({ record, onClose, onSaved }: { record: BoardRecord; onClose: () => void; onSaved: (v: BoardRecord) => void }) {
  const versions = useVersions(true);
  const listId = useId();
  const versionListId = useId();
  const [key] = useState(newKey);
  const [customers, setCustomers] = useState<string[]>([]);
  const [customersError, setCustomersError] = useState("");
  const [customer, setCustomer] = useState("");
  const [environment, setEnvironment] = useState("生产环境");
  const [version, setVersion] = useState(record.versions.length === 1 ? record.versions[0] : "");
  const [date, setDate] = useState(beijingDate());
  const [doc, setDoc] = useState("");
  const [source, setSource] = useState<BoardSource[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const loadCustomers = () => {
    setCustomersError("");
    fetchTags(true)
      .then((tags) => setCustomers([...new Set(tags.map((t) => (t.name || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"))))
      .catch(() => setCustomersError("客户候选加载失败"));
  };
  useEffect(loadCustomers, []);
  const choose = (next: BoardSource[]) => {
    const last = next[next.length - 1];
    setSource(last ? [last] : []);
    if (last) {
      setCustomer(last.customer);
      setEnvironment(last.environment || "生产环境");
      if (last.version) setVersion(last.version);
      setDoc(last.document_url);
    }
  };
  const save = async () => {
    if (busy) return;
    const occurredOn = date.trim();
    if (!customer.trim()) return setError("请选择客户");
    if (!version.trim()) return setError("请填写发生版本");
    if (!occurredOn) return setError("请选择发生日期");
    if (doc.trim() && !safeDocumentURL(doc.trim())) return setError("请填写有效的 http/https 文档链接");
    setBusy(true);
    setError("");
    try {
      const v = await addCase(record.id, {
        revision: record.revision,
        case: { key, customer: customer.trim(), environment, version: version.trim(), occurred_on: occurredOn, document_url: doc.trim(), source: source[0] },
      });
      onSaved(v);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };
  const fromSource = source[0];
  return (
    <Modal
      title="追加客户案例"
      description={record.title}
      size="2xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? "保存中…" : "保存案例"}
          </button>
        </>
      }
    >
      <div className="tb-form">
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
        <div className="tb-grid2">
          <Field label="客户 *">
            <input list={listId} aria-label="案例客户" value={customer} readOnly={Boolean(fromSource?.customer)} placeholder="搜索或选择客户" onChange={(e) => setCustomer(e.target.value)} />
            <datalist id={listId}>
              {customers.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            {fromSource?.customer && <span className="dt-foot-hint">已从来源带入，移除关联后可重新选择。</span>}
            {customersError && (
              <span role="alert" className="et-red">
                {customersError}
                <button type="button" className="dt-link et-inline" onClick={loadCustomers}>
                  重试
                </button>
              </span>
            )}
          </Field>
          <Field label="环境 *">
            <select aria-label="案例环境" value={environment} disabled={Boolean(fromSource?.environment)} onChange={(e) => setEnvironment(e.target.value)}>
              {[...new Set([environment, ...CASE_ENVIRONMENTS])].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Field>
          <Field label="发生版本 *">
            <input list={versionListId} aria-label="案例版本" value={version} placeholder="搜索或选择发生版本" onChange={(e) => setVersion(e.target.value)} />
            <datalist id={versionListId}>
              {versions.items.map((v) => (
                <option key={v.id} value={v.version} />
              ))}
            </datalist>
          </Field>
          <Field label="发生日期 *">
            <input type="date" aria-label="案例发生日期" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Field label="案例文档链接（可选）">
          <input type="url" aria-label="案例文档" value={doc} onChange={(e) => setDoc(e.target.value)} placeholder="https://…" />
        </Field>
        <p className="dt-foot-hint">保留本次发生时的版本；后续升级不改变此记录。</p>
        <details className="tb-fold">
          <summary>从已有任务 / 故障带入（可选）</summary>
          <div className="tb-fold-body">
            <SourcePicker value={source} onChange={choose} allowed={["task", "incident"]} />
          </div>
        </details>
      </div>
    </Modal>
  );
}
