// 演示模式：ED运维任务的虚构数据。认领、完成、阻塞、转派、编辑、删除、批量新建、日常填报照旧系统的规则简化着算。
import { MockHttpError } from "./httpError";
import { govPickList, govTitle } from "./governanceMock";

type Row = Record<string, any>;
export type EdMe = { id: number; name: string; role: string; org_group: string };

const BJ = 8 * 3600_000;
const ok = (data: unknown) => ({ data, error: null });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fail = (status: number, msg: string): never => {
  throw new MockHttpError(status, msg);
};
/** 北京时间今天往后 n 天的 hh:mm */
const at = (days: number, hm: string) => {
  const d = new Date(Date.now() + BJ);
  d.setUTCDate(d.getUTCDate() + days);
  return new Date(`${d.toISOString().slice(0, 10)}T${hm}:00+08:00`).toISOString();
};
const bjDate = (iso: string) => new Date(Date.parse(iso) + BJ).toISOString().slice(0, 10);
const PEOPLE = ["李四", "姜瑜", "宋奔", "唐已杰", "陆宣任", "胡耀民", "林涛"];
const personId = (name: string) => PEOPLE.indexOf(name) + 1;
const isAdmin = (me: EdMe) => me.role.split(",").some((r) => ["super_admin", "ops_admin", "task_center_admin"].includes(r.trim()));

const TYPES = [
  ["ops_change", "运维变更", 10],
  ["version_upgrade", "版本升级", 20],
  ["incident_handling", "故障处理", 30],
  ["vuln_fix", "漏洞修复", 35],
  ["troubleshooting", "问题排查", 40],
  ["team_collab", "团队协作", 50],
  ["matter_communication", "事项沟通", 60],
  ["cluster_inspection", "集群巡检", 70],
  ["document_output", "文档输出", 80],
].map(([code, name, sort]) => ({ code, name, sort, enabled: true }));

/* 客户环境（版本台账里的环境实例）：版本编号对应演示的版本列表 V10.4.0=1、V10.3.0=2、V10.2.0=3、V9.4.0=4 */
const CUSTOMER_IDS: Record<string, number> = {
  示例星河制造: 1,
  示例云杉物流: 2,
  示例青岚科技: 3,
  示例远帆能源: 4,
  示例山川零售: 5,
  示例海岳汽车: 6,
  示例晨光医药: 7,
  示例云岭农业: 8,
  示例锦程供应链: 9,
  示例松石电子: 10,
  示例银杏食品: 11,
  示例白露数据: 12,
};
const VERSION_NAMES: Record<number, string> = { 1: "V10.4.0", 2: "V10.3.0", 3: "V10.2.0", 4: "V9.4.0" };
const ENVS: Row[] = (
  [
    ["示例星河制造", "生产环境", "经营", 2, true],
    ["示例星河制造", "测试环境", "经营", 1, true],
    ["示例青岚科技", "生产环境", "研发", 3, true],
    ["示例青岚科技", "生产环境", "数据中台", 3, false],
    ["示例青岚科技", "测试环境", "研发", 2, true],
    ["示例远帆能源", "生产环境", "集团", 4, true],
    ["示例远帆能源", "测试环境", "集团", 3, true],
    ["示例山川零售", "生产环境", "", 2, true],
    ["示例海岳汽车", "生产环境", "", 3, true],
    ["示例晨光医药", "生产环境", "", 2, false],
  ] as const
).map(([customer, environment, line, version, confirmed], i) => ({
  instance_id: 300 + i,
  customer_env_id: 100 + CUSTOMER_IDS[customer],
  customer_id: CUSTOMER_IDS[customer],
  customer_name: customer,
  business_line: line,
  environment,
  name: line ? `${line}${environment}` : environment,
  owner: i % 2 ? "林涛" : "胡耀民",
  current_version_id: version,
  current_version: VERSION_NAMES[version],
  revision: 3,
  confirmed,
  archived: false,
}));

const REMARKS: Record<string, string> = {
  "1:数开平台": "客户要求所有生产变更提前一天在群里报备，晚 20 点后才能操作。",
  "3:数开平台": "生产环境堡垒机需要客户运维陪同登录；升级前要给客户发变更方案。",
  "5:数开平台": "月底结账期间（每月 28 日到次月 2 日）不做任何变更。",
};

type Seed = [
  title: string,
  customer: string,
  environment: string,
  type: string,
  status: string,
  assignee: string,
  priority: string,
  due: number | null,
  hm: string,
  source: string,
  hours: number,
  creator: string,
  extra?: Row,
];
const SEEDS: Seed[] = [
  ["生产环境 Kafka 磁盘扩容", "示例星河制造", "生产环境", "运维变更", "in_progress", "李四", "P2", 1, "18:00", "ops", 0, "胡耀民", { type_fields: { impact_scope: "扩容期间消费延迟可能升高", business_line: "经营" }, description: "客户 Kafka 三台 broker 磁盘使用率超过 85%，按扩容方案挂载新盘并迁移分区。" }],
  ["生产环境升级到 V10.3.0", "示例青岚科技", "生产环境", "版本升级", "published", "", "P1", 2, "21:00", "ops", 0, "李四", { type_fields: { current_version: "V10.2.0", target_version: "V10.3.0", business_line: "研发" }, description: "测试环境已验证 V10.3.0，客户确认本周升级生产。" }],
  ["HDFS NameNode 主备切换演练", "示例远帆能源", "测试环境", "运维变更", "blocked", "林涛", "P2", -1, "17:00", "ops", 0, "胡耀民", { block_reason: "等客户开通堡垒机权限，客户运维说明天下午给。", blocked_at: at(-1, "15:20"), governance_id: 41, governance_title: "HDFS 小文件治理" }],
  ["调度任务大面积延迟排查", "示例山川零售", "生产环境", "问题排查", "in_progress", "林涛", "P1", 0, "09:00", "ops", 0, "李四", { description: "早上 7 点后调度任务排队超过 200 个，客户报表出不来。" }],
  ["Log4j 漏洞修复", "示例海岳汽车", "生产环境", "漏洞修复", "published", "", "P2", 5, "18:00", "ops", 0, "胡耀民", { type_fields: { vuln_id: "CVE-2021-44228" } }],
  ["季度集群巡检", "示例晨光医药", "生产环境", "集群巡检", "in_progress", "李四", "P3", 0, "20:00", "ops", 0, "胡耀民"],
  ["Spark 作业 OOM 故障处理", "示例云岭农业", "生产环境", "故障处理", "completed", "胡耀民", "P1", -1, "12:00", "ops", 3, "李四", { type_fields: { severity: "严重", resolved_at: "" }, outcome_note: "调大 executor 内存并拆分大宽表任务，夜间批次已恢复。", completed_at: at(-1, "11:40") }],
  ["测试环境部署手册整理", "示例锦程供应链", "测试环境", "文档输出", "published", "", "P3", 6, "18:00", "ops", 0, "李四"],
  ["Impala 升级前沟通", "示例松石电子", "生产环境", "事项沟通", "completed", "李四", "P3", -2, "18:00", "ops", 1, "李四", { outcome_note: "和客户确认了升级窗口和回退方案。", completed_at: at(-2, "16:10") }],
  ["元数据库主从延迟", "示例银杏食品", "生产环境", "问题排查", "blocked", "李四", "P2", 3, "18:00", "ops", 0, "胡耀民", { block_reason: "等客户 DBA 确认维护窗口。", blocked_at: at(-1, "10:05") }],
  ["生产环境证书更新", "示例白露数据", "生产环境", "运维变更", "in_progress", "胡耀民", "P2", -3, "18:00", "ops", 0, "李四", { governance_id: 43, governance_title: "生产环境证书到期巡检" }],
  ["跨团队联调排期", "示例云杉物流", "测试环境", "团队协作", "published", "", "P3", 10, "18:00", "ops", 0, "胡耀民"],
  ["测试环境升级到 V10.4.0", "示例星河制造", "测试环境", "版本升级", "completed", "林涛", "P2", -4, "18:00", "ops", 2, "李四", { type_fields: { current_version: "V10.3.0", target_version: "V10.4.0", business_line: "经营" }, outcome_note: "升级完成，冒烟用例全部通过。", completed_at: at(-4, "17:30") }],
  ["Ranger 权限策略梳理", "示例青岚科技", "生产环境", "运维变更", "in_progress", "林涛", "P3", 4, "18:00", "ops", 0, "林涛", { customer_complaint_note: "" }],
  ["有数BI 报表服务重启", "示例云杉物流", "生产环境", "运维变更", "completed", "胡耀民", "P3", -1, "18:00", "ops", 0.5, "胡耀民", { product_type: "有数BI", outcome_note: "重启后报表恢复。", completed_at: at(-1, "14:00") }],
];
/** 日常任务填报补录的已完成工作：[几天前, 客户, 环境, 类型, 标题, 工时, 填报人] */
const REPORTS: [number, string, string, string, string, number, string][] = [
  [0, "示例星河制造", "生产环境", "问题排查", "Hive 查询变慢排查", 2, "胡耀民"],
  [0, "示例远帆能源", "测试环境", "运维变更", "测试环境数据库添加注释", 1, "林涛"],
  [-1, "示例青岚科技", "生产环境", "集群巡检", "磁盘空间处理", 0.5, "林涛"],
  [-1, "示例山川零售", "生产环境", "问题排查", "血缘问题处理", 1, "李四"],
  [-2, "示例海岳汽车", "生产环境", "运维变更", "Azkaban 执行节点扩容", 5, "胡耀民"],
  [-3, "示例晨光医药", "测试环境", "事项沟通", "和客户确认下季度巡检安排", 1, "李四"],
  [-5, "示例白露数据", "生产环境", "问题排查", "计算节点文件句柄告警", 1.5, "林涛"],
];

/** 团队分析用的近两个月历史（日常填报和已完成的计划任务）：[类型, 标题, 工时下限, 工时上限]；问题类标题里带旧系统高频问题的关键词 */
const HISTORY: [string, string, number, number][] = [
  ["问题排查", "Kafka 磁盘空间不足告警处理", 1, 4],
  ["问题排查", "Hive 查询超时排查", 1, 3],
  ["故障处理", "HiveServer2 重启后启动失败", 2, 6],
  ["问题排查", "Ranger 权限同步失败", 1, 3],
  ["故障处理", "Spark 任务内存溢出 OOM 处理", 2, 5],
  ["问题排查", "调度任务延迟排查", 1, 3],
  ["问题排查", "数据导入任务失败排查", 1, 2],
  ["漏洞修复", "安全扫描漏洞修复", 2, 4],
  ["集群巡检", "例行集群巡检", 1, 2],
  ["事项沟通", "升级窗口与客户沟通", 0.5, 1],
  ["文档输出", "部署手册更新", 1, 3],
  ["运维变更", "Yarn 队列配置调整", 0.5, 2],
  ["团队协作", "新人带教与问题复盘", 1, 2],
  ["版本升级", "ED 小版本升级", 3, 6],
];
/** 运维人员负责的客户（客户负责情况）：人 → 客户 */
const OWNERS: Record<string, string[]> = {
  李四: ["示例星河制造", "示例山川零售", "示例晨光医药", "示例松石电子"],
  林涛: ["示例远帆能源", "示例青岚科技", "示例白露数据"],
  胡耀民: ["示例海岳汽车", "示例云岭农业", "示例云杉物流", "示例青岚科技"],
  姜瑜: ["示例锦程供应链", "示例银杏食品"],
  宋奔: ["示例星河制造"],
  唐已杰: [],
  陆宣任: [],
};

let tasks: Row[] = [];
let logs: Row[] = [];
let seq = 800;
let logSeq = 5000;
const log = (taskId: number, action: string, operator: string, note = "", when = new Date().toISOString()) =>
  logs.push({ id: ++logSeq, task_id: taskId, action, operator, note, created_at: when });

function seed() {
  if (tasks.length) return;
  for (const [title, customer, environment, type, status, assignee, priority, due, hm, source, hours, creator, extra] of SEEDS) {
    const id = ++seq;
    const created = at(-6 - (id % 5), "10:30");
    const t: Row = {
      id,
      title: `${customer.replace("示例", "")} ${title}`,
      description: "",
      task_type: type,
      priority,
      status,
      assignee,
      customer_name: customer,
      product_type: "ED平台",
      environment,
      type_fields: {},
      due_at: due === null ? null : at(due, hm),
      original_due_at: null,
      due_history: [],
      management: {},
      actual_hours: hours,
      block_reason: "",
      blocked_at: null,
      outcome_note: "",
      outcome_url: "",
      governance_id: 0,
      governance_title: "",
      source,
      created_by: creator,
      created_by_id: personId(creator),
      created_at: created,
      updated_at: at(-1, "09:00"),
      started_at: assignee ? at(-5, "09:30") : null,
      completed_at: null,
      ...clone(extra ?? {}),
    };
    if (id % 4 === 0 && t.due_at) {
      t.original_due_at = at((due ?? 0) - 2, hm);
      t.due_history = [{ from: t.original_due_at, to: t.due_at, changed_at: at(-3, "11:00"), operator: creator, reason: "客户把维护窗口往后挪了两天" }];
    }
    tasks.push(t);
    log(id, "create", creator, "", created);
    if (assignee && assignee !== creator) log(id, "claim", assignee, "", at(-5, "09:30"));
    if (status === "blocked") log(id, "block", assignee, t.block_reason, t.blocked_at);
    if (status === "completed") log(id, "complete", assignee, t.outcome_note, t.completed_at);
  }
  // 已经解除过的阻塞（阻塞历史里看得到）：[任务标题, 阻塞时间, 原因, 解除时间（空的就是随任务完成结束）]
  for (const [title, from, reason, to] of [
    ["Spark 作业 OOM 故障处理", at(-2, "10:05"), "等客户确认能否临时停掉夜间批次。", at(-2, "15:40")],
    ["测试环境升级到 V10.4.0", at(-6, "14:10"), "客户测试环境磁盘不够，等扩容。", ""],
  ] as const) {
    const t = tasks.find((x) => x.title.endsWith(title));
    if (!t) continue;
    log(t.id, "block", t.assignee, reason, from);
    if (to) log(t.id, "unblock", t.assignee, "", to);
  }
  for (const [days, customer, environment, type, title, hours, who] of REPORTS) {
    const id = ++seq;
    const done = at(days, "18:00");
    tasks.push({
      id,
      title,
      description: "",
      task_type: type,
      priority: "P3",
      status: "completed",
      assignee: who,
      customer_name: customer,
      product_type: "ED平台",
      environment,
      type_fields: {},
      due_at: null,
      original_due_at: null,
      due_history: [],
      management: {},
      actual_hours: hours,
      block_reason: "",
      blocked_at: null,
      outcome_note: title,
      outcome_url: "",
      governance_id: 0,
      governance_title: "",
      source: "daily_report",
      created_by: who,
      created_by_id: personId(who),
      created_at: at(days, "19:10"),
      updated_at: at(days, "19:10"),
      started_at: done,
      completed_at: done,
    });
    log(id, "report", who, "", at(days, "19:10"));
  }
  seedHistory();
}

/** 近 60 天的完成记录：按人、按工作日固定生成（每次打开演示都一样）；每 4 条里有 1 条是带截止时间的计划任务，个别超期完成 */
function seedHistory() {
  let r = 20261209;
  const rand = () => ((r = (r * 1103515245 + 12345) % 2147483648) / 2147483648);
  const customers = Object.keys(CUSTOMER_IDS);
  const workers = ["李四", "林涛", "胡耀民", "姜瑜", "宋奔", "唐已杰"];
  let n = 0;
  for (let days = -60; days <= -1; days++) {
    const date = bjDate(at(days, "12:00"));
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (const who of workers) {
      if (rand() > (who === "唐已杰" ? 0.35 : 0.62)) continue;
      const [type, title, lo, hi] = HISTORY[Math.floor(rand() * HISTORY.length)];
      const customer = customers[Math.floor(rand() * customers.length)];
      const hours = Math.round((lo + rand() * (hi - lo)) * 2) / 2;
      const done = at(days, rand() > 0.5 ? "17:30" : "11:00");
      const planned = ++n % 4 === 0;
      const id = ++seq;
      tasks.push({
        id,
        title: `${customer.replace("示例", "")} ${title}`,
        description: "",
        task_type: type,
        priority: "P3",
        status: "completed",
        assignee: who,
        customer_name: customer,
        product_type: "ED平台",
        environment: rand() > 0.3 ? "生产环境" : "测试环境",
        // 版本升级：一半登记了原版本和目标版本（版本台账「待核实任务」里核实时带出来），一半没登记
        type_fields: type === "版本升级" && n % 2 ? { current_version: "V10.2.0", target_version: "V10.3.0" } : {},
        due_at: planned ? at(days - (n % 12 === 0 ? 5 : 0), "18:00") : null,
        original_due_at: null,
        due_history: [],
        // 偶尔有一条做完了但客户投诉的（目标看板的「正常交付完成率」不算它）
        management: planned && n % 40 === 0 ? { customer_complaint: true, complaint_note: "客户反馈处理后报表仍偶发变慢，要求再排查一次" } : {},
        actual_hours: hours,
        block_reason: "",
        blocked_at: null,
        outcome_note: `${title}已处理，客户确认恢复。`,
        outcome_url: "",
        governance_id: 0,
        governance_title: "",
        source: planned ? "ops" : "daily_report",
        created_by: who,
        created_by_id: personId(who),
        created_at: at(days - (planned ? 7 : 0), planned ? "10:00" : "19:10"),
        updated_at: done,
        started_at: done,
        completed_at: done,
      });
      log(id, planned ? "complete" : "report", who, "", done);
    }
  }
  // 两条拖了很久还没做完的计划任务（逾期、个人逾期率里看得到）
  for (const [title, customer, who, due] of [
    ["生产环境 HBase 表合并", "示例锦程供应链", "姜瑜", -12],
    ["集群监控告警规则梳理", "示例晨光医药", "宋奔", -8],
  ] as const) {
    const t = newTask({ title: `${customer.replace("示例", "")} ${title}`, customer_name: customer, assignee: who, environment: "生产环境", task_type: "运维变更", due_at: at(due, "18:00"), priority: "P2" }, { id: personId("胡耀民"), name: "胡耀民", role: "ops_admin", org_group: "运维组" }, "ops");
    Object.assign(t, { created_at: at(due - 10, "10:00"), started_at: at(due - 9, "09:30") });
    tasks.push(t);
    log(t.id, "create", "胡耀民", "", t.created_at);
  }
  // 待协调：两条在办任务标了影响、依赖方、下一步
  const byTitle = (s: string) => tasks.find((t) => t.title.endsWith(s));
  const coord = [
    ["调度任务大面积延迟排查", { impact: "客户早报表出不来，业务方在催", dependency: "客户运维（开调度节点权限）", next_step: "拿到权限后扩一台调度执行节点" }],
    ["元数据库主从延迟", { impact: "主从切换演练要推迟", dependency: "客户 DBA", next_step: "确认维护窗口后重做主从同步" }],
  ] as const;
  for (const [title, c] of coord) {
    const t = byTitle(title);
    if (t) t.management = { ...t.management, coordination: { ...c } };
  }
  // 改进任务：一条针对高耗时任务，一条针对高频问题「资源容量」
  const oom = byTitle("Spark 作业 OOM 故障处理");
  const improve = (who: string, title: string, customer: string, done: boolean, sources: Row[], measure: string, result = "") => {
    const t = newTask({ title, customer_name: customer, assignee: who, environment: "生产环境", task_type: "运维变更", due_at: at(done ? -2 : 6, "18:00") }, { id: personId(who), name: who, role: "", org_group: "运维组" }, "ops");
    t.status = done ? "completed" : "in_progress";
    t.created_at = at(-9, "10:00");
    t.started_at = at(-9, "10:30");
    if (done) Object.assign(t, { completed_at: at(-3, "16:00"), actual_hours: 4, outcome_note: result });
    t.management = { improvement_sources: sources, improvement_measure: measure, improvement_result: result };
    tasks.push(t);
    log(t.id, "create", who, "", t.created_at);
  };
  if (oom) improve("胡耀民", "云岭农业 夜间批次大宽表任务拆分", "示例云岭农业", false, [{ task_id: oom.id }], "把夜间 3 个大宽表任务拆成按分区跑，单任务内存上限 8G。");
  improve("李四", "磁盘水位告警阈值统一调整", "示例星河制造", true, [{ issue: "资源容量", confirmation: "近两个月磁盘、内存类问题反复出现。" }], "各客户磁盘告警从 90% 提前到 80%，并加每周容量巡检。", "调整后两周内没有再出现磁盘写满。");
}

const isOverdue = (t: Row) => Boolean(t.due_at) && t.status !== "completed" && t.status !== "blocked" && Date.parse(t.due_at) < Date.now();
const hasAssignee = (t: Row, name: string) =>
  String(t.assignee || "")
    .split(/[、,，]/)
    .map((s) => s.trim())
    .includes(name);
function inRange(iso: string | null | undefined, start: string | null, end: string | null) {
  if (!start && !end) return true;
  if (!iso) return false;
  const d = bjDate(iso);
  return (!start || d >= start) && (!end || d <= end);
}
function filtered(q: URLSearchParams, me: EdMe) {
  const has = (k: string) => (q.get(k) || "").trim();
  const like = (v: unknown, s: string) => String(v ?? "").toLowerCase().includes(s.toLowerCase());
  return tasks.filter((t) => {
    if (has("task_id") && String(t.id) !== has("task_id")) return false;
    if (has("q") && ![t.title, t.description, t.customer_name, t.outcome_note].some((v) => like(v, has("q")))) return false;
    if (has("status") && t.status !== has("status")) return false;
    if (has("task_type") && t.task_type !== has("task_type")) return false;
    if (has("priority") && t.priority !== has("priority")) return false;
    if (has("assignee") && !(q.get("assignee_exact") === "1" ? hasAssignee(t, has("assignee")) : like(t.assignee, has("assignee")))) return false;
    if (has("customer_name") && !(q.get("customer_exact") === "1" ? t.customer_name === has("customer_name") : like(t.customer_name, has("customer_name")))) return false;
    if (has("source") && (t.source || "ops") !== has("source")) return false;
    if (has("product_type") && t.product_type !== has("product_type")) return false;
    if (has("environment") && !like(t.environment, has("environment"))) return false;
    if (q.get("overdue") === "1" && !isOverdue(t)) return false;
    if (q.get("active_only") === "1" && t.status === "completed") return false;
    if (q.get("completed_recorded") === "1" && !t.completed_at) return false;
    if (q.get("scope") === "mine" && !hasAssignee(t, me.name) && t.created_by_id !== me.id) return false;
    if (!inRange(t.created_at, q.get("created_start"), q.get("created_end"))) return false;
    if (!inRange(t.due_at, q.get("due_start"), q.get("due_end"))) return false;
    if (!inRange(t.completed_at, q.get("completed_start"), q.get("completed_end"))) return false;
    return true;
  });
}
function find(id: number) {
  const t = tasks.find((x) => x.id === id);
  if (!t) fail(404, "task not found");
  return t as Row;
}
const canEdit = (t: Row, me: EdMe) => isAdmin(me) || t.created_by_id === me.id;
const touch = (t: Row) => (t.updated_at = new Date().toISOString());

function newTask(d: Row, me: EdMe, source: string): Row {
  const assignee = String(d.assignee || "").trim();
  const now = new Date().toISOString();
  return {
    id: ++seq,
    title: String(d.title || "").trim(),
    description: String(d.description || "").trim(),
    task_type: String(d.task_type || "").trim(),
    priority: d.priority || "P3",
    status: assignee ? "in_progress" : "published",
    assignee,
    customer_name: String(d.customer_name || "").trim(),
    product_type: d.product_type || "ED平台",
    environment: d.environment || "",
    type_fields: d.type_fields || {},
    due_at: d.due_at || null,
    original_due_at: null,
    due_history: [],
    management: {},
    actual_hours: 0,
    block_reason: "",
    blocked_at: null,
    outcome_note: "",
    outcome_url: "",
    governance_id: d.governance_id || 0,
    governance_title: govTitle(Number(d.governance_id) || 0),
    source,
    created_by: me.name,
    created_by_id: me.id,
    created_at: now,
    updated_at: now,
    started_at: assignee ? now : null,
    completed_at: null,
  };
}

/* 任务类型管理：校验和报错照旧系统（英文原因由页面换成中文）；只有任务管理员能改；在用的类型不能删 */
const TYPE_CODE = /^[a-z][a-z0-9_]{1,63}$/;
function handleTypes(path: string, q: URLSearchParams, method: string, d: Row, me: EdMe): unknown {
  if (path === "ops/work-task-types" && method === "GET")
    return ok({ items: clone(TYPES.filter((t) => t.enabled || q.get("include_disabled") === "1").sort((a, b) => Number(a.sort) - Number(b.sort))) });
  if (!isAdmin(me)) fail(403, "forbidden");
  const name = String(d.name ?? "").trim();
  const sort = Number(d.sort ?? 0);
  if (path === "ops/work-task-types" && method === "POST") {
    const code = String(d.code ?? "").trim();
    if (!TYPE_CODE.test(code) || !name || name === "日常任务") fail(400, "invalid work task type payload");
    if (TYPES.some((t) => t.code === code)) fail(409, "work task type code already exists");
    const t = { code, name, sort, enabled: d.enabled !== false };
    TYPES.push(t);
    return ok(t);
  }
  const code = decodeURIComponent(path.slice("ops/work-task-types/".length));
  const t = TYPES.find((x) => x.code === code);
  if (method === "PUT") {
    if (!name || name === "日常任务") fail(400, "invalid work task type payload");
    if (!t) fail(404, "work task type not found");
    Object.assign(t!, { name, sort, enabled: d.enabled !== false });
    return ok({ ...t });
  }
  if (method === "DELETE") {
    if (!t) fail(404, "work task type not found");
    if (tasks.some((x) => x.task_type === t!.name)) fail(409, "work task type is in use");
    TYPES.splice(TYPES.indexOf(t!), 1);
    return ok({ deleted: true });
  }
  return undefined;
}

export function handleEdTasks(path: string, q: URLSearchParams, method: string, d: Row, me: EdMe): unknown {
  seed();
  const get = method === "GET";
  if (path.startsWith("ops/work-task-types")) return handleTypes(path, q, method, d, me);
  if (path === "ops/work-task-stats" && get) {
    const rows = filtered(q, me);
    const count = (s: string) => rows.filter((t) => t.status === s).length;
    return ok({ pending: count("published"), in_progress: count("in_progress"), blocked: count("blocked"), overdue: rows.filter(isOverdue).length });
  }
  if (path === "customer-envs/remark" && get) {
    const id = Number(q.get("customer_id")),
      product = q.get("product_type") || "";
    return ok({ customer_id: id, product_type: product, remark: REMARKS[`${id}:${product}`] || "" });
  }

  if (path === "ops/work-tasks" && get) {
    const rows = filtered(q, me);
    const by = q.get("sort_by") === "due_at" ? "due_at" : "created_at";
    const dir = q.get("sort_order") === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (!a[by] !== !b[by]) return a[by] ? -1 : 1;
      return (Date.parse(a[by] || 0) - Date.parse(b[by] || 0)) * dir || (b.id - a.id) * dir;
    });
    const page = Math.max(1, Number(q.get("page")) || 1),
      size = Math.max(1, Number(q.get("page_size")) || 20);
    return ok({ items: clone(rows.slice((page - 1) * size, page * size)), total: rows.length });
  }
  // 团队分析「关联改进任务 → 新建改进任务」：单条新建，带改进来源和措施
  if (path === "ops/work-tasks" && method === "POST") {
    if (!String(d.title || "").trim() || !d.customer_name || !d.environment || !d.task_type) fail(400, "invalid task payload");
    const t = newTask(d, me, "ops");
    if (d.management) t.management = { improvement_sources: d.management.improvement_sources || [], improvement_measure: d.management.improvement_measure || "" };
    tasks.push(t);
    log(t.id, "create", me.name);
    return ok(clone(t));
  }
  if (path === "ops/work-tasks/batch" && method === "POST") {
    const items = Array.isArray(d.items) ? d.items : [];
    if (!items.length || items.length > 50) fail(400, "invalid task payload");
    for (const it of items) if (!String(it.title || "").trim() || !it.customer_name || !it.environment || !it.task_type || !it.due_at) fail(400, "invalid task payload");
    for (const it of items) {
      const t = newTask(it, me, "ops");
      tasks.push(t);
      log(t.id, "create", me.name);
    }
    return ok({ created: items.length });
  }
  if (path === "ops/work-tasks/report" && method === "POST") {
    if (!isAdmin(me) && me.org_group !== "运维组") fail(403, "forbidden");
    const items: Row[] = Array.isArray(d.items) ? d.items : [];
    const out: Row[] = [];
    items.forEach((it, i) => {
      const missing = !String(it.title || "").trim() || !it.customer_name || !it.environment || !it.task_type || !(Number(it.actual_hours) > 0) || !it.completed_date;
      if (missing) {
        out.push({ row: i + 1, title: it.title || "", ok: false, error: "必填项没填全" });
        return;
      }
      const t = newTask({ ...it, assignee: me.name, product_type: d.product_type }, me, "daily_report");
      const done = new Date(`${it.completed_date}T18:00:00+08:00`).toISOString();
      Object.assign(t, { status: "completed", actual_hours: Number(it.actual_hours), outcome_note: it.outcome_note || "", outcome_url: it.outcome_url || "", started_at: done, completed_at: done });
      tasks.push(t);
      log(t.id, "report", me.name);
      out.push({ row: i + 1, title: t.title, ok: true, id: t.id });
    });
    const created = out.filter((o) => o.ok).length;
    return ok({ created, failed: out.length - created, items: out });
  }

  const m = path.match(/^ops\/work-tasks\/(\d+)(?:\/(logs|claim|complete|block|unblock|transfer|coordination|improvement))?$/);
  if (!m) fail(404, "Not Found");
  const t = find(Number(m![1]));
  const action = m![2] || "";
  if (!action && get) return ok(clone(t));
  if (action === "logs" && get) return ok({ items: clone(logs.filter((l) => l.task_id === t.id)) });
  if (!action && method === "DELETE") {
    if (!isAdmin(me)) fail(403, "forbidden");
    tasks = tasks.filter((x) => x.id !== t.id);
    log(t.id, "delete", me.name);
    return ok("ok");
  }
  if (!action && method === "PUT") {
    if (!canEdit(t, me)) fail(403, "forbidden");
    const assignee = String(d.assignee ?? t.assignee).trim();
    if ((d.due_at || null) !== (t.due_at || null)) {
      if (!String(d.due_change_reason || "").trim()) fail(400, "修改截止时间需要填写原因");
      t.original_due_at = t.original_due_at || t.due_at;
      t.due_history = [...(t.due_history || []), { from: t.due_at, to: d.due_at || null, changed_at: new Date().toISOString(), operator: me.name, reason: d.due_change_reason }];
    }
    for (const k of ["title", "description", "task_type", "priority", "customer_name", "product_type", "environment", "type_fields", "due_at", "outcome_note", "outcome_url"]) if (k in d) t[k] = d[k];
    if ("actual_hours" in d && t.status === "completed") t.actual_hours = Number(d.actual_hours) || 0;
    t.governance_id = Number(d.governance_id) || 0;
    t.governance_title = govTitle(t.governance_id);
    if (t.status === "published" && assignee) t.status = "in_progress";
    else if (t.status === "in_progress" && !assignee) t.status = "published";
    t.assignee = assignee;
    touch(t);
    log(t.id, "update", me.name);
    return ok(clone(t));
  }
  // 标记需协调、关联改进：负责人或能编辑的人可改（同旧系统）
  if ((action === "coordination" || action === "improvement") && method === "PUT") {
    if (!canEdit(t, me) && !hasAssignee(t, me.name)) fail(403, "forbidden");
    if (action === "coordination") {
      if (t.status === "completed") fail(409, "invalid task status transition");
      t.management = { ...t.management, coordination: d.coordination || null };
      log(t.id, "coordination", me.name, d.coordination ? `影响：${d.coordination.impact}；依赖方：${d.coordination.dependency}；下一步：${d.coordination.next_step}` : "取消待协调标记");
    } else {
      const sources: Row[] = [...(t.management?.improvement_sources || [])];
      for (const s of d.sources || []) {
        if (s.task_id === t.id) fail(400, "改进任务不能关联自身");
        const i = sources.findIndex((o) => (o.task_id || 0) === (s.task_id || 0) && (o.issue || "") === (s.issue || "") && (o.incident_id || 0) === (s.incident_id || 0) && (o.retrospective_id || 0) === (s.retrospective_id || 0));
        if (i >= 0) sources[i] = s;
        else sources.push(s);
      }
      t.management = { ...t.management, improvement_sources: sources, improvement_measure: String(d.measure || "").trim(), improvement_result: String(d.result || "").trim() };
      log(t.id, "improvement", me.name, `措施：${d.measure || ""}；结果：${d.result || ""}`);
    }
    touch(t);
    return ok("ok");
  }
  if (method !== "POST") fail(404, "Not Found");
  if (action === "claim") {
    if (t.status !== "published" || t.assignee) fail(409, "task already claimed");
    Object.assign(t, { status: "in_progress", assignee: me.name, started_at: new Date().toISOString() });
  } else if (action === "complete") {
    if (t.status !== "in_progress") fail(409, "invalid task status transition");
    if (!(Number(d.actual_hours) > 0)) fail(400, "invalid task payload");
    Object.assign(t, { status: "completed", actual_hours: Number(d.actual_hours), outcome_note: d.outcome_note, outcome_url: d.outcome_url || "", completed_at: new Date().toISOString() });
    if (d.governance_id) Object.assign(t, { governance_id: d.governance_id, governance_title: govTitle(Number(d.governance_id)) });
    if (d.customer_complaint) t.management = { ...t.management, customer_complaint: true, complaint_note: d.complaint_note || "" };
  } else if (action === "block") {
    if (t.status === "completed" || t.status === "blocked") fail(409, "invalid task status transition");
    if (!String(d.reason || "").trim()) fail(400, "invalid task payload");
    Object.assign(t, { status: "blocked", block_reason: d.reason, blocked_at: new Date().toISOString() });
  } else if (action === "unblock") {
    if (t.status !== "blocked") fail(409, "invalid task status transition");
    Object.assign(t, { status: t.assignee ? "in_progress" : "published", block_reason: "", blocked_at: null });
  } else if (action === "transfer") {
    if (!canEdit(t, me)) fail(403, "forbidden");
    if (t.status === "completed") fail(409, "invalid task status transition");
    const to = String(d.assignee || "").trim();
    if (!to) fail(400, "invalid task payload");
    log(t.id, "transfer", me.name, `${t.assignee || "未指派"} → ${to}`);
    Object.assign(t, { assignee: to, status: t.status === "published" ? "in_progress" : t.status });
    touch(t);
    return ok(clone(t));
  } else fail(404, "Not Found");
  touch(t);
  log(t.id, action, me.name, action === "block" ? d.reason : action === "complete" ? d.outcome_note : "");
  return ok(clone(t));
}

/** 平台缺陷、公共信息「关联已有记录」挑选用：运维任务、运维治理的简要信息（字段同旧系统 /ops/team-board/sources）。挑选列表最多 20 条；limit 传 Infinity 时在全部里按编号找（打开某条来源记录用） */
export function edBoardSources(kind: string, q: string, limit = 20): Row[] {
  seed();
  const s = q.trim();
  if (kind === "task")
    return [...tasks]
      .sort((a, b) => b.id - a.id)
      .filter((t) => !s || t.title.includes(s) || t.customer_name.includes(s))
      .slice(0, limit)
      .map((t) => ({
        suggested_category: "solution",
        suggested_status: "evolving",
        kind: "task",
        id: t.id,
        title: t.title,
        customer: t.customer_name,
        environment: t.environment,
        version: t.type_fields?.target_version || "",
        document_url: t.outcome_url || "",
        url: `/ops/work-tasks?task_id=${t.id}`,
      }));
  if (kind === "governance")
    return govPickList(s).map((g) => ({
      suggested_category: "procedure",
      suggested_status: "evolving",
      kind: "governance",
      id: g.id,
      title: g.title,
      customer: "",
      environment: "",
      version: "",
      document_url: "",
      url: `/ops/work-tasks?tab=governance&governance_id=${g.id}`,
    }));
  return [];
}

/* 故障与投诉的「跟进与方案」用：跟进任务记在任务的 management.improvement_sources 里（同旧系统） */
const retroOf = (t: Row, retroId: number) => (t.management?.improvement_sources || []).some((s: Row) => s.retrospective_id === retroId);
/** 关联到某条跟进记录的任务 */
export function edRetroTasks(retroId: number): Row[] {
  seed();
  return clone(tasks.filter((t) => retroOf(t, retroId)));
}
/** 跟进记录「保存并创建跟进任务」：照旧系统建一条「复盘改进：标题」任务；done 为演示里已完成的跟进 */
export function edAddRetroTask(rt: Row, me: EdMe, environment: string, done = false): Row {
  seed();
  const t = newTask(
    { title: `复盘改进：${rt.title}`, description: rt.improvement, task_type: "incident_handling", priority: rt.severity, customer_name: rt.customer_name, assignee: rt.follow_up_owner, environment, due_at: rt.due_date },
    me,
    "ops",
  );
  t.management = { improvement_sources: [{ retrospective_id: rt.id }], improvement_measure: rt.improvement };
  if (done) Object.assign(t, { status: "completed", completed_at: at(-1, "17:20"), outcome_note: "已按文档调整并观察三天，未再出现。" });
  tasks.push(t);
  log(t.id, "create", me.name, "");
  return clone(t);
}
/** 「已经有任务？直接关联」：同客户、同环境的 ED 任务 */
export function edLinkRetroTask(taskId: number, rt: Row, environment: string) {
  seed();
  const t = tasks.find((x) => x.id === taskId);
  if (!t || t.product_type !== "ED平台" || t.customer_name !== rt.customer_name) fail(400, "请选择同客户的ED运维任务");
  if (environment && t!.environment !== environment) fail(400, "任务环境与复盘执行环境不一致");
  const sources = t!.management?.improvement_sources || [];
  if (!retroOf(t!, rt.id)) t!.management = { ...(t!.management || {}), improvement_sources: [...sources, { retrospective_id: rt.id }] };
  touch(t!);
}

/* 运维治理用（governanceMock）：取任务、按治理建计划任务、客户环境、阻塞记录 */
/** 某条任务（不存在或已删除时为空） */
export function edTask(id: number): Row | undefined {
  seed();
  const t = tasks.find((x) => x.id === id);
  return t ? clone(t) : undefined;
}
/** 按条件找任务 */
export function edTasksWhere(pred: (t: Row) => boolean): Row[] {
  seed();
  return clone(tasks.filter(pred));
}
/** 治理建计划任务：进行中，负责人、客户、环境、截止都由治理带入 */
export function edAddGovTask(d: Row, me: EdMe): Row {
  seed();
  const t = newTask({ priority: "P3", ...d }, me, "ops");
  t.status = "in_progress";
  t.started_at = t.created_at;
  tasks.push(t);
  log(t.id, "create", me.name);
  return clone(t);
}
/** 客户的具体环境（版本台账） */
export const edEnvironmentsOf = (customer: string): Row[] => clone(ENVS.filter((e) => e.customer_name === customer));
/** 目标看板（dashboardMock）：版本台账里的全部具体环境 */
export const edEnvironments = (): Row[] => clone(ENVS);
/** 版本台账（versionsMock）：直接读写这份环境，任务里选环境、目标看板看到的跟着变 */
export const edEnvRows = (): Row[] => ENVS;
/** 演示客户：名称 → 编号 */
export const edCustomers = (): [string, number][] => Object.entries(CUSTOMER_IDS);
/** 团队分析（teamMock）：客户负责情况 */
export const edOwners = () => clone(OWNERS);
/** 阻塞、解除、完成的操作记录，按时间先后 */
export function edBlockLogs(): Row[] {
  seed();
  return clone(logs.filter((l) => ["block", "unblock", "complete"].includes(l.action)).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)));
}
