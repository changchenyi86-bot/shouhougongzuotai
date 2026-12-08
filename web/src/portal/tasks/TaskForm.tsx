// 发布、修改售后任务（任务管理员）。字段和校验跟旧系统的发布表单一致：
// 客户必须是已建的客户（没建的，客户管理员能在这里直接新建）；产品多选只能同一组；多个角色会拆成每个角色一条任务；不指定负责人就进待认领。
import { useEffect, useMemo, useState } from "react";
import { fetchPeople, fetchPortalMe, fmtDate, todayBJ, type PortalPerson, type PortalUser } from "../api";
import { TagDialog } from "../customers/CustomerInfo";
import { isCustomerAdmin } from "../customers/api";
import {
  CATEGORY_LABEL,
  PRODUCT_BI,
  PRODUCT_PLATFORM,
  ROLES,
  STAGES,
  createTasks,
  defaultDue,
  dueToISO,
  fetchCustomerTags,
  fetchProductLines,
  fetchProjects,
  joinProducts,
  productSelectable,
  splitList,
  updateTask,
  type ProjectRelation,
  type Task,
} from "./api";

interface Props {
  /** 修改哪条；不传是发布新任务 */
  task: Task | null;
  onClose: () => void;
  onSaved: (task: Task | null, msg: string) => void;
}

interface Fields {
  customer: string;
  stage: string;
  category: string;
  products: string[];
  roles: string[];
  /** 角色 -> 负责人名字；空的进待认领 */
  owners: Record<string, string>;
  projects: string[];
  due: string;
  dueAuto: boolean;
  score: string;
  amount: string;
  months: string;
  note: string;
}

function initial(t: Task | null): Fields {
  if (!t) {
    return { customer: "", stage: "", category: "", products: [], roles: [], owners: {}, projects: [], due: "", dueAuto: true, score: "", amount: "", months: "", note: "" };
  }
  const roles = splitList(t.task_role);
  const due = fmtDate(t.due_at);
  return {
    customer: t.customer_name,
    stage: t.customer_stage,
    category: t.category,
    products: splitList(t.product_type),
    roles,
    owners: roles[0] ? { [roles[0]]: (t.assignee || t.executor).trim() } : {},
    projects: splitList(t.project_no),
    due,
    dueAuto: !!due && due === defaultDue(t.customer_stage, fmtDate(t.created_at)),
    score: t.score ? String(t.score) : "",
    amount: t.actual_amount ? String(t.actual_amount) : "",
    months: t.shared_months ? String(t.shared_months) : "",
    note: t.description,
  };
}

export default function TaskForm({ task, onClose, onSaved }: Props) {
  const editing = !!task;
  const [f, setF] = useState<Fields>(() => initial(task));
  const [customers, setCustomers] = useState<string[] | null>(null);
  const [projects, setProjects] = useState<ProjectRelation[]>([]);
  const [products, setProducts] = useState<string[]>([]);
  const [people, setPeople] = useState<PortalPerson[]>([]);
  const [me, setMe] = useState<PortalUser | null>(null);
  const [newCustomer, setNewCustomer] = useState(false);
  const [moreProjects, setMoreProjects] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchCustomerTags()
      .then((tags) => setCustomers([...new Set((tags ?? []).map((t) => t.name.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"))))
      .catch(() => setCustomers([]));
    fetchProjects().then(setProjects).catch(() => {});
    fetchProductLines().then(setProducts);
    fetchPeople().then(setPeople).catch(() => {});
    fetchPortalMe().then(setMe).catch(() => {});
  }, []);

  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => setF((x) => ({ ...x, [k]: v }));
  // 填的客户还没建：客户管理员当场新建（写进旧系统的客户标签），别人请客户管理员在「客户资料」里建
  const typed = f.customer.trim();
  const unchanged = editing && typed.toLowerCase() === task!.customer_name.trim().toLowerCase();
  const missing = !!typed && !unchanged && !!customers && customers.length > 0 && !customers.some((x) => x.toLowerCase() === typed.toLowerCase());
  const canCreate = isCustomerAdmin(me);
  const customerAdmins = people.filter(isCustomerAdmin).map((p) => p.name);
  const askAdmins = `请找客户管理员${customerAdmins.length ? `（${customerAdmins.slice(0, 4).join("、")}）` : ""}在「客户资料」里新建，建好再发布`;
  useEffect(() => setErr(null), [f]); // 改了内容，上次的提示就不对了
  const base = task ? fmtDate(task.created_at) : todayBJ();
  const setStage = (stage: string) => setF((x) => ({ ...x, stage, due: x.dueAuto ? defaultDue(stage, base) : x.due }));

  const toggle = (k: "products" | "roles" | "projects", v: string) =>
    setF((x) => {
      const on = x[k].includes(v);
      if (k === "roles" && editing) return { ...x, roles: [v], owners: { [v]: x.owners[x.roles[0]] ?? "" } }; // 改的时候只有一个角色
      return { ...x, [k]: on ? x[k].filter((y) => y !== v) : [...x[k], v] };
    });

  // FPM 项目：客户简称对得上的直接列出来；还没对应客户的项目（旧系统也让选）收起来，要用再展开
  const projectLists = useMemo(() => {
    const c = f.customer.trim();
    const seen = new Set<string>();
    const mine: ProjectRelation[] = [];
    const loose: ProjectRelation[] = [];
    for (const p of projects) {
      const no = p.project_no_oa?.trim();
      const owner = p.simple_name?.trim();
      if (!no || seen.has(no) || (owner && owner !== c)) continue;
      seen.add(no);
      (owner ? mine : loose).push(p);
    }
    return { mine, loose };
  }, [projects, f.customer]);
  const projectName = (no: string) => projects.find((p) => p.project_no_oa?.trim() === no)?.project_name?.trim() ?? "";
  // 已选的（换了客户、项目被删了、选的是没对应客户的）也要一直看得到、能去掉
  const shownProjects = [
    ...projectLists.mine.map((p) => p.project_no_oa.trim()),
    ...f.projects.filter((no) => !projectLists.mine.some((p) => p.project_no_oa.trim() === no)),
  ];
  const looseProjects = projectLists.loose.map((p) => p.project_no_oa.trim()).filter((no) => !f.projects.includes(no));
  // 产品按能一起选的分成几组摆
  const productGroups = useMemo(() => {
    const all = products.length ? products : f.products;
    const bi = all.filter((p) => PRODUCT_BI.includes(p));
    const platform = all.filter((p) => PRODUCT_PLATFORM.includes(p));
    const other = all.filter((p) => !PRODUCT_BI.includes(p) && !PRODUCT_PLATFORM.includes(p));
    return [bi, platform, other].filter((g) => g.length);
  }, [products, f.products]);

  const groups = useMemo(() => {
    const g = new Map<string, PortalPerson[]>();
    for (const p of people) {
      const k = p.org_group?.trim() || "未分组";
      g.set(k, [...(g.get(k) ?? []), p]);
    }
    return [...g.entries()];
  }, [people]);

  const check = (): string | null => {
    if (!typed) return "请填写客户名称";
    if (missing) return canCreate ? "这家客户还没建：从下拉里选已有的客户，或点客户名称下面的「新建这家客户」" : `这家客户还没建：${askAdmins}`;
    if (!f.stage) return "请选择客户阶段";
    if (!f.category) return "请选择任务类型";
    if (f.products.length === 0) return "请选择产品";
    if (!f.roles.length) return "请选择任务角色";
    if (editing && f.roles.length > 1) return "一条任务只能有一个角色";
    if (!f.due) return "请选择预期结束时间";
    return null;
  };

  const save = () => {
    const bad = check();
    if (bad) {
      setErr(bad);
      return;
    }
    const customer = f.customer.trim();
    const owner = f.roles.length === 1 ? (f.owners[f.roles[0]] ?? "").trim() : "";
    const fields = {
      title: customer,
      customer_name: customer,
      customer_stage: f.stage,
      category: f.category,
      product_type: joinProducts(f.products),
      task_role: f.roles.join(","),
      executor: owner,
      assignee: owner,
      project_no: f.stage === "非售前" ? f.projects.join(",") : "",
      actual_amount: Number(f.amount) || 0,
      shared_months: Number(f.months) || 0,
      score: Number(f.score) || 0,
      due_at: dueToISO(f.due),
      description: f.note.trim(),
    };
    setSaving(true);
    setErr(null);
    const req = editing
      ? updateTask(task!.id, { ...task, ...fields, project_name: task!.project_name, edit_version: task!.edit_version }).then((t) =>
          onSaved({ ...task!, ...t }, "已保存修改"),
        )
      : createTasks({
          ...fields,
          project_name: "",
          role_assignees: f.roles.length > 1 ? Object.fromEntries(f.roles.map((r) => [r, (f.owners[r] ?? "").trim()])) : {},
        }).then((d) => {
          const n = d?.items?.length ?? 1;
          onSaved(d?.items?.[0] ?? (d?.id ? d : null), n > 1 ? `已发布 ${n} 条任务（每个角色一条）` : "已发布");
        });
    req.catch((e: Error) => setErr(e.message)).finally(() => setSaving(false));
  };

  const projectChip = (no: string) => {
    const name = projectName(no);
    const on = f.projects.includes(no);
    return (
      <button type="button" key={no} className={on ? "on" : ""} aria-pressed={on} onClick={() => toggle("projects", no)} title={name || undefined}>
        <b>{no}</b>
        {name && <small>{name}</small>}
      </button>
    );
  };

  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div className="dialog tk-dialog pt-form-dialog pt-sections" role="dialog" aria-label={editing ? "修改任务" : "发布任务"}>
        <h3 className="pt-form-head">
          {editing ? "修改任务" : "发布任务"}
          {editing && <small className="muted">#{task!.id}</small>}
        </h3>
        <div className="pt-form-body">
          <section className="pt-sec">
            <h4>客户</h4>
            <div className="tk-form">
              <label className="pt-span2">
                <span>
                  客户名称 <i className="pt-req">*</i>
                </span>
                <input list="pt-customers" value={f.customer} onChange={(e) => set("customer", e.target.value)} placeholder={customers ? "输入关键字，从下拉里选" : "加载客户中…"} autoFocus={!editing} />
                <datalist id="pt-customers">
                  {(customers ?? []).map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
                {missing && (
                  <small className="pt-missing">
                    「{typed}」还没建。
                    {canCreate ? (
                      <button type="button" className="link" onClick={() => setNewCustomer(true)}>
                        新建这家客户
                      </button>
                    ) : (
                      `${askAdmins}。`
                    )}
                  </small>
                )}
              </label>
              <div className="pt-field-row">
                <span className="pt-label">
                  <span>
                    客户阶段 <i className="pt-req">*</i>
                  </span>
                </span>
                <div className="pt-seg" role="group" aria-label="客户阶段">
                  {STAGES.map((st) => (
                    <button type="button" key={st} className={f.stage === st ? "on" : ""} aria-pressed={f.stage === st} onClick={() => setStage(st)}>
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="pt-sec">
            <h4>任务</h4>
            <div className="tk-form">
              <div className="pt-field-row">
                <span className="pt-label">
                  <span>
                    任务类型 <i className="pt-req">*</i>
                  </span>
                </span>
                <div className="pt-seg" role="group" aria-label="任务类型">
                  {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
                    <button type="button" key={k} className={f.category === k ? "on" : ""} aria-pressed={f.category === k} onClick={() => set("category", k)}>
                      {v}
                    </button>
                  ))}
                </div>
                {f.category && (
                  <small className="pt-sub">{f.category === "customer_service" ? "到预期结束日自然结束，不用点完成" : "负责人做完后点「标记完成」"}</small>
                )}
              </div>
              <label>
                <span>
                  预期结束 <i className="pt-req">*</i>
                </span>
                <input type="date" value={f.due} onChange={(e) => setF((x) => ({ ...x, due: e.target.value, dueAuto: false }))} />
                {!f.dueAuto && f.stage ? (
                  <small className="pt-sub">
                    <button type="button" className="link" onClick={() => setF((x) => ({ ...x, due: defaultDue(x.stage, base), dueAuto: true }))}>
                      按客户阶段重新算
                    </button>
                  </small>
                ) : (
                  <small className="pt-sub">售前默认一个月，非售前一年</small>
                )}
              </label>
              <label>
                <span>任务分值</span>
                <input type="number" min="0" step="0.1" value={f.score} onChange={(e) => set("score", e.target.value)} placeholder="如 0.5" />
              </label>

              <div className="pt-span3 pt-field-row">
                <span className="pt-label">
                  <span>
                    产品 <i className="pt-req">*</i>
                  </span>
                  <small className="muted">可多选，只能在同一组里选</small>
                </span>
                <div className="pt-opts pt-groups">
                  {productGroups.map((g) => (
                    <div className="pt-group" key={g[0]}>
                      {g.map((p) => (
                        <button
                          type="button"
                          key={p}
                          className={f.products.includes(p) ? "on" : ""}
                          disabled={!productSelectable(f.products, p)}
                          aria-pressed={f.products.includes(p)}
                          onClick={() => toggle("products", p)}
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-span3 pt-field-row">
                <span className="pt-label">
                  <span>
                    任务角色 <i className="pt-req">*</i>
                  </span>
                  {!editing && <small className="muted">两个都选会发两条任务，各自认领</small>}
                </span>
                <div className="pt-opts">
                  {ROLES.map((r) => (
                    <button type="button" key={r} className={f.roles.includes(r) ? "on" : ""} aria-pressed={f.roles.includes(r)} onClick={() => toggle("roles", r)}>
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              {f.roles.map((r) => (
                <label key={r}>
                  <span>{f.roles.length > 1 ? `${r}负责人` : "负责人"}</span>
                  <select value={f.owners[r] ?? ""} onChange={(e) => set("owners", { ...f.owners, [r]: e.target.value })}>
                    <option value="">不指定，放进待认领</option>
                    {groups.map(([g, ps]) => (
                      <optgroup key={g} label={g}>
                        {ps.map((p) => (
                          <option key={p.id} value={p.name}>
                            {p.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    {/* 原来的负责人已不在旧系统的人员名单里，也要显示出来 */}
                    {f.owners[r] && !people.some((p) => p.name === f.owners[r]) && <option value={f.owners[r]}>{f.owners[r]}</option>}
                  </select>
                </label>
              ))}
            </div>
          </section>

          {f.stage === "非售前" && (
            <section className="pt-sec">
              <h4>
                关联 FPM 项目<small>选填</small>
              </h4>
              {shownProjects.length > 0 ? (
                <div className="pt-opts pt-projects-pick">{shownProjects.map(projectChip)}</div>
              ) : (
                <p className="muted pt-none">{typed ? `「${typed}」还没有对应的项目` : "先填客户名称，这里会列出这家客户的项目"}</p>
              )}
              {looseProjects.length > 0 &&
                (moreProjects ? (
                  <>
                    <p className="pt-sub pt-loose-head">
                      还没对应客户的项目
                      <button type="button" className="link" onClick={() => setMoreProjects(false)}>
                        收起
                      </button>
                    </p>
                    <div className="pt-opts pt-projects-pick">{looseProjects.map(projectChip)}</div>
                  </>
                ) : (
                  <button type="button" className="link pt-more" onClick={() => setMoreProjects(true)}>
                    还有 {looseProjects.length} 个项目没对应客户，展开选
                  </button>
                ))}
            </section>
          )}

          <section className="pt-sec">
            <h4>
              金额与备注<small>选填</small>
            </h4>
            <div className="tk-form">
              <label>
                <span>实际金额（元）</span>
                <input type="number" min="0" value={f.amount} onChange={(e) => set("amount", e.target.value)} />
              </label>
              <label>
                <span>分摊月数</span>
                <input type="number" min="0" step="1" value={f.months} onChange={(e) => set("months", e.target.value)} />
              </label>
              <span />
              <label className="wide">
                <span>备注说明</span>
                <textarea rows={3} value={f.note} onChange={(e) => set("note", e.target.value)} placeholder="要做什么、注意事项" />
              </label>
            </div>
          </section>
        </div>
        <div className="pt-form-foot">
          {err && <p className="error pt-form-err">{err}</p>}
          <div className="dialog-actions">
            <button className="tk-btn" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button className="tk-btn primary" disabled={saving} onClick={save}>
              {saving ? "提交中…" : editing ? "保存修改" : "发布"}
            </button>
          </div>
        </div>
      </div>
      {newCustomer && (
        <TagDialog
          tag={null}
          initialName={typed}
          onClose={() => setNewCustomer(false)}
          onSaved={(name) => {
            setCustomers((xs) => [...new Set([...(xs ?? []), name])].sort((a, b) => a.localeCompare(b, "zh-CN")));
            set("customer", name);
            setNewCustomer(false);
          }}
        />
      )}
    </div>
  );
}
