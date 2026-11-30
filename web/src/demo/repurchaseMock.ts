// 演示用：客户复购跟进的假数据，结构同 /api/ops/repurchase*
const today = new Date().toISOString().slice(0, 10);
const NAMES = ["示例零售", "示例物流", "示例银行", "示例医药", "示例传媒", "示例能源", "示例教育", "示例汽车", "示例证券", "示例家居", "示例食品", "示例航空", "示例保险", "示例地产", "示例电商", "示例游戏"];
const SUPPORT_BI = ["姜瑜", "宋奔", "史明源"];
const SUPPORT_PF = ["唐已杰", "陆宣任"];
const customers = NAMES.map((customer, i) => {
  const groups = i % 5 === 4 ? ["归类待核"] : i % 3 === 0 ? ["BI", "中台"] : i % 3 === 1 ? ["BI"] : ["中台"];
  const bi = groups.includes("BI"), pf = groups.includes("中台");
  return {
    customer,
    product: [bi && "有数", pf && "数据中台"].filter(Boolean).join("、") || "待核实",
    support: bi ? SUPPORT_BI[i % 3] : "",
    platformSupport: pf ? SUPPORT_PF[i % 2] : "",
    sales: ["王销售", "李销售", "赵销售"][i % 3],
    contact: `张${i + 1}；刘${i + 1}`,
    method: `138****${String(1000 + i * 37).slice(-4)}`,
    contactDetails: [
      { team: "BI" as const, contact: `张${i + 1}`, method: `138****${String(1000 + i * 37).slice(-4)}` },
      { team: "中台" as const, contact: `刘${i + 1}`, method: `微信 demo_${i + 1}` },
    ],
    note: i % 4 === 0 ? "去年续约，关注智能问数" : "",
    groups,
    groupProducts: [bi && "有数", pf && "数据中台"].filter(Boolean) as string[],
    productSource: "已购产品快照",
  };
});
const flags = customers.map((c, i) => ({ customer: c.customer, customerId: 1000 + i, zhishu: i % 3 === 0 ? true : i % 4 === 1 ? false : null, agent: i % 5 === 1 ? true : null }));
const records: Record<string, Record<string, unknown>> = {};
flags.forEach((f, i) => {
  if (f.zhishu) records[`${f.customerId}:zhishu`] = {
    status: ["待跟进", "跟进中", "已成交", "暂缓"][i % 4], owner: SUPPORT_BI[i % 3], nextAction: i % 2 ? "约演示" : "确认试用范围",
    nextDate: today, history: [{ date: today, content: "电话沟通，客户有兴趣" }], trial: i % 2 === 0, trialStage: i % 2 === 0 ? "试用中" : undefined, version: 1,
  };
  if (f.agent) records[`${f.customerId}:agent`] = { status: "待核实", owner: SUPPORT_PF[i % 2], nextAction: "", nextDate: "", history: [], trial: false, version: 1 };
});
const snapshot = () => ({ syncedAt: `${today}T09:30:00+08:00`, source: "演示数据", productSourceTime: `${today} 08:00`, contactSourceTime: `${today}T09:30:00+08:00`, scopeReadAt: `${today}T09:30:00+08:00`, customers });

export function handleRepurchase(path: string, query: URLSearchParams, method: string, data: any): unknown {
  if (path === "ops/repurchase") return snapshot();
  if (path === "ops/repurchase/status") return { canRefresh: true, canMark: true, canReadPotential: true, canProgress: true, canEditCustomer: true, preview: false, databaseSync: true };
  if (path === "ops/repurchase/potential") {
    if (method === "POST" && data) {
      const f = flags.find((x) => x.customer === data.customer);
      if (f) f[data.team === "agent" ? "agent" : "zhishu"] = data.potential;
    }
    return { flags, queriedAt: new Date().toISOString() };
  }
  if (path === "ops/repurchase/progress") {
    if (method === "POST" && data) {
      const id = flags.find((x) => x.customer === data.customer)?.customerId;
      const key = `${id}:${data.product}`;
      const old = (records[key] ?? { history: [], trial: false, version: 0 }) as { version: number };
      records[key] = { ...old, ...data, version: old.version + 1, trial: data.trial ?? (old as any).trial ?? false, history: (old as any).history ?? [] };
    }
    return { records };
  }
  if (path === "ops/repurchase/customer") {
    const name = method === "POST" ? data?.customer : query.get("customer");
    const c = customers.find((x) => x.customer === name);
    if (method === "POST" && c && data?.fields) {
      if (data.fields.sale_name != null) c.sales = data.fields.sale_name;
      if (data.fields.contact_name != null) c.contact = data.fields.contact_name;
    }
    return { customer: name, customerId: flags.find((x) => x.customer === name)?.customerId ?? 0, fields: { sale_name: c?.sales ?? null, contact_name: c?.contact ?? null } };
  }
  return undefined;
}
