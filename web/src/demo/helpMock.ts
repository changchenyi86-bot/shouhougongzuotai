// 演示模式的「操作演示」：两段视频的标题、说明、分步和正式环境一样。
// 视频和封面放在 web/demo-media/（不进仓库：本地截图时自己拷进去）；没有文件时页面显示标题卡片。
import type { HelpVideo } from "../help/api";
import { MockHttpError } from "./httpError";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const VIDEOS: HelpVideo[] = [
  {
    id: 1,
    title: "提交升级：从会话到升级完成",
    description: "客户在群里要升级时看：技术支持在会话里当场提，BI 运维在工作台审批排期，进度自动回到会话。只对 BI 组和 BI 运维开放。",
    topic: "upgrade",
    duration: 281,
    chapters: [
      { at: 0, title: "开头：整个流程一览" },
      { at: 10, title: "第 1 步 技术支持在会话里提交升级" },
      { at: 70, title: "第 2 步 BI 运维审批并排期" },
      { at: 137, title: "第 3 步 进度回到会话" },
      { at: 176, title: "第 3 步（续）周六晚上，运维做完升级" },
      { at: 207, title: "第 3 步（续）进度自动回到会话" },
      { at: 241, title: "第 4 步 和客户一起验证，点「验证通过」" },
      { at: 262, title: "小结" },
    ],
    size: 19_693_606,
    filename: "提交升级-操作演示.mp4",
    video_url: "./demo-media/help-1.mp4",
    poster_url: "./demo-media/help-1.jpg",
    updated_by: "易永洁",
    updated_at: ago(30),
  },
  {
    id: 2,
    title: "提交工单：从会话到结案",
    description: "群里答不上、要研发查的问题转成工单时看：AI 预填内容、补齐再保存、看时限、一键提到 EP、回复客户、结案进知识库。",
    topic: "ticket",
    duration: 268,
    chapters: [
      { at: 0, title: "开头：整个流程一览" },
      { at: 8, title: "第 1 步 会话里转工单，AI 预填内容" },
      { at: 56, title: "第 2 步 补齐「待补充」，保存并给客户回执" },
      { at: 87, title: "第 3 步 看时限和处理状态" },
      { at: 117, title: "第 4 步 一键提到 EP，泡泡通知研发" },
      { at: 169, title: "第 5 步 EP 状态自动同步，回复客户" },
      { at: 210, title: "第 6 步 结案，方案进知识库" },
      { at: 253, title: "小结" },
    ],
    size: 19_294_137,
    filename: "提交工单-操作演示.mp4",
    video_url: "./demo-media/help-2.mp4",
    poster_url: "./demo-media/help-2.jpg",
    updated_by: "易永洁",
    updated_at: ago(29),
  },
];

export function handleHelpVideos(path: string, method: string, data: Record<string, unknown>, admin: boolean): unknown {
  if (path === "help-videos" && method === "GET") return VIDEOS;
  if (!admin) throw new MockHttpError(403, "只有管理员能做这个操作");
  if (path === "help-videos/order") {
    const ids = (data.ids as number[]) ?? [];
    VIDEOS.sort((a, b) => (ids.indexOf(a.id) + 1 || 99) - (ids.indexOf(b.id) + 1 || 99));
    return VIDEOS;
  }
  const hit = path.match(/^help-videos\/(\d+)$/);
  const v = hit ? VIDEOS.find((x) => x.id === Number(hit[1])) : undefined;
  if (hit && !v) throw new MockHttpError(404, "这段视频已经删了");
  if (v && method === "PATCH") {
    if (data.topic) for (const o of VIDEOS) if (o.topic === data.topic) o.topic = null;
    Object.assign(v, {
      title: String(data.title ?? v.title),
      description: String(data.description ?? v.description),
      topic: data.topic === undefined ? v.topic : data.topic || null,
      chapters: (data.chapters as HelpVideo["chapters"]) ?? v.chapters,
      updated_at: new Date().toISOString(),
    });
    return v;
  }
  if (v && method === "DELETE") {
    VIDEOS.splice(VIDEOS.indexOf(v), 1);
    return undefined;
  }
  // 演示环境没有后台，上传视频做不了
  throw new MockHttpError(422, "演示环境不能上传视频");
}
