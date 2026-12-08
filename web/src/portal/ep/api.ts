// 查 EP 历史工单：旧运维门户把 EP 工单同步进了企业搜索，按工单号、标题关键词、问题描述检索并打分。
import { portalSend } from "../api";

export interface EpIssue {
  issue_id: string;
  issue_name: string;
  issue_url?: string;
  /** 0–1，越大越相关 */
  score: number;
  reason: string;
  matched_keywords?: string[] | null;
  tags?: string[] | null;
  source_updated_time?: string;
  indexed_at?: string;
}
export interface EpSearchResult {
  request_id: string;
  query: string;
  total: number;
  /** 按评分只排前这么多条 */
  rank_window_total?: number;
  rank_window_limited?: boolean;
  items: EpIssue[] | null;
}

/** 旧系统一次最多接受 200 个字 */
export const EP_QUERY_MAX = 200;

export const searchEp = (query: string, offset: number, size: number) =>
  portalSend<EpSearchResult>("POST", "issues/search", { query: query.slice(0, EP_QUERY_MAX), size, offset, filters: {}, options: { explain: true } }).catch(
    (e: Error) => {
      // 检索的报错是旧系统直接吐的英文
      if (/^enterprise issue .*(not configured|not registered)/.test(e.message)) e.message = "旧系统还没配好 EP 工单检索，请联系旧系统管理员";
      else if (/^ES .* failed/.test(e.message)) e.message = "EP 工单检索暂时用不了，请稍后再试";
      else if (e.message === "query is too long") e.message = `关键词太长了，最多 ${EP_QUERY_MAX} 个字`;
      throw e;
    },
  );

/** 反馈帮旧系统调排序：click 点开看、open 去 EP 打开、like 有用、wrong_result 不相关、no_result_expected 应该能查到 */
export type EpFeedback = "click" | "open" | "like" | "wrong_result" | "no_result_expected";
export const sendEpFeedback = (r: EpSearchResult, type: EpFeedback, item?: EpIssue, rank = 0) =>
  portalSend<unknown>("POST", "issues/search-feedback", {
    request_id: r.request_id,
    query: r.query,
    clicked_issue_id: item?.issue_id ?? "",
    clicked_rank: rank,
    feedback_type: type,
  });
