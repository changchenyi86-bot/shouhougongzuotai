// 客户信息（旧系统里叫「客户标签」）：名称、分组、说明。客户管理员能改名、改分组、删除，也能新建客户
import { useEffect, useState } from "react";
import { fmtDateTime, type PortalUser } from "../api";
import { deleteTag, fetchTags, isCustomerAdmin, saveTag, type CustomerRow, type CustomerTag } from "./api";

interface Props {
  row: CustomerRow;
  tag: CustomerTag | null | undefined;
  me: PortalUser;
  notify: (t: string) => void;
  onSaved: () => void;
  onRemoved: () => void;
}

export default function CustomerInfo({ row, tag, me, notify, onSaved, onRemoved }: Props) {
  const admin = isCustomerAdmin(me);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const products = (row.details ?? []).length;
  return (
    <>
      {admin && tag && (
        <div className="tk-d-bar">
          <button className="tk-btn" onClick={() => setEditing(true)}>
            修改
          </button>
          <div className="tk-d-side">
            <button
              className="tk-btn pt-danger"
              disabled={busy}
              onClick={() => {
                const warn = products ? `这家客户还有 ${products} 个产品的环境资料，删除客户后这些资料就找不到了。` : "";
                if (!window.confirm(`删除客户「${tag.name}」？${warn}旧系统里也会删除，不能恢复。`)) return;
                setBusy(true);
                setErr(null);
                deleteTag(tag.id)
                  .then(() => {
                    fetchTags(true).catch(() => {});
                    notify(`已删除客户「${tag.name}」`);
                    onRemoved();
                  })
                  .catch((e: Error) => setErr(e.message))
                  .finally(() => setBusy(false));
              }}
            >
              删除客户
            </button>
          </div>
        </div>
      )}
      <div className="tk-d-scroll">
        {err && <p className="tk-warn pt-err">{err}</p>}
        {tag === undefined && <p className="empty pad">加载中…</p>}
        {tag === null && <p className="tk-warn">旧系统的客户名单里没找到这家客户，可能刚被改名或删除了。</p>}
        {tag && (
          <dl className="tk-info cu-info">
            <dt>客户名称</dt>
            <dd>{tag.name}</dd>
            <dt>分组</dt>
            <dd>{tag.group || <span className="muted">未分组</span>}</dd>
            <dt>建立时间</dt>
            <dd>{fmtDateTime(tag.created_at) || "—"}</dd>
            <dt>说明</dt>
            <dd>{tag.description || <span className="muted">没有说明</span>}</dd>
          </dl>
        )}
        <p className="muted cu-foot">客户名称就是发布售后任务、关联项目时选的那个客户。</p>
      </div>
      {editing && tag && (
        <TagDialog
          tag={tag}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            notify("已保存客户信息");
            onSaved();
          }}
        />
      )}
    </>
  );
}

/** 新建或修改客户：名称必填，分组可以选已有的 */
export function TagDialog({
  tag,
  initialName = "",
  onClose,
  onSaved,
}: {
  tag: CustomerTag | null;
  /** 新建时预先填好的名称（发布任务时填了个还没建的客户） */
  initialName?: string;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const [name, setName] = useState(tag?.name ?? initialName);
  const [group, setGroup] = useState(tag?.group ?? "");
  const [desc, setDesc] = useState(tag?.description ?? "");
  const [all, setAll] = useState<CustomerTag[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetchTags()
      .then(setAll)
      .catch(() => {});
  }, []);
  useEffect(() => setErr(null), [name, group, desc]);
  const groups = [...new Set(all.map((t) => t.group.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const submit = () => {
    const n = name.trim();
    if (!n) return setErr("请填写客户名称");
    if (all.some((t) => t.name.trim() === n && t.id !== tag?.id)) return setErr("已经有同名的客户了");
    // 旧系统把“没改任何字段”的保存当成找不到客户报错，没改就直接关掉
    if (tag && n === tag.name && group.trim() === (tag.group ?? "") && desc.trim() === (tag.description ?? "")) return onClose();
    setBusy(true);
    saveTag(tag?.id ?? null, { name: n, group: group.trim(), description: desc.trim() })
      .then(() => {
        fetchTags(true).catch(() => {});
        onSaved(n);
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={`dialog tk-dialog pt-small-dialog ${busy ? "tk-form-busy" : ""}`} role="dialog" aria-label={tag ? "修改客户" : "新建客户"}>
        <h3>{tag ? "修改客户" : "新建客户"}</h3>
        <label className="pt-field">
          <span>
            客户名称<em className="pt-req">*</em>
          </span>
          <input autoFocus value={name} placeholder="和合同、任务里用的简称一致" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="pt-field">
          分组
          <input list="cu-groups" value={group} placeholder="比如金融、制造（选填）" onChange={(e) => setGroup(e.target.value)} />
          <datalist id="cu-groups">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </label>
        <label className="pt-field">
          说明
          <textarea rows={3} value={desc} placeholder="选填" onChange={(e) => setDesc(e.target.value)} />
        </label>
        {tag && tag.name !== name.trim() && name.trim() && <p className="pt-hint">环境资料会跟着新名称走；已有的售后任务和项目还记着旧名称，旧系统不会自动改。</p>}
        {err && <p className="error pt-form-err">{err}</p>}
        <div className="dialog-actions">
          <button className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="tk-btn primary" disabled={busy} onClick={submit}>
            {busy ? "保存中…" : tag ? "保存" : "新建"}
          </button>
        </div>
      </div>
    </div>
  );
}
