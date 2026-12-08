// 内部导航：旧运维门户里的常用系统、资料、演示环境入口；收藏按人记在旧系统，管理员维护入口
import { portal, portalGet, portalSend } from "../api";

export interface NavLink {
  id: number;
  name: string;
  url: string;
  /** 分类，管理员自己起的名字，比如 DEMO环境、FAQ平台 */
  category: string;
  order: number;
  is_active: boolean;
  description: string;
  /** 图标用的类型；空着就按分类猜 */
  resource_type: string;
  /** 管理员传的真实页面截图，网址改了就失效 */
  preview_url?: string;
  preview_updated_at?: string;
  updated_at: string;
  updated_by: string;
}

export const NAV_TYPES = [
  ["system", "系统"],
  ["knowledge", "知识库"],
  ["demo", "演示环境"],
  ["form", "表单"],
  ["document", "文档"],
  ["tool", "工具"],
] as const;
export type NavType = (typeof NAV_TYPES)[number][0] | "other";

// 旧系统里没填类型的入口，按分类名猜（和旧系统一致）
const BY_CATEGORY: Record<string, NavType> = {
  DEMO环境: "demo",
  FAQ平台: "knowledge",
  工单系统: "system",
  新员工入职指引: "document",
  售后部门文档: "document",
  AI智能体: "tool",
  monitoring: "system",
  logging: "system",
  ticket: "system",
  knowledge: "knowledge",
};
export const navType = (l: NavLink): NavType =>
  NAV_TYPES.some(([k]) => k === l.resource_type) ? (l.resource_type as NavType) : (BY_CATEGORY[l.category] ?? "other");

export function domainOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
/** 只打开 http(s) 地址 */
export function safeUrl(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}
/** 截图经工作台后台转一道，旧系统给的是自己的地址 */
export const previewSrc = (l: NavLink) =>
  l.preview_url?.startsWith(`/api/nav-links/${l.id}/preview?`)
    ? `/api/portal/${l.preview_url.slice(5)}`
    : l.preview_url?.startsWith(`blob:${location.origin}/`) // 演示模式里刚传的截图
      ? l.preview_url
      : "";

/** 管理员看全部（含停用的），其他人只看启用的 */
export const fetchNavLinks = (manage: boolean) =>
  portalGet<NavLink[] | null>(manage ? "admin/nav-links" : "nav-links").then((d) => d ?? []);
export const fetchFavorites = () => portalGet<number[] | null>("nav-links/favorites").then((d) => d ?? []);
export const setFavorite = (id: number, on: boolean) => portalSend<unknown>(on ? "PUT" : "DELETE", `nav-links/${id}/favorite`);

export interface NavDraft {
  name: string;
  url: string;
  category: string;
  description: string;
  resource_type: string;
  is_active: boolean;
}
export const saveNavLink = (id: number | null, d: NavDraft) =>
  id ? portalSend<NavLink>("PUT", `admin/nav-links/${id}`, d) : portalSend<NavLink>("POST", "admin/nav-links", d);
export const deleteNavLink = (id: number) => portalSend<unknown>("DELETE", `admin/nav-links/${id}`);
export const reorderNavLinks = (items: { id: number; order: number }[]) => portalSend<unknown>("POST", "admin/nav-links/reorder", { items });
export const deletePreview = (id: number) => portalSend<unknown>("DELETE", `admin/nav-links/${id}/preview`);

export const PREVIEW_MAX = 4 << 20;
/** 截图要和入口当前的网址对得上，旧系统按网址核对 */
export function uploadPreview(id: number, url: string, file: Blob) {
  const form = new FormData();
  form.append("file", file, "preview");
  form.append("source_url", url);
  return portal<NavLink>(`admin/nav-links/${id}/preview`, { method: "POST", body: form });
}
