// 演示模式里的运营看板：虚构的提问记录（固定随机种子，每次打开一样），不连真实数据。
import type { AssignmentSnapshot, Entry, Feedback, Snapshot, SyncStatus, Team } from "../ops/data";
import { addDays, beijingDate } from "../ops/data";

let seed = 20261130;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];

const INTERNAL = ["姜瑜", "宋奔", "唐已杰", "史明源", "王能博", "陆宣任", "过靖康"];
const CUSTOMERS: Record<Team, string[]> = {
  bi: ["示例银行", "示例证券", "示例制造", "示例零售", "示例保险", "示例地产", "示例物流"],
  platform: ["示例能源", "示例汽车", "示例医药", "示例电力", "示例航空"],
};
const QUESTIONS = [
  "仪表板里的交叉表怎么设置合计行？",
  "数据集定时更新失败，报错 connection reset，怎么排查？",
  "如何给不同部门的用户设置行级权限？",
  "知数里自然语言提问没有返回图表，是哪里配置不对？",
  "离线任务依赖上游表，上游延迟时下游怎么自动等待？",
  "图表导出 Excel 时数字格式丢失怎么办？",
  "数据源连接 Hive 时提示 Kerberos 认证失败",
  "怎么把报告定时推送到 POPO 群？",
];

const today = beijingDate();
const START = addDays(today, -62);
const entries: Entry[] = [];
const answers: Record<string, Record<string, { text: string; truncated: boolean }>> = {};
let id = 0;
for (let d = START; d < today; d = addDays(d, 1)) {
  const weekday = new Date(d + "T00:00:00Z").getUTCDay();
  const count = Math.round((weekday === 0 || weekday === 6 ? 25 : 120) * (0.7 + rand() * 0.6) * (1 + (Date.parse(d) - Date.parse(START)) / 86400000 / 120));
  for (let i = 0; i < count; i++) {
    const team: Team = rand() < 0.62 ? "bi" : "platform";
    const external = rand() < 0.48;
    const name = external ? pick(CUSTOMERS[team]) : pick(INTERNAL);
    const r = rand();
    const feedback: Feedback = r < 0.16 ? "positive" : r < 0.22 ? "negative" : "none";
    const h = String(9 + Math.floor(rand() * 10)).padStart(2, "0");
    const m = String(Math.floor(rand() * 60)).padStart(2, "0");
    const key = `demo-${++id}`;
    entries.push({
      id: key, date: d, time: `${h}:${m}:00`, team, audience: external ? "external" : "internal", entityId: `${external ? "c" : "u"}-${name}`, name, feedback,
      question: pick(QUESTIONS), answer: "", comment: feedback === "negative" ? "步骤和我们版本对不上" : feedback === "positive" ? "解决了，谢谢" : "",
    });
    (answers[d] ??= {})[key] = {
      text: "可以按下面的步骤处理：\n\n1. 打开 **数据集设置 → 更新计划**，确认连接账号仍然有效；\n2. 查看 `更新日志` 里最近一次失败的报错；\n3. 如果是网络超时，把超时时间调大后重试。\n\n参考文档：[数据集定时更新](https://example.com/docs)",
      truncated: false,
    };
  }
}
entries.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
const last = entries[entries.length - 1];
const syncedAt = `${today}T09:40:12+08:00`;
const SNAPSHOT: Snapshot = {
  metadata: {
    sourceType: "mysql", sourceName: "智能客服问答明细", sourceLatestSync: `${today} 09:31:05`, kind: "verified_snapshot", syncedAt,
    firstQuestion: `${START} 09:02:00`, latestQuestion: `${last.date} ${last.time}`, periodEnd: last.date, queriedUntilExclusive: `${today}T09:40:00+08:00`,
    totalQuestions: entries.length, answerCount: entries.length, answersPath: "demo/{date}.json",
  },
  entries,
};
const ASSIGN: AssignmentSnapshot = {
  queriedAt: `${today}T09:40:30+08:00`, invalidRows: 2,
  assignments: [
    ...CUSTOMERS.bi.map((c, i) => ({ team: "bi" as Team, owner: ["姜瑜", "宋奔", "史明源"][i % 3], customer: c })),
    { team: "bi", owner: "宋奔", customer: "示例传媒" },
    ...CUSTOMERS.platform.map((c, i) => ({ team: "platform" as Team, owner: ["唐已杰", "陆宣任"][i % 2], customer: c })),
  ],
};
let sync: SyncStatus = { configured: true, available: true, busy: false, state: "succeeded", syncedAt, schedule: "每 10 分钟检查一次 · 随源表自动更新", message: `数据已更新并通过完整性核验（${today} 09:40）`, autoCheckState: "unchanged", lastCheckedAt: `${today}T09:50:00+08:00` };

export function handleOps(path: string, method: string): unknown {
  if (path === "ops/support/snapshot") return SNAPSHOT;
  if (path === "ops/support/assignments") return ASSIGN;
  if (path === "ops/support/sync" && method === "POST") {
    sync = { ...sync, busy: true, state: "running", message: "正在启动数据更新…" };
    setTimeout(() => (sync = { ...sync, busy: false, state: "succeeded", message: "数据已更新并通过完整性核验" }), 3000);
    return sync;
  }
  if (path === "ops/support/sync") return sync;
  const a = path.match(/^ops\/support\/answers\/(\d{4}-\d{2}-\d{2})$/);
  if (a) return answers[a[1]] ?? {};
  return undefined;
}
