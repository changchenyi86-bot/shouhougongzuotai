// 平台缺陷、公共信息（旧系统 ED运维任务页上的两个页签，同一套「团队看板」接口）：数据和规则仍在旧系统，经工作台后台以本人身份转发。
// 字段、口径、校验照旧系统 frontend/app/ops/team-board 搬过来。
import { portalGet, portalSend, rolesOf, type PortalUser } from "../../api";

export type BoardKind = "defect" | "info";

export interface BoardSource {
  suggested_category?: string;
  suggested_status?: string;
  kind: string;
  id: number;
  title: string;
  customer: string;
  environment: string;
  version: string;
  document_url: string;
  url: string;
}
export interface BoardCase {
  key: string;
  customer: string;
  environment: string;
  version: string;
  occurred_on: string;
  document_url: string;
  source?: BoardSource;
  created_by?: string;
  created_at?: string;
}
export interface Screenshot {
  name: string;
  data_url: string;
}
export interface BoardRecord {
  screenshots?: Screenshot[];
  id: number;
  revision: number;
  kind: BoardKind;
  title: string;
  category: string;
  status: string;
  summary: string;
  document_url: string;
  versions: string[];
  affected_versions: string[];
  fixed_versions: string[];
  tags: string[];
  workaround_url: string;
  tracker_url: string;
  close_reason: string;
  duplicate_id: number;
  owner_id: number;
  owner: string;
  sources: BoardSource[];
  cases: BoardCase[];
  pinned: boolean;
  expires_at?: string | null;
  created_by: string;
  created_by_id?: number;
  updated_at: string;
  can_edit: boolean;
  unread: boolean;
  logs: Array<{ actor: string; action: string; at: string }>;
}
export interface BoardFilters {
  q: string;
  version: string;
  category: string;
  status: string;
  unread: boolean;
}
export const EMPTY_FILTERS: BoardFilters = { q: "", version: "", category: "", status: "", unread: false };

export const CATEGORIES: Record<string, string> = {
  investigation: "排查方案",
  solution: "解决方案",
  procedure: "操作规范",
  notice: "团队须知",
};
export const STATUSES: Record<string, string> = {
  pending: "待确认",
  tracking: "跟进中",
  fixed: "已修复",
  closed: "已关闭",
  published: "已发布",
  evolving: "持续更新",
  archived: "已归档",
};
export const KIND_STATUSES: Record<BoardKind, string[]> = {
  defect: ["pending", "tracking", "fixed", "closed"],
  info: ["published", "evolving", "archived"],
};
export const SOURCE_LABELS: Record<string, string> = {
  task: "运维任务",
  incident: "故障",
  review: "跟进与方案",
  governance: "运维治理",
  defect: "平台缺陷",
};
export const COMMON_MODULES = ["HDFS", "YARN", "HBase", "Hive", "Impala", "Kudu", "ZooKeeper", "万象数据库", "ED Manager"];
export const CASE_ENVIRONMENTS = ["生产环境", "测试环境", "灾备环境", "仿真环境", "开发环境", "试用环境"];
export const PAGE_SIZE = 20;

export const KIND_LABEL: Record<BoardKind, string> = { defect: "平台缺陷", info: "公共信息" };

/** 旧系统的写权限：已审批、非只读，且是管理员或运维组（同日常任务填报）。列表接口也会回 can_create，以它为准 */
export const canWriteBoard = (u: PortalUser) =>
  u.status === "approved" &&
  !rolesOf(u).includes("readonly") &&
  (rolesOf(u).some((r) => ["super_admin", "ops_admin", "task_center_admin"].includes(r)) || (u.org_group || "").trim() === "运维组");

export const listRecords = (kind: BoardKind, f: BoardFilters, page: number) =>
  portalGet<{ items: BoardRecord[] | null; total: number; can_create: boolean }>("ops/team-board", {
    kind,
    q: f.q,
    version: f.version,
    category: f.category,
    status: f.status,
    unread: f.unread ? "1" : "0",
    page,
    page_size: PAGE_SIZE,
  });
export const fetchRecord = (id: number) => portalGet<BoardRecord>(`ops/team-board/${id}`);
export const saveRecord = (id: number, body: unknown) =>
  portalSend<{ record: BoardRecord; existing?: boolean; warning?: string; notification_count?: number }>(
    id ? "PUT" : "POST",
    id ? `ops/team-board/${id}` : "ops/team-board",
    body,
  );
export const addCase = (id: number, body: unknown) => portalSend<BoardRecord>("POST", `ops/team-board/${id}/cases`, body);
export const markRead = (id: number, revision: number) => portalSend<unknown>("POST", `ops/team-board/${id}/read`, { revision });
export const notifyTeam = (id: number, revision: number) => portalSend<{ notification_count: number }>("POST", `ops/team-board/${id}/notify`, { revision });
export const listSources = (kind: string, q: string) =>
  portalGet<{ items: BoardSource[] | null }>("ops/team-board/sources", { kind, q }).then((d) => d?.items ?? []);
export const fetchSource = (kind: string, id: number) => portalGet<BoardSource>("ops/team-board/source", { kind, id });

export function splitValues(value: string) {
  return [
    ...new Set(
      value
        .split(/[,，、;；\n]/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
}
export const activePin = (r: Pick<BoardRecord, "pinned" | "status" | "expires_at">, now = Date.now()) =>
  r.pinned && r.status !== "archived" && (!r.expires_at || Date.parse(r.expires_at) > now);
export const isExpired = (r: Pick<BoardRecord, "expires_at">, now = Date.now()) => Boolean(r.expires_at && Date.parse(r.expires_at) <= now);
/** 北京时间的日期 YYYY-MM-DD */
export const beijingDate = (value?: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(value ? new Date(value) : new Date());
/** 只放行 http/https、不带账号密码的链接 */
export function safeDocumentURL(value: string) {
  try {
    const u = new URL(value);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? value : "";
  } catch {
    return "";
  }
}

/* ---------- 截图：最多 4 张，大图压成 JPEG（照旧系统） ---------- */

export const SCREENSHOT_LIMIT = 4;
const MAX_STORED_BYTES = 512 * 1024;

export function clipboardImages(clipboard: Pick<DataTransfer, "items" | "files">): File[] {
  const items = Array.from(clipboard.items || [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  return items.length ? items : Array.from(clipboard.files || []).filter((file) => file.type.startsWith("image/"));
}

export async function prepareScreenshot(file: File): Promise<Screenshot> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("请选择或粘贴 PNG、JPEG、WebP 图片");
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error("原始图片每张不能超过10MB");
  const name = Array.from(file.name || "问题截图").slice(0, 128).join("");
  const read = () =>
    new Promise<string>((resolve, reject) => {
      const reader = new window.FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("读取截图失败，请重新选择"));
      reader.onabort = () => reject(new Error("截图读取已取消"));
      reader.readAsDataURL(file);
    });
  if (file.type !== "image/webp" && file.size <= MAX_STORED_BYTES) return { name, data_url: await read() };
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const value = new window.Image();
      value.onload = () => resolve(value);
      value.onerror = () => reject(new Error("无法读取图片，请重新截图"));
      value.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight || img.naturalWidth * img.naturalHeight > 12_000_000) throw new Error("图片尺寸过大，请截取问题区域后重试");
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器无法处理图片，请换用较小的截图");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.8, 0.65, 0.5]) {
      const data = canvas.toDataURL("image/jpeg", quality);
      if (data.startsWith("data:image/jpeg;base64,") && data.split(",")[1].length <= 4 * Math.ceil(MAX_STORED_BYTES / 3)) return { name, data_url: data };
    }
    throw new Error("压缩后图片仍过大，请截取问题区域后重试");
  } finally {
    URL.revokeObjectURL(url);
  }
}
