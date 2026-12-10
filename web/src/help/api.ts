// 「操作演示」：工作台里的演示视频。登录了就能看（开发除外）；管理员上传、改说明和分步、换视频、排序、删除。
import { call, failure, post } from "../api";

/** 在哪个弹窗放「看演示」入口；一处只放一段 */
export type HelpTopic = "upgrade" | "ticket";
export const TOPIC_LABEL: Record<HelpTopic, string> = { upgrade: "提交升级弹窗", ticket: "转工单、新建工单弹窗" };

export interface Chapter {
  /** 从第几秒开始 */
  at: number;
  title: string;
}

export interface HelpVideo {
  id: number;
  title: string;
  description: string;
  topic: HelpTopic | null;
  duration: number | null;
  chapters: Chapter[];
  size: number;
  filename: string;
  /** 地址里带着文件版本，换了视频地址就变 */
  video_url: string;
  poster_url: string | null;
  updated_by: string | null;
  updated_at: string;
}

export const fetchHelpVideos = () => call<HelpVideo[]>("/api/help-videos");

// 弹窗里的「看演示」入口：几个弹窗共用一份列表，5 分钟内不重复取
let cached: { at: number; list: Promise<HelpVideo[]> } | null = null;
export function helpVideosCached(): Promise<HelpVideo[]> {
  if (!cached || Date.now() - cached.at > 5 * 60_000) {
    const list = fetchHelpVideos();
    list.catch(() => (cached = null));
    cached = { at: Date.now(), list };
  }
  return cached.list;
}
/** 管理员改过视频：弹窗里的入口下次重新取 */
export const forgetHelpVideos = () => {
  cached = null;
};

export interface HelpVideoFields {
  title: string;
  description: string;
  /** 空字符串：不放入口 */
  topic: HelpTopic | "";
  chapters: Chapter[];
}

export const editHelpVideo = (id: number, body: Partial<HelpVideoFields>) =>
  call<HelpVideo>(`/api/help-videos/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const deleteHelpVideo = (id: number) => call<void>(`/api/help-videos/${id}`, { method: "DELETE" });
export const orderHelpVideos = (ids: number[]) => post<HelpVideo[]>("/api/help-videos/order", { ids });

/** 新加一段（fields 给全），或给 id 换成重录的视频（只传文件） */
export async function uploadHelpVideo(file: File, fields: HelpVideoFields | null, id: number | null = null): Promise<HelpVideo> {
  const form = new FormData();
  form.append("file", file);
  if (fields) {
    form.append("title", fields.title);
    form.append("description", fields.description);
    form.append("topic", fields.topic);
    form.append("chapters", JSON.stringify(fields.chapters));
  }
  const res = await fetch(id ? `/api/help-videos/${id}/file` : "/api/help-videos", { method: id ? "PUT" : "POST", body: form });
  if (!res.ok) throw await failure(res);
  return res.json();
}

/** 秒 → 「4:42」 */
export function clock(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** 秒 → 「4 分 42 秒」 */
export function spoken(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  if (s < 60) return `${s} 秒`;
  return s % 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s / 60} 分钟`;
}

/** 分步写成文字，一行一步：「1:10 第 2 步 运维审批」 */
export const chaptersText = (chapters: Chapter[]) => chapters.map((c) => `${clock(c.at)} ${c.title}`).join("\n");

/** 把上面那种文字读回来；写错的行抛出看得懂的原因 */
export function parseChapters(text: string): Chapter[] {
  const out: Chapter[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const m = line.match(/^(?:(\d+):)?(\d{1,2})[:：](\d{2})\s+(.+)$/);
    if (!m) throw new Error(`分步第 ${i + 1} 行「${line.slice(0, 20)}」看不懂，要写成「1:10 第 2 步 运维审批」`);
    out.push({ at: Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]), title: m[4].trim() });
  });
  return out.sort((a, b) => a.at - b.at);
}

/** 正在放到第几步 */
export function chapterAt(chapters: Chapter[], t: number): number {
  let cur = -1;
  chapters.forEach((c, i) => {
    if (t + 0.3 >= c.at) cur = i;
  });
  return cur;
}

/** 视频的分享地址：同事点开直接到这段 */
export const shareUrl = (id: number) => `${location.origin}${location.pathname}#help/${id}`;
