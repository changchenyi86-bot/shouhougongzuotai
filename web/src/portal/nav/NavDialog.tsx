// 新增、修改导航入口（旧系统管理员）：名称、分类、网址、用途、图标、启用，外加真实页面截图
import { useEffect, useState } from "react";
import { deleteNavLink, deletePreview, NAV_TYPES, PREVIEW_MAX, previewSrc, saveNavLink, uploadPreview, type NavDraft, type NavLink } from "./api";

interface Props {
  link: NavLink | null;
  /** 新增时默认放进的分类 */
  category: string;
  categories: string[];
  notify: (text: string) => void;
  onClose: () => void;
  onSaved: () => void;
}

export default function NavDialog({ link, category, categories, notify, onClose, onSaved }: Props) {
  const [d, setD] = useState<NavDraft>(() => ({
    name: link?.name ?? "",
    url: link?.url ?? "",
    category: link?.category ?? category,
    description: link?.description ?? "",
    resource_type: link?.resource_type ?? "",
    is_active: link?.is_active ?? true,
  }));
  const [shot, setShot] = useState<File | null>(null);
  const [shotUrl, setShotUrl] = useState<string | null>(null);
  const [dropOld, setDropOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof NavDraft>(k: K, v: NavDraft[K]) => setD((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!shot) return setShotUrl(null);
    const u = URL.createObjectURL(shot);
    setShotUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [shot]);

  const pickShot = (f: File | null | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpeg)$/.test(f.type)) return setErr("截图只能是 PNG 或 JPEG");
    if (f.size > PREVIEW_MAX) return setErr("截图不能超过 4MB");
    setErr(null);
    setShot(f);
    setDropOld(false);
  };

  // 网址改了，旧截图在旧系统里自动作废
  const urlChanged = !!link && d.url.trim() !== link.url;
  const oldSrc = link && !urlChanged && !dropOld ? previewSrc(link) : "";

  const submit = async () => {
    const body = { ...d, name: d.name.trim(), url: d.url.trim(), category: d.category.trim(), description: d.description.trim() };
    if (!body.name || !body.url || !body.category) return setErr("名称、分类、网址都要填");
    if (!/^https?:\/\//.test(body.url)) return setErr("网址要以 http:// 或 https:// 开头");
    setBusy(true);
    setErr(null);
    try {
      const saved = await saveNavLink(link?.id ?? null, body);
      const id = saved?.id ?? link?.id;
      if (id && shot) {
        await uploadPreview(id, body.url, shot).catch((e: Error) => {
          throw new Error(`入口已保存，截图没传上：${e.message}`);
        });
      } else if (id && dropOld && link?.preview_url) {
        await deletePreview(id).catch((e: Error) => {
          throw new Error(`入口已保存，截图没删掉：${e.message}`);
        });
      }
      notify(link ? "入口已更新" : "入口已新增");
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const remove = () => {
    if (!link || !window.confirm(`删除入口「${link.name}」？大家的导航里都会消失，不能恢复。只是暂时不用的话，取消勾选「启用」就行。`)) return;
    setBusy(true);
    deleteNavLink(link.id)
      .then(() => {
        notify("入口已删除");
        onSaved();
      })
      .catch((e: Error) => {
        setErr(e.message);
        setBusy(false);
      });
  };

  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div
        className={`dialog tk-dialog pt-form-dialog nv-dialog ${busy ? "tk-form-busy" : ""}`}
        role="dialog"
        aria-label={link ? "修改入口" : "新增入口"}
        onPaste={(e) => pickShot([...e.clipboardData.files].find((f) => f.type.startsWith("image/")))}
      >
        <h3>{link ? "修改入口" : "新增入口"}</h3>
        <div className="tk-form nv-form">
          <label>
            <span>名称<em className="pt-req">*</em></span>
            <input autoFocus maxLength={255} value={d.name} onChange={(e) => set("name", e.target.value)} />
          </label>
          <label>
            <span>分类<em className="pt-req">*</em></span>
            <input list="nv-cats" maxLength={64} value={d.category} placeholder="选已有的，或写个新的" onChange={(e) => set("category", e.target.value)} />
            <datalist id="nv-cats">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
          <label>
            图标
            <select value={d.resource_type} onChange={(e) => set("resource_type", e.target.value)}>
              <option value="">按分类自动</option>
              {NAV_TYPES.map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <label className="wide">
            <span>网址<em className="pt-req">*</em></span>
            <input type="url" maxLength={1024} value={d.url} placeholder="https://" onChange={(e) => set("url", e.target.value)} />
          </label>
          <label className="wide">
            用途
            <textarea rows={2} maxLength={512} value={d.description} placeholder="能在这里做什么，大家搜的时候也能搜到" onChange={(e) => set("description", e.target.value)} />
          </label>
          <div className="wide nv-shot-field">
            <span>页面截图</span>
            {shotUrl || oldSrc ? (
              <div className="nv-shot-preview">
                <img src={shotUrl ?? oldSrc} alt="" />
                <button
                  className="tk-btn"
                  onClick={() => {
                    if (shot) setShot(null);
                    else setDropOld(true);
                  }}
                >
                  {shot ? "不用这张" : "删掉截图"}
                </button>
              </div>
            ) : (
              <label className="nv-drop">
                <input type="file" accept="image/png,image/jpeg" onChange={(e) => pickShot(e.target.files?.[0])} />
                <b>选一张图，或者直接按 ⌘V / Ctrl+V 粘贴</b>
                <span>
                  {urlChanged && link?.preview_url ? "网址改了，原来的截图不能用了，请截一张新网址的。" : "打开上面的网址截一张真实页面，PNG 或 JPEG，不超过 4MB"}
                </span>
              </label>
            )}
          </div>
          <label className="tk-check wide">
            <input type="checkbox" checked={d.is_active} onChange={(e) => set("is_active", e.target.checked)} />
            启用（不勾的话大家看不到，管理时还在）
          </label>
        </div>
        {err && <p className="error pt-form-err">{err}</p>}
        <div className="dialog-actions">
          {link && (
            <button className="tk-btn nv-del" disabled={busy} onClick={remove}>
              删除
            </button>
          )}
          <button className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "保存中…" : link ? "保存" : "新增"}
          </button>
        </div>
      </div>
    </div>
  );
}
