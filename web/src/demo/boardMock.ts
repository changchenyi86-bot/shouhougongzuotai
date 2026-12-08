// 演示模式：平台缺陷、公共信息（旧系统的团队看板）的虚构数据。登记、编辑、追加案例、已读、通知照旧系统的规则简化着算。
import { MockHttpError } from "./httpError";
import { edBoardSources, type EdMe } from "./edMock";

type Row = Record<string, any>;
const ok = (data: unknown) => ({ data, error: null });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fail = (status: number, msg: string): never => {
  throw new MockHttpError(status, msg);
};
const daysAgo = (days: number, hm = "10:30") => {
  const d = new Date(Date.now() + 8 * 3600_000 - days * 86400_000);
  return new Date(`${d.toISOString().slice(0, 10)}T${hm}:00+08:00`).toISOString();
};
const bjDate = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 10);
const PEOPLE: Record<string, number> = { 李四: 1, 姜瑜: 2, 宋奔: 3, 唐已杰: 4, 陆宣任: 5, 胡耀民: 6, 林涛: 7 };
const isAdmin = (me: EdMe) => me.role.split(",").some((r) => ["super_admin", "ops_admin", "task_center_admin"].includes(r.trim()));
const canWrite = (me: EdMe) => isAdmin(me) || me.org_group === "运维组";

/** 一张假的报错截图（演示详情里的「问题截图」） */
const SHOT =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="300"><rect width="640" height="300" fill="#1e1e2a"/><g font-family="monospace" font-size="15"><text x="20" y="40" fill="#9aa0b4">2026-12-07 09:41:03 WARN  zookeeper.ClientCnxn</text><text x="20" y="70" fill="#f2c14e">Client session timed out, have not heard from server in 40012ms</text><text x="20" y="110" fill="#9aa0b4">2026-12-07 09:41:05 ERROR regionserver.HRegionServer</text><text x="20" y="140" fill="#ff7b72">ABORTING region server rs-03: zookeeper session expired</text><text x="20" y="180" fill="#9aa0b4">2026-12-07 09:41:05 INFO  regionserver.HRegionServer</text><text x="20" y="210" fill="#c9d1d9">STOPPED: Aborted by zookeeper session expiration</text></g></svg>`,
  );

type Seed = Row & { id: number; kind: "defect" | "info"; days: number; owner: string; creator: string; unread?: boolean };
const SEEDS: Seed[] = [
  {
    id: 12,
    kind: "defect",
    days: 0,
    title: "ZooKeeper 会话超时导致 HBase RegionServer 频繁掉线",
    status: "tracking",
    summary: "V10.4.0 集群在业务高峰期 ZooKeeper 会话超时，RegionServer 被踢出后自动重启，期间 HBase 读写报错。已排除网络抖动，怀疑和新版本默认的会话超时参数有关。",
    versions: ["V10.4.0"],
    affected_versions: ["V10.4.0"],
    tags: ["ZooKeeper", "HBase"],
    owner: "胡耀民",
    creator: "胡耀民",
    unread: true,
    screenshots: [{ name: "regionserver 日志.png", data_url: SHOT }],
    cases: [["示例星河制造", "测试环境", "V10.4.0", 1]],
    tracker_url: "https://tracker.example.com/issue/ED-2318",
  },
  {
    id: 10,
    kind: "defect",
    days: 1,
    title: "V10.3.0 升级后 Hive 元数据同步任务偶发失败",
    status: "tracking",
    summary: "升级到 V10.3.0 后，每天凌晨的 Hive 元数据同步任务约三成概率失败，报错 MetaException: Timeout when executing method get_partitions。手动重跑可以成功。",
    versions: ["V10.3.0"],
    affected_versions: ["V10.3.0"],
    tags: ["Hive", "ED Manager"],
    owner: "林涛",
    creator: "林涛",
    document_url: "https://docs.example.com/ed/hive-meta-sync",
    workaround_url: "https://docs.example.com/ed/hive-meta-sync#workaround",
    cases: [
      ["示例青岚科技", "生产环境", "V10.3.0", 6],
      ["示例远帆能源", "测试环境", "V10.3.0", 3],
    ],
  },
  {
    id: 9,
    kind: "defect",
    days: 3,
    title: "Impala 查询在大分区表上卡在 planning 阶段",
    status: "pending",
    summary: "分区数超过 2 万的表，带分区过滤的查询在 planning 阶段卡 3 到 5 分钟，Catalog 日志里有大量 load partition。",
    versions: ["V10.2.0", "V10.3.0"],
    tags: ["Impala"],
    owner: "林涛",
    creator: "胡耀民",
    unread: true,
    cases: [["示例山川零售", "生产环境", "V10.2.0", 3]],
  },
  {
    id: 6,
    kind: "defect",
    days: 9,
    title: "Kudu tablet 副本迁移后 leader 长时间不均衡",
    status: "fixed",
    summary: "节点下线迁移副本后，tablet leader 集中在两台机器上，rebalance 工具不处理 leader 分布。",
    versions: ["V9.4.0"],
    affected_versions: ["V9.4.0", "V10.2.0"],
    fixed_versions: ["V10.3.0"],
    tags: ["Kudu"],
    owner: "胡耀民",
    creator: "胡耀民",
    document_url: "https://docs.example.com/ed/kudu-leader-balance",
    workaround_url: "https://docs.example.com/ed/kudu-leader-balance#manual",
    tracker_url: "https://tracker.example.com/issue/ED-2105",
    cases: [
      ["示例海岳汽车", "生产环境", "V9.4.0", 20],
      ["示例晨光医药", "生产环境", "V10.2.0", 14],
      ["示例云岭农业", "测试环境", "V10.2.0", 12],
    ],
  },
  {
    id: 4,
    kind: "defect",
    days: 15,
    title: "ED Manager 导出巡检报告提示超时",
    status: "closed",
    summary: "导出近 30 天的巡检报告时页面提示超时。排查后是客户环境网关的超时设置过短，不是平台问题。",
    versions: ["V10.2.0"],
    tags: ["ED Manager"],
    owner: "李四",
    creator: "李四",
    close_reason: "not_defect",
    cases: [],
  },
  {
    id: 11,
    kind: "info",
    days: 0,
    category: "notice",
    status: "published",
    title: "本周五晚生产变更窗口暂停",
    summary: "本周五机房电力检修，所有客户生产环境变更顺延到下周一，已排期的请提前和客户沟通。",
    owner: "李四",
    creator: "李四",
    pinned: true,
    expires_in: 4,
    unread: true,
  },
  {
    id: 8,
    kind: "info",
    days: 1,
    category: "solution",
    status: "evolving",
    title: "Hive 元数据同步失败的处理步骤",
    document_url: "https://docs.example.com/ed/hive-meta-sync-fix",
    versions: ["V10.3.0"],
    tags: ["Hive", "元数据"],
    owner: "林涛",
    creator: "林涛",
    unread: true,
    sources: [10],
  },
  {
    id: 7,
    kind: "info",
    days: 4,
    category: "investigation",
    status: "published",
    title: "调度任务大面积延迟排查思路",
    document_url: "https://docs.example.com/ed/scheduler-delay",
    tags: ["调度", "Azkaban"],
    owner: "胡耀民",
    creator: "胡耀民",
  },
  {
    id: 5,
    kind: "info",
    days: 8,
    category: "procedure",
    status: "published",
    title: "生产环境变更前检查清单",
    summary: "变更前确认备份、回退方案、客户报备和值班人员，五项都打勾再动手。",
    document_url: "https://docs.example.com/ed/change-checklist",
    tags: ["变更", "检查清单"],
    owner: "李四",
    creator: "李四",
  },
  {
    id: 3,
    kind: "info",
    days: 12,
    category: "solution",
    status: "published",
    title: "HBase 集群迁移方案",
    document_url: "https://docs.example.com/ed/hbase-migration",
    versions: ["V10.2.0", "V10.3.0", "V10.4.0"],
    tags: ["HBase", "迁移"],
    owner: "胡耀民",
    creator: "胡耀民",
  },
  {
    id: 1,
    kind: "info",
    days: 40,
    category: "notice",
    status: "archived",
    title: "V9.4.0 升级注意事项",
    summary: "V9.4.0 升级需要先停调度再升级元数据库，已整理进升级手册，这条留作记录。",
    owner: "李四",
    creator: "李四",
  },
];

let records: Row[] = [];
let seq = 20;
/** 每条记录谁看过哪一版：记录 → 人 → 版本号 */
const reads: Record<number, Record<number, number>> = {};

function source(kind: string, id: number): Row {
  if (kind === "defect") {
    const r = records.find((x) => x.id === id && x.kind === "defect") ?? fail(404, "关联记录不存在，请刷新");
    return { suggested_category: "solution", suggested_status: "evolving", kind, id, title: r.title, customer: "", environment: "", version: r.versions[0] || "", document_url: r.document_url, url: `/ops/work-tasks?tab=defects&entry_id=${id}` };
  }
  const hit = edBoardSources(kind, "", Infinity).find((s) => s.id === id) ?? INCIDENTS.find((s) => s.id === id && kind === "incident");
  return hit ?? fail(404, "关联记录不存在，请刷新");
}
const INCIDENTS: Row[] = [
  { kind: "incident", id: 31, title: "调度服务宕机 40 分钟", customer: "示例山川零售", environment: "生产环境", version: "V10.2.0", document_url: "", url: "/ops/work-tasks?tab=incidents&incident_id=31" },
  { kind: "incident", id: 29, title: "HBase 读写大面积超时", customer: "示例星河制造", environment: "测试环境", version: "V10.4.0", document_url: "", url: "/ops/work-tasks?tab=incidents&incident_id=29" },
];

function seed() {
  if (records.length) return;
  for (const s of SEEDS) {
    const updated = daysAgo(s.days, "16:20");
    const created = daysAgo(s.days + 2, "10:10");
    const r: Row = {
      id: s.id,
      revision: 1,
      kind: s.kind,
      title: s.title,
      category: s.kind === "defect" ? "defect" : s.category,
      status: s.status,
      summary: s.summary || "",
      document_url: s.document_url || "",
      versions: s.versions || [],
      affected_versions: s.affected_versions || [],
      fixed_versions: s.fixed_versions || [],
      tags: s.tags || [],
      workaround_url: s.workaround_url || "",
      tracker_url: s.tracker_url || "",
      close_reason: s.close_reason || "",
      duplicate_id: 0,
      owner_id: PEOPLE[s.owner] || 0,
      owner: s.owner,
      sources: [],
      cases: (s.cases || []).map(([customer, environment, version, ago]: [string, string, string, number], i: number) => ({
        key: `case-${s.id}-${i}`,
        customer,
        environment,
        version,
        occurred_on: bjDate(daysAgo(ago)),
        document_url: "",
        created_by: s.owner,
        created_at: daysAgo(ago, "18:00"),
      })),
      screenshots: s.screenshots || [],
      pinned: Boolean(s.pinned),
      expires_at: s.expires_in ? new Date(Date.now() + s.expires_in * 86400_000).toISOString() : null,
      created_by_id: PEOPLE[s.creator] || 0,
      created_by: s.creator,
      created_at: created,
      updated_at: updated,
      logs: [
        { actor: s.creator, action: "登记记录", at: created },
        ...(s.days < 20 ? [{ actor: s.owner, action: s.kind === "defect" ? "更新状态与版本" : "更新内容", at: updated }] : []),
      ],
    };
    records.push(r);
    if (!s.unread) reads[s.id] = Object.fromEntries(Object.values(PEOPLE).map((uid) => [uid, 1]));
  }
  for (const s of SEEDS) if (s.sources) records.find((r) => r.id === s.id)!.sources = s.sources.map((id: number) => source("defect", id));
  // #12 是升级测试环境时发现的：挂上那条升级任务，演示从关联记录直接打开任务
  const upgrade = edBoardSources("task", "升级到 V10.4.0")[0];
  if (upgrade) records.find((r) => r.id === 12)!.sources = [upgrade];
}

const unread = (r: Row, me: EdMe) => reads[r.id]?.[me.id] !== r.revision;
const view = (r: Row, me: EdMe, full = true) => {
  const v = clone(r);
  if (!full) delete v.screenshots;
  return { ...v, can_edit: canWrite(me) && (isAdmin(me) || r.created_by_id === me.id || r.owner_id === me.id), unread: unread(r, me) };
};
const active = (r: Row) => r.pinned && r.status !== "archived" && (!r.expires_at || Date.parse(r.expires_at) > Date.now());
const find = (id: number) => records.find((r) => r.id === id) ?? fail(404, "关联记录不存在，请刷新");
const isURL = (v: string) => /^https?:\/\/[^\s@]+$/.test(v);
const clean = (xs: unknown) => [...new Set((Array.isArray(xs) ? xs : []).map((x) => String(x).trim()).filter(Boolean))];

function validate(d: Row, kind: string) {
  const title = String(d.title || "").trim();
  if (!title || title.length > 200) fail(400, "请填写标题（最多200字）");
  const summary = String(d.summary || "").trim();
  if (kind === "defect" && (!summary || summary.length > 5000)) fail(400, "请描述具体问题现象（最多5000字）");
  const doc = String(d.document_url || "").trim();
  if ((kind === "info" && d.category !== "notice" && !doc) || (doc && !isURL(doc))) fail(400, "请填写有效的 http/https 文档链接");
  if (kind === "defect" && (!clean(d.versions).length || !["pending", "tracking", "fixed", "closed"].includes(d.status))) fail(400, "请选择发现版本和缺陷状态");
  if (kind === "defect" && d.status === "fixed" && !clean(d.fixed_versions).length) fail(400, "标记已修复时，请填写已验证的修复版本");
  if (kind === "info" && !["published", "evolving", "archived"].includes(d.status)) fail(400, "请选择信息状态");
}
function apply(r: Row, d: Row, me: EdMe) {
  Object.assign(r, {
    title: String(d.title).trim(),
    summary: String(d.summary || "").trim(),
    document_url: String(d.document_url || "").trim(),
    category: r.kind === "defect" ? "defect" : d.category,
    status: d.status,
    versions: clean(d.versions),
    affected_versions: clean(d.affected_versions),
    fixed_versions: clean(d.fixed_versions),
    tags: clean(d.tags),
    workaround_url: String(d.workaround_url || "").trim(),
    tracker_url: String(d.tracker_url || "").trim(),
    close_reason: r.kind === "defect" && d.status === "closed" ? d.close_reason || "not_defect" : "",
    duplicate_id: r.kind === "defect" && d.status === "closed" && d.close_reason === "duplicate" ? Number(d.duplicate_id) || 0 : 0,
    owner_id: Number(d.owner_id) || me.id,
    owner: Object.entries(PEOPLE).find(([, id]) => id === Number(d.owner_id))?.[0] || me.name,
    sources: Array.isArray(d.sources) ? clone(d.sources) : [],
    screenshots: r.kind === "defect" && Array.isArray(d.screenshots) ? clone(d.screenshots).slice(0, 4) : r.screenshots || [],
    pinned: r.kind === "info" && Boolean(d.pinned),
    expires_at: r.kind === "info" ? d.expires_at || null : null,
    updated_at: new Date().toISOString(),
  });
}

export function handleBoard(path: string, q: URLSearchParams, method: string, d: Row, me: EdMe): unknown {
  seed();
  const get = method === "GET";
  if (path === "ops/team-board" && get) {
    const kind = q.get("kind");
    if (kind !== "defect" && kind !== "info") fail(400, "板块无效");
    const s = (q.get("q") || "").trim().toLowerCase();
    const ver = (q.get("version") || "").trim();
    const rows = records
      .filter((r) => r.kind === kind)
      .filter((r) => !s || [r.title, r.summary, ...r.tags, ...r.cases.map((c: Row) => c.customer)].some((v) => String(v).toLowerCase().includes(s)))
      .filter((r) => !ver || [...r.versions, ...r.affected_versions].includes(ver))
      .filter((r) => !q.get("category") || r.category === q.get("category"))
      .filter((r) => !q.get("status") || r.status === q.get("status"))
      .filter((r) => q.get("unread") !== "1" || unread(r, me))
      .sort((a, b) => (kind === "info" ? Number(active(b)) - Number(active(a)) : 0) || Date.parse(b.updated_at) - Date.parse(a.updated_at));
    const page = Math.max(1, Number(q.get("page")) || 1);
    const size = Math.max(1, Number(q.get("page_size")) || 20);
    return ok({ items: rows.slice((page - 1) * size, page * size).map((r) => view(r, me, false)), total: rows.length, can_create: canWrite(me) });
  }
  if (path === "ops/team-board/sources" && get) {
    const kind = q.get("kind") || "";
    const s = (q.get("q") || "").trim();
    if (kind === "defect")
      return ok({ items: records.filter((r) => r.kind === "defect" && (!s || r.title.includes(s))).map((r) => source("defect", r.id)) });
    if (kind === "incident") return ok({ items: clone(INCIDENTS.filter((x) => !s || x.title.includes(s) || x.customer.includes(s))) });
    return ok({ items: edBoardSources(kind, s) });
  }
  if (path === "ops/team-board/source" && get) return ok(clone(source(q.get("kind") || "", Number(q.get("id")))));
  if (path === "ops/team-board" && method === "POST") {
    if (!canWrite(me)) fail(403, "仅运维成员可登记，创建人、负责人或管理员可编辑");
    const kind = d.kind;
    if (kind !== "defect" && kind !== "info") fail(400, "板块无效");
    validate(d, kind);
    const now = new Date().toISOString();
    const r: Row = { id: ++seq, revision: 1, kind, cases: [], created_by_id: me.id, created_by: me.name, created_at: now, logs: [{ actor: me.name, action: "登记记录", at: now }] };
    apply(r, d, me);
    records.push(r);
    return ok({ record: view(r, me), existing: false, notification_count: d.notify ? 3 : 0, warning: "" });
  }
  const one = path.match(/^ops\/team-board\/(\d+)(?:\/(cases|read|notify))?$/);
  if (one) {
    const r = find(Number(one[1]));
    const action = one[2];
    if (!action && get) return ok(view(r, me));
    if (!action && method === "PUT") {
      if (!canWrite(me) || !(isAdmin(me) || r.created_by_id === me.id || r.owner_id === me.id)) fail(403, "仅运维成员可登记，创建人、负责人或管理员可编辑");
      if (Number(d.revision) !== r.revision) fail(409, "记录已被其他人更新，请刷新后再编辑");
      validate(d, r.kind);
      const before = r.status;
      apply(r, d, me);
      r.revision++;
      r.logs.push({ actor: me.name, action: before !== r.status ? `状态改为${{ pending: "待确认", tracking: "跟进中", fixed: "已修复", closed: "已关闭", published: "已发布", evolving: "持续更新", archived: "已归档" }[r.status as string]}` : "编辑记录", at: r.updated_at });
      return ok({ record: view(r, me), existing: false, notification_count: d.notify ? 3 : 0, warning: "" });
    }
    if (action === "cases" && method === "POST") {
      if (!canWrite(me)) fail(403, "仅运维成员可登记，创建人、负责人或管理员可编辑");
      if (r.kind !== "defect") fail(400, "仅平台缺陷可以追加客户案例");
      if (Number(d.revision) !== r.revision) fail(409, "记录已被其他人更新，请刷新后再追加");
      const c = d.case || {};
      if (!String(c.customer || "").trim() || !String(c.version || "").trim() || !c.occurred_on) fail(400, "请填写客户、环境、发生版本和日期");
      const now = new Date().toISOString();
      r.cases.push({ ...clone(c), created_by: me.name, created_at: now });
      r.revision++;
      r.updated_at = now;
      r.logs.push({ actor: me.name, action: `追加客户案例：${c.customer}`, at: now });
      return ok(view(r, me));
    }
    if (action === "read" && method === "POST") {
      reads[r.id] = { ...(reads[r.id] || {}), [me.id]: Number(d.revision) || r.revision };
      return ok("ok");
    }
    if (action === "notify" && method === "POST") {
      if (r.status === "archived" || (r.expires_at && Date.parse(r.expires_at) <= Date.now())) fail(400, "已归档或已过期的记录不再通知");
      return ok({ notification_count: 3 });
    }
  }
  return fail(404, "Not Found");
}
