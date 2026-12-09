// 任务类型管理（旧系统 /ops/work-tasks/types「ED运维任务类型」）：从 ED运维任务的「任务配置 → 类型管理」进来。
// 表格、新增 / 编辑弹窗、停用启用、删除确认都照旧系统；只有任务管理员（超级管理员、运维管理员、任务中心管理员）能改，其他人只看
import { useEffect, useState } from "react";
import { ArrowLeft, Plus } from "lucide-react";
import type { PortalUser } from "../../api";
import Modal from "../../duty/Modal";
import { createType, deleteType, fetchTypes, isWorkTaskAdmin, updateType, type WorkTaskType } from "../api";
import "../incidents/incidents.css";
import "../versions/versions.css";
import "./types.css";

type Form = { code: string; name: string; sort: string; enabled: boolean };

export default function TypesPanel({ me, notify, onBack }: { me: PortalUser; notify: (t: string) => void; onBack: () => void }) {
  const canManage = isWorkTaskAdmin(me);
  const [types, setTypes] = useState<WorkTaskType[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<{ code: string; form: Form } | null>(null);
  const [deleting, setDeleting] = useState<WorkTaskType | null>(null);
  const load = () => {
    setLoading(true);
    setError("");
    return fetchTypes(true)
      .then(setTypes)
      .catch((e: Error) => {
        setTypes([]);
        setError(e.message || "加载任务类型失败");
      })
      .finally(() => setLoading(false));
  };
  useEffect(() => void load(), []);
  const list = types ?? [];
  const openCreate = () => {
    const nextSort = list.length ? Math.max(...list.map((t) => t.sort)) + 10 : 10;
    setEditing({ code: "", form: { code: "", name: "", sort: String(nextSort), enabled: true } });
  };
  // 停用 / 启用：直接改，和旧系统一样不再确认
  const toggle = async (t: WorkTaskType) => {
    setSaving(true);
    setActionError("");
    try {
      await updateType(t.code, { ...t, enabled: !t.enabled });
      notify(t.enabled ? "类型已停用" : "类型已启用");
      await load();
    } catch (e) {
      setActionError((e as Error).message || "操作失败");
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="vl-page" aria-label="ED运维任务类型">
      <div className="bc-head">
        <div>
          <h2 className="bc-h2">ED运维任务类型</h2>
          <p className="dt-sub">维护 ED运维任务可选类型。类型标识（code）为稳定标识，创建后不可修改；停用类型不影响历史任务。</p>
        </div>
        <div className="bc-head-btns">
          <button type="button" className="tk-btn dt-tall" onClick={onBack}>
            <ArrowLeft size={14} aria-hidden="true" />
            返回 ED运维任务
          </button>
          {canManage && (
            <button type="button" className="tk-btn primary dt-tall" onClick={openCreate}>
              <Plus size={14} aria-hidden="true" />
              新增类型
            </button>
          )}
        </div>
      </div>
      {!canManage && <p className="dt-amber-box wt-note">当前账号无类型维护权限（需超级管理员 / 运维管理员 / 任务中心管理员），此处仅可查看。</p>}
      {(error || actionError) && (
        <p role="alert" className="dt-err">
          {error || actionError}
        </p>
      )}
      <section className="dt-card vl-card">
        <div className={`bc-table-wrap ${loading && list.length ? "dim" : ""}`}>
          <table className="bc-table vl-table wt-table">
            <thead>
              <tr>
                {["名称", "类型标识", "排序", "状态", "操作"].map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!list.length ? (
                <tr>
                  <td colSpan={5} className="vl-state">
                    {loading ? "加载中…" : error ? "任务类型加载失败，请刷新页面重试。" : canManage ? "暂无类型，可点击右上角「新增类型」创建任务类型。" : "暂无类型"}
                  </td>
                </tr>
              ) : (
                list.map((t) => (
                  <tr key={t.code}>
                    <td className="vl-strong">{t.name}</td>
                    <td className="vl-mono wt-code">{t.code}</td>
                    <td className="vl-id">{t.sort}</td>
                    <td>
                      <span className={`ic-pill ${t.enabled ? "ok" : "wt-off"}`}>{t.enabled ? "启用" : "已停用"}</span>
                    </td>
                    <td>
                      {canManage && (
                        <div className="vl-acts">
                          <button type="button" className="dt-link quiet" disabled={saving} onClick={() => setEditing({ code: t.code, form: { code: t.code, name: t.name, sort: String(t.sort), enabled: t.enabled } })}>
                            编辑
                          </button>
                          <button type="button" className="dt-link wt-warn" disabled={saving} onClick={() => void toggle(t)}>
                            {t.enabled ? "停用" : "启用"}
                          </button>
                          <button
                            type="button"
                            className="dt-link wt-danger"
                            disabled={saving}
                            onClick={() => {
                              setActionError("");
                              setDeleting(t);
                            }}
                          >
                            删除
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
      {editing && (
        <TypeModal
          code={editing.code}
          initial={editing.form}
          onClose={() => setEditing(null)}
          onSaved={(text) => {
            notify(text);
            void load();
          }}
        />
      )}
      {deleting && (
        <DeleteTypeModal
          type={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            notify("任务类型已删除");
            void load();
          }}
        />
      )}
    </section>
  );
}

function TypeModal({ code, initial, onClose, onSaved }: { code: string; initial: Form; onClose: () => void; onSaved: (text: string) => void }) {
  const editing = Boolean(code);
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const save = async () => {
    if (saving) return;
    const name = form.name.trim();
    const sort = Number(form.sort);
    if (!name) return setError("请填写类型名称");
    if (form.sort.trim() === "" || Number.isNaN(sort)) return setError("排序应为数字");
    if (!editing && !form.code.trim()) return setError("请填写类型标识");
    setError("");
    setSaving(true);
    try {
      const body = { code: form.code.trim(), name, sort, enabled: form.enabled };
      if (editing) await updateType(code, body);
      else await createType(body);
      onSaved(editing ? "任务类型已更新" : "任务类型已新增");
      onClose();
    } catch (e) {
      setError((e as Error).message || "保存失败");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title={editing ? `编辑任务类型 · ${code}` : "新增任务类型"}
      description="类型标识仅用于稳定引用，名称是任务上的展示与存储值。"
      size="lg"
      busy={saving}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn dt-tall" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary dt-tall" disabled={saving} onClick={() => void save()}>
            {saving ? "保存中…" : "保存"}
          </button>
        </>
      }
    >
      <fieldset className="vl-form" disabled={saving}>
        <div className="vl-grid">
          <label className="dt-field">
            <span>类型标识（code）</span>
            <input className="wt-code-input" value={form.code} placeholder="如 cluster_inspection" disabled={editing} onChange={(e) => set({ code: e.target.value })} />
          </label>
          <label className="dt-field">
            <span>类型名称 *</span>
            <input value={form.name} placeholder="如 事项沟通" onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="dt-field">
            <span>排序（越小越靠前）</span>
            <input type="number" value={form.sort} onChange={(e) => set({ sort: e.target.value })} />
          </label>
          <div className="dt-field">
            <span>状态</span>
            <label className="dt-check wt-enabled">
              <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
              启用（停用后不再出现在新建任务的可选项中）
            </label>
          </div>
        </div>
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
      </fieldset>
    </Modal>
  );
}

function DeleteTypeModal({ type, onClose, onDeleted }: { type: WorkTaskType; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await deleteType(type.code);
      onDeleted();
      onClose();
    } catch (e) {
      setError((e as Error).message || "删除失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="删除任务类型"
      description={`${type.name}（${type.code}）`}
      size="md"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="tk-btn dt-tall" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn dt-tall et-danger-btn" disabled={busy} onClick={() => void confirm()}>
            {busy ? "删除中…" : "确认删除"}
          </button>
        </>
      }
    >
      <p className="dt-muted">删除后该类型不再可选。若已有任务使用该类型，删除会被拒绝——请改用「停用」，停用不影响历史任务。</p>
      {error && (
        <p role="alert" className="dt-err et-gap-top">
          {error}
        </p>
      )}
    </Modal>
  );
}
