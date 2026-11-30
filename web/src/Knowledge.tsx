import { useState } from "react";
import type { KnowledgeRef, Suggestion } from "./api";

export const KIND: Record<string, string> = {
  card: "纠错卡",
  manual: "产品手册",
  faq: "FAQ",
  ticket: "历史工单",
  bug: "缺陷单",
  sop: "处理规范",
  wiki: "知识文章",
  workbench: "工作台知识",
  history: "历史回复",
};

function hint(k: KnowledgeRef): string {
  if (k.kind === "history")
    return `${k.author ?? "技术支持"}${k.group_name ? `在「${k.group_name}」` : ""}的回复：${k.snippet}`;
  if (k.kind === "workbench") return `审核过的答案：${k.snippet}`;
  return k.snippet || k.title;
}

function Item({ k }: { k: KnowledgeRef }) {
  const draft = k.kind === "card" && k.card_status === "draft";
  return (
    <li className={k.cited ? "cited" : ""}>
      {/* 编号和 AI 判断依据里写的 K1、W1、H1 对应 */}
      <span className="kn-ref">{k.ref}</span>
      {/* 技术支持确认过的（纠错卡、工作台知识）用绿色；不叫 card，免得和团队设置页的卡片样式冲突 */}
      <span className={`kn-kind ${k.kind === "card" || k.kind === "workbench" ? "verified" : ""}`}>{KIND[k.kind] ?? k.kind}</span>
      <span className="kn-branch">{k.branch}</span>
      {k.url ? (
        <a href={k.url} target="_blank" rel="noreferrer" title={hint(k)}>{k.title}</a>
      ) : (
        <span className="kn-title" title={hint(k)}>{k.title}</span>
      )}
      {draft && <span className="kn-draft" title="技术支持还没确认这张纠错卡">草稿</span>}
      {k.kind === "history" && <span className="kn-draft" title="技术支持以前发出的回复，没经过审核">未审核</span>}
    </li>
  );
}

/** 建议卡「能否直接用」一行里的一句话：依据了几条知识，或者为什么没有依据 */
export function knowledgeBasis(s: Suggestion): { tone: "ok" | "warn" | "muted"; text: string; title: string } {
  const list = s.knowledge ?? [];
  const cited = list.filter((k) => k.cited).length;
  if (cited > 0) return { tone: "ok", text: `依据知识 ${cited} 条`, title: "AI 写回复时用了这些知识，点「详情」查看" };
  const check = "AI 没有可以对照的资料，发送前请核对内容";
  if (s.knowledge_error) return { tone: "warn", text: "知识库没查成", title: `${s.knowledge_error}。${check}` };
  if (s.knowledge_note) return { tone: "muted", text: "没查知识库", title: `${s.knowledge_note}，这条建议只依据聊天记录` };
  if (list.length) return { tone: "warn", text: "查到的资料都不相关", title: `这条建议没有依据知识库。${check}` };
  return { tone: "warn", text: "知识库没查到依据", title: `知识库里没查到相关资料，这条建议没有依据知识库。${check}` };
}

/** 建议卡「详情」里：这条建议依据了哪些知识（售后数字人、工作台知识、历史回复），没采用的也能展开看。 */
export default function Knowledge({ s }: { s: Suggestion }) {
  const [showAll, setShowAll] = useState(false);
  const list = s.knowledge ?? [];
  const cited = list.filter((k) => k.cited);
  const rest = list.filter((k) => !k.cited);

  return (
    <div className="knowledge">
      {s.knowledge_error && <p className="kn-error">{s.knowledge_error}</p>}
      {s.profile && (
        <p className="kn-profile" title="生成建议时把这个群的客户档案（环境版本、集群类型、团队补充、最近服务记录）带给了 AI，只用于判断，不会写进回复">
          <span className="kn-kind">客户档案</span>
          <span className="kn-title">{s.profile.summary}</span>
        </p>
      )}
      {cited.length > 0 && (
        <ul>
          {cited.map((k) => <Item key={k.ref} k={k} />)}
        </ul>
      )}
      {rest.length > 0 && (
        <button className="link kn-more" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
          {showAll ? "收起没采用的" : `${cited.length > 0 ? "另" : ""}查到 ${rest.length} 条没采用`}
        </button>
      )}
      {showAll && rest.length > 0 && (
        <ul className="kn-rest">
          {rest.map((k) => <Item key={k.ref} k={k} />)}
        </ul>
      )}
    </div>
  );
}
