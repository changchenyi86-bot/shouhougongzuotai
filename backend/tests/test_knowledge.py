"""生成建议时查售后数字人知识：检索、拼进提示词、记录引用。检索服务用假的 MCP 接口代替。"""

import json

import httpx
import pytest

from app.ai import embedding, knowledge
from app.ai.knowledge import KnowledgeClient, search_query
from app.ai.llm import SuggestionDraft, parse_draft
from app.config import settings

MSG = {
    "channel": "feishu",
    "external_id": "om_k1",
    "group_id": "oc_k",
    "group_name": "【模拟】某客户-有数项目群",
    "is_external_group": True,
    "sender_id": "ou_1",
    "sender_name": "张三",
    "content": "@技术支持 报表导出 Excel 打开提示文件损坏怎么办？",
    "sent_at": "2026-11-20T08:00:00Z",
}

ARTICLE = """---
id: bi-faq-cjwt14
title: "Excel导出后，打开提示Excel文件损坏"
type: faq
source_url: https://study.sf.163.com/documents/read/privatization/cjwt14
---

## Excel导出后，打开提示Excel文件损坏

![](/documents/uploads/projects/FAQ/16778b3859c8af4b.png)

原因是有重名报表，导出后同名的报告会变成同名的 sheet 导致 Excel 报错。删除或改名重名报告即可。
"""

SEARCH = {
    "manual": [{"file": "bi-manual-daochu.md", "title": "导出", "source": "manual", "index": "bi-manual",
                "snippet": "支持导出当前sheet页面为Excel"}],
    "faq": [{"file": "bi-faq-cjwt14.md", "title": "Excel导出后，打开提示Excel文件损坏", "source": "faq",
             "index": "bi-faq", "snippet": "原因是有重名报表"}],
    "": [{"file": "bi-faq-cjwt14.md", "title": "Excel导出后，打开提示Excel文件损坏", "source": "faq",
          "index": "bi-faq", "snippet": "原因是有重名报表"},
         {"file": "zs-bug-188123.md", "title": "导出Excel失效", "source": "bug", "index": "zs-overmind",
          "snippet": "![截图](http://x/y.png) Merge branch"}],
}

CARD = {"card_id": "bi-verified-export-dup-sheet", "product": "bi", "title": "导出 Excel 提示损坏：重名报告",
        "question": "导出的 Excel 打不开，提示文件损坏", "answer": "检查是否有重名报告，改名后重新导出。",
        "not_applicable": "导出 CSV 时不适用", "must_not": ["说是浏览器问题"], "internal_note": "7.x 版本已知问题",
        "visibility": "public", "card_status": "draft", "status": "ok"}


class FakeMCP:
    """记录调用的工具，按工具名返回固定结果。"""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.fail = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.read())
        name, args = body["params"]["name"], body["params"]["arguments"]
        self.calls.append((name, args))
        if self.fail:
            return httpx.Response(502, text="bad gateway")
        if name == "search":
            result = {"results": SEARCH[args["type"]][: args["top"]], "signals": {}}
        elif name == "case_match":
            result = {"status": "ok", "hits": [
                {"card_id": CARD["card_id"], "title": CARD["title"], "candidate": True, "coverage": 0.6},
                {"card_id": "bi-verified-unrelated", "title": "不相关", "candidate": False, "coverage": 0.1}]}
        elif name == "case_card":
            result = CARD
        elif name == "image_caption":
            result = {"file": args["file"], "images": [], "error": "资产中未找到"}
            if args["file"] == "bi-manual-daochu.md":
                result = {"images": [
                    {"sec_title": "导出 Excel", "url": "https://study.sf.163.com/documents/uploads/projects/manual/202211/a.png",
                     "ocr_text": "导出 | Excel | 当前sheet", "caption": ""},
                    {"sec_title": "页面设置", "url": "https://study.sf.163.com/documents/uploads/projects/manual/202211/b.png",
                     "ocr_text": "主题 | 背景色", "caption": "【装饰图】"}]}
        elif name == "get_article_images":
            result = {"images": [{"alt": "image", "url": "/documents/uploads/projects/FAQ/16778b3859c8af4b.png"}]}
        elif name == "read_article":
            text = ARTICLE if args["file"] == "bi-faq-cjwt14.md" else f"File not found: {args['file']}"
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": 1,
                                             "result": {"content": [{"type": "text", "text": text}]}})
        else:
            raise AssertionError(name)
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "result": {
            "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}]}})


@pytest.fixture()
def mcp(monkeypatch):
    fake = FakeMCP()
    monkeypatch.setattr(settings, "knowledge_mcp_url", "http://mcp.test/messages")
    knowledge.set_client(KnowledgeClient(settings.knowledge_mcp_url,
                                         client=httpx.Client(transport=httpx.MockTransport(fake.handler))))
    yield fake
    knowledge.set_client(None)


def _post(client, **kw):
    r = client.post("/api/messages", json={**MSG, **kw})
    assert r.status_code == 201


def _suggestion(client):
    return client.get("/api/inbox", params={"view": "all"}).json()[0]["suggestion"]


def test_search_query():
    assert search_query("@技术支持 报表打不开了") == "报表打不开了"
    for text in ("好的", "好的谢谢！", "收到👍", "OK", "嗯嗯", "  ", "@张三 ？"):
        assert search_query(text) is None, text


def test_retrieve_cards_then_documents(mcp):
    items = knowledge.retrieve(MSG["content"])
    assert [k.ref for k in items] == ["K1", "K2", "K3", "K4"]
    card, manual, faq, bug = items
    assert card.kind == "card" and card.branch == "有数" and card.card_status == "draft"
    assert "改名后重新导出" in card.content and "不适用：导出 CSV" in card.content and "不能说：说是浏览器问题" in card.content
    # 三路轮流合并、按文件去重：手册、FAQ、不限类型里新出现的缺陷单
    assert (manual.kind, faq.kind, bug.kind) == ("manual", "faq", "bug")
    assert bug.branch == "知数" and "![" not in bug.snippet and "公开链接" not in bug.to_prompt()
    # 前几篇读全文：去掉头部元数据和图片，取出原文链接；读不到的只用摘要
    assert faq.url == "https://study.sf.163.com/documents/read/privatization/cjwt14"
    assert faq.content.startswith("## Excel导出后") and "![" not in faq.content and "source_url" not in faq.content
    assert manual.content == "" and manual.url is None
    # 只读覆盖度够的卡片；@ 的人名不进检索词
    assert [a["card_id"] for n, a in mcp.calls if n == "case_card"] == [CARD["card_id"]]
    assert all(a["query"] == "报表导出 Excel 打开提示文件损坏怎么办？" for n, a in mcp.calls if n == "search")
    assert {a["type"] for n, a in mcp.calls if n == "search"} == {"manual", "faq", ""}


def test_retrieve_links_beyond_read_full(mcp, monkeypatch):
    monkeypatch.setattr(settings, "knowledge_read_full", 1)
    faq = knowledge.retrieve(MSG["content"])[2]
    # 只有第一篇带正文，后面的也读一下取原文链接
    assert faq.kind == "faq" and faq.content == "" and faq.url.startswith("https://study.sf.163.com/")
    assert ("[K3] FAQ｜有数\n标题：Excel导出后，打开提示Excel文件损坏\n"
            "公开链接（客户能打开）：https://study.sf.163.com/documents/read/privatization/cjwt14\n原因是有重名报表") == faq.to_prompt()


def test_retrieve_by_products(mcp):
    items = knowledge.retrieve(MSG["content"], ["ed"])
    assert {a["product"] for n, a in mcp.calls if n in ("search", "case_match")} == {"ed"}
    assert len(items) == 4
    mcp.calls.clear()
    # 几个产品都查：各查一遍，按名次轮流合并；假接口两个产品返回同样的文件，按文件去重
    items = knowledge.retrieve(MSG["content"], ["bi", "ed"])
    assert [a["product"] for n, a in mcp.calls if n == "case_match"] == ["bi", "ed"]
    assert [k.source_id for k in items] == [CARD["card_id"], "bi-manual-daochu.md", "bi-faq-cjwt14.md", "zs-bug-188123.md"]
    assert [k.ref for k in items] == ["K1", "K2", "K3", "K4"]
    # 只读最后入选的几篇
    assert len([1 for n, a in mcp.calls if n == "read_article"]) == 3


class FakeEmbedder:
    """标题含「损坏」的文档向量和问题最接近，其余正交；调用失败时抛 EmbeddingError。"""

    def __init__(self, fail=False):
        self.fail, self.calls = fail, 0

    def embed(self, texts):
        self.calls += 1
        if self.fail:
            raise embedding.EmbeddingError("timed out")
        return [[1.0, 0.0] if ("损坏" in t or i == 0) else [0.0, 1.0] for i, t in enumerate(texts)]


def test_rerank_by_vector_and_title(monkeypatch):
    rows = [{"file": "a.md", "title": "导出设置", "snippet": "导出当前页"},
            {"file": "c.md", "title": "Excel导出后，打开提示Excel文件损坏", "snippet": "重名报表"},
            {"file": "b.md", "title": "员工信息登记表", "snippet": "登记"}]
    query = "报表导出 Excel 打开提示文件损坏怎么办"
    monkeypatch.setattr(embedding, "_client", FakeEmbedder())
    # 向量和标题都更贴的 c 从第 2 升到第 1
    assert [r["file"] for r in knowledge.rerank(query, rows)] == ["c.md", "a.md", "b.md"]
    # 标题前缀不算；中文按相邻两字切
    assert knowledge._words("FAQ-文件损坏") == {"文件", "件损", "损坏"}
    # 向量模型失败或没配置：保持原顺序
    monkeypatch.setattr(embedding, "_client", FakeEmbedder(fail=True))
    assert [r["file"] for r in knowledge.rerank(query, rows)] == ["a.md", "c.md", "b.md"]
    monkeypatch.setattr(embedding, "_client", None)
    monkeypatch.setattr(settings, "embedding_base_url", "")
    assert [r["file"] for r in knowledge.rerank(query, rows)] == ["a.md", "c.md", "b.md"]


def test_documents_search_pool_and_rerank(mcp, monkeypatch):
    fake = FakeEmbedder()
    monkeypatch.setattr(embedding, "_client", fake)
    items = knowledge.retrieve(MSG["content"])
    # 每路取 RERANK_POOL 篇，合并后整体重排一次（一次向量调用），再取前几篇
    assert {a["top"] for n, a in mcp.calls if n == "search"} == {knowledge.RERANK_POOL}
    assert fake.calls == 1 and len([k for k in items if k.kind != "card"]) == 3


def test_append_links_and_image_urls():
    faq = knowledge.KnowledgeItem(kind="faq", branch="有数", title="Excel 损坏", source_id="bi-faq-cjwt14.md",
                                  url="https://study.sf.163.com/documents/read/privatization/cjwt14", cited=True)
    bug = knowledge.KnowledgeItem(kind="bug", branch="有数", title="内部缺陷", source_id="bi-bug-1.md",
                                  url="https://overmind-project.netease.com/x", cited=True)
    out = knowledge.append_links("您好，改名后重新导出即可。", [faq, bug])
    assert out.endswith("参考文档：\n《Excel 损坏》https://study.sf.163.com/documents/read/privatization/cjwt14")
    assert "overmind" not in out
    assert knowledge.append_links(out, [faq]) == out  # 已经有的链接不重复加
    assert knowledge._image_url("../attachments/202211/x.png", "https://study.sf.163.com/documents/read/manual/abc") == \
        "https://study.sf.163.com/documents/uploads/projects/manual/202211/x.png"
    assert knowledge._image_url("http://evil.example/x.png", "") is None


def test_pick_images(mcp):
    items = knowledge.retrieve(MSG["content"])
    items[1].url = "https://study.sf.163.com/documents/read/manual/daochu"
    for k in items:
        k.cited = k.kind in ("manual", "faq")
    imgs = knowledge.pick_images(knowledge.get_client(), items, "报表导出 Excel 文件损坏，导出当前sheet")
    # 手册按段落和图里文字挑，装饰图不要；FAQ 没有识别资产时用原文里的图
    assert [i["url"].rsplit("/", 1)[1] for i in imgs] == ["a.png", "16778b3859c8af4b.png"]
    assert imgs[0]["doc_title"] == "导出" and imgs[1]["ref"] == "K3"


class ImageMCP:
    """使用检索服务的真实返回结构，按文件和工具返回内容。"""

    def __init__(self, results):
        self.results = results
        self.calls = []

    def call(self, tool, arguments):
        self.calls.append((tool, arguments))
        result = self.results.get((arguments["file"], tool), {"file": arguments["file"], "count": 0, "images": []})
        if isinstance(result, Exception):
            raise result
        return result

    images = KnowledgeClient.images


def image_item(file="manual.md", kind="manual", ref="K1", cited=True):
    return knowledge.KnowledgeItem(kind=kind, branch="有数", title=file, source_id=file, ref=ref, cited=cited,
                                   url="https://study.sf.163.com/documents/read/manual/example.md")


def test_image_url_cleans_markdown_titles_and_angle_brackets():
    source = "https://study.sf.163.com/documents/read/FAQ/example.md"
    assert knowledge._image_url('  ../attachments/202211/x.png "截图.png"  ', source) == \
        "https://study.sf.163.com/documents/uploads/projects/FAQ/202211/x.png"
    assert knowledge._image_url("/documents/uploads/a.png '标题'", source) == \
        "https://study.sf.163.com/documents/uploads/a.png"
    assert knowledge._image_url(" <https://study.sf.163.com/documents/uploads/a.png> ", source) == \
        "https://study.sf.163.com/documents/uploads/a.png"


def test_pick_images_in_article_order_with_shuffled_captions(caplog):
    names = ["aab2f", "aac27", "aaf83", "ab12e", "ab595", "17e74", "ab840", "ab871"]
    words = [f"word{i}" for i in range(14)]
    scores = [7, 14, 8, 12, 11, 10, 10, 6]
    article = ('---\nsource_url: "https://study.sf.163.com/documents/read/manual/example.md"\n---\n'
               '### 2. 应用场景\n\n' + '\n\n'.join(f'![](../attachments/202209/{name}.png)' for name in names))
    images = [{"sec": "2", "sec_title": "2. 应用场景", "url":
               f"https://study.sf.163.com/documents/uploads/projects/manual/202209/{name}.png",
               "ocr_text": " ".join(words[:score]), "caption": "", "status": "ok"}
              for name, score in zip(names, scores)]
    client = ImageMCP({("manual.md", "read_article"): article,
                       ("manual.md", "image_caption"): {"file": "manual.md", "count": 8,
                                                           "images": images[::-1], "by_section": []}})
    with caplog.at_level("INFO", logger=knowledge.__name__):
        picked = knowledge.pick_images(client, [image_item()], " ".join(words))
    assert [img["url"].rsplit("/", 1)[-1] for img in picked] == ["aab2f.png", "aac27.png", "ab12e.png"]
    assert all(img["section"] == "2. 应用场景" for img in picked)
    assert all(str(score) in caplog.text for score in (7, 14, 12))


def test_pick_images_without_captions_uses_section_and_preceding_text():
    article = '''---
source_url: "https://study.sf.163.com/documents/read/manual/example.md"
---
## 无关内容
这里介绍其他功能。
![](../attachments/202211/other.png)
### 数据源配置
打开数据源，新建连接。
![image](../attachments/202211/entry.png "入口截图")

填写连接配置并保存。
<img src="/documents/uploads/result.png" alt="结果">
#### 其他内容
![图片](/documents/uploads/other.png)
'''
    client = ImageMCP({("manual.md", "read_article"): article,
                       ("manual.md", "image_caption"): {"file": "manual.md", "count": 0,
                                                           "images": [], "error": "资产中未找到"}})
    imgs = client.images(image_item())
    assert [img["before"] for img in imgs] == ["这里介绍其他功能。", "打开数据源，新建连接。", "填写连接配置并保存。", ""]
    assert [img["text"] for img in imgs] == ["", "", "结果", ""]
    picked = knowledge.pick_images(client, [image_item()], "数据源配置 新建连接 填写连接配置并保存")
    assert [img["url"].rsplit("/", 1)[-1] for img in picked] == ["entry.png", "result.png"]
    assert picked[0]["url"] == "https://study.sf.163.com/documents/uploads/projects/manual/202211/entry.png"
    assert all(name != "get_article_images" for name, _ in client.calls)


def test_pick_images_fallback_faq_and_excluded_sources():
    faq = image_item("faq.md", "faq", "K2")
    client = ImageMCP({("faq.md", "read_article"): "File not found: faq.md",
                       ("faq.md", "image_caption"): {"file": "faq.md", "count": 0, "images": [], "error": "无资产"},
                       ("faq.md", "get_article_images"): {"file": "faq.md", "count": 2, "images": [
                           {"alt": "image", "url": "/documents/uploads/a.png '标题'"},
                           {"alt": "图片", "url": "/documents/uploads/b.png"}]}})
    items = [image_item("ticket.md", "ticket"), image_item("bug.md", "bug"), faq,
             image_item("uncited.md", cited=False)]
    assert [img["url"].rsplit("/", 1)[-1] for img in knowledge.pick_images(client, items, "无关问题")] == ["a.png", "b.png"]
    assert {args["file"] for _, args in client.calls} == {"faq.md"}


def test_pick_images_first_reference_fills_limit_and_skips_decorations():
    article = "## 配置操作\n\n" + "\n".join(f"![](/documents/uploads/{i}.png)" for i in range(5))
    captions = [{"url": f"https://study.sf.163.com/documents/uploads/{i}.png", "sec_title": "配置操作",
                 "ocr_text": "配置操作", "caption": "装饰图" if i == 0 else ""} for i in range(5)]
    client = ImageMCP({("one.md", "read_article"): article,
                       ("one.md", "image_caption"): {"file": "one.md", "count": 5, "images": captions}})
    picked = knowledge.pick_images(client, [image_item("one.md"), image_item("two.md", ref="K2")], "配置操作")
    assert [img["url"].rsplit("/", 1)[-1] for img in picked] == ["1.png", "2.png", "3.png"]
    assert {args["file"] for _, args in client.calls} == {"one.md"}


def test_image_fallback_cleans_caption_and_handles_failures():
    url = "https://study.sf.163.com/documents/uploads/entry.png"
    client = ImageMCP({("manual.md", "read_article"): knowledge.KnowledgeError("不可用"),
                       ("manual.md", "image_caption"): {"file": "manual.md", "count": 1, "images": [
                           {"url": f" <{url}> '标题'", "sec_title": "数据源配置", "caption": "",
                            "ocr_text": "新建连接", "status": "ok"}]}})
    assert [img["url"] for img in knowledge.pick_images(client, [image_item()], "数据源配置新建连接")] == [url]
    client.results[("manual.md", "image_caption")] = knowledge.KnowledgeError("不可用")
    client.results[("manual.md", "get_article_images")] = knowledge.KnowledgeError("不可用")
    assert knowledge.pick_images(client, [image_item()], "数据源配置") == []


def test_retrieve_skips_small_talk_and_unconfigured(mcp, monkeypatch):
    assert knowledge.retrieve("好的谢谢") == [] and mcp.calls == []
    monkeypatch.setattr(settings, "knowledge_mcp_url", "")
    knowledge.set_client(None)
    assert knowledge.retrieve(MSG["content"]) == []


def test_suggestion_cites_knowledge(client, fake_llm, mcp):
    fake_llm.draft_result = SuggestionDraft(can_answer=True, confidence="medium", reply="您好，请检查是否有重名报告。",
                                            reason="纠错卡", references=["K1", "[K3]", "K9"])
    _post(client)
    prompt = fake_llm.calls[-1][1]
    assert "<reference>" in prompt and "[K1] 纠错卡｜有数｜草稿，技术支持还没确认" in prompt
    assert "[K4] 缺陷单｜知数" in prompt and "同名的 sheet" in prompt
    sug = _suggestion(client)
    assert sug["status"] == "ready" and sug["knowledge_error"] is None
    # 引用的排在前面；模型编造的 K9 不算
    assert [(k["ref"], k["cited"]) for k in sug["knowledge"]] == [("K1", True), ("K3", True), ("K2", False), ("K4", False)]
    assert "content" not in sug["knowledge"][0]  # 全文不保存
    assert sug["knowledge"][1]["url"].startswith("https://study.sf.163.com/")
    # 回复末尾附上引用的公开文档链接；引用的 FAQ 里的截图放在建议卡上
    assert sug["content"].endswith("参考文档：\n《Excel导出后，打开提示Excel文件损坏》"
                                   "https://study.sf.163.com/documents/read/privatization/cjwt14")
    assert [i["url"].rsplit("/", 1)[1] for i in sug["images"]] == ["16778b3859c8af4b.png"]


def test_doc_image_to_attachment(client, monkeypatch):
    import httpx as real_httpx
    from app.api import attachments as api

    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    seen = []

    def handler(request):
        seen.append(str(request.url))
        return real_httpx.Response(200, content=png, headers={"content-type": "image/png"})

    original = real_httpx.Client
    monkeypatch.setattr(api.httpx, "Client", lambda **kw: original(transport=real_httpx.MockTransport(handler)))
    url = "https://study.sf.163.com/documents/uploads/projects/FAQ/16778b3859c8af4b.png"
    r = client.post("/api/attachments/from-url", json={"url": url})
    assert r.status_code == 201, r.text
    att = r.json()
    assert att["mime"] == "image/png" and att["filename"] == "16778b3859c8af4b.png" and seen == [url]
    # 只收公开帮助文档上的图片
    for bad in ("http://169.254.169.254/latest", "https://study.sf.163.com/documents/read/x",
                "https://study.sf.163.com/documents/uploads/../../etc/passwd"):
        assert client.post("/api/attachments/from-url", json={"url": bad}).status_code == 422


def test_knowledge_failure_still_suggests(client, fake_llm, mcp):
    mcp.fail = True
    _post(client)
    sug = _suggestion(client)
    assert sug["status"] == "ready" and sug["knowledge"] == []
    assert "知识库查询失败" in sug["knowledge_error"]
    assert "<reference>" not in fake_llm.calls[-1][1]
    # 恢复后重新生成，带上参考资料，失败原因清掉
    mcp.fail = False
    assert client.post(f"/api/suggestions/{sug['id']}/regenerate").status_code == 200
    sug = _suggestion(client)
    assert sug["knowledge_error"] is None and len(sug["knowledge"]) == 4


def test_no_knowledge_configured(client, fake_llm):
    _post(client)
    sug = _suggestion(client)
    assert sug["status"] == "ready" and sug["knowledge"] == [] and sug["knowledge_error"] is None
    assert "<reference>" not in fake_llm.calls[-1][1]


def test_parse_draft_references_optional():
    d = parse_draft('{"can_answer": true, "confidence": "high", "reply": "好", "reason": "r"}')
    assert d.references == []
    d = parse_draft('{"can_answer": true, "confidence": "high", "reply": "好", "reason": "r", "references": "K1"}')
    assert d.references == []
    d = parse_draft('{"can_answer": true, "confidence": "high", "reply": "好", "reason": "r", "references": ["K2"]}')
    assert d.references == ["K2"]


def test_article_images_skip_comments_in_code_blocks():
    """代码块里的 # 注释不算标题，图仍归在真正的段落下"""
    article = ("## 补数据\n\n先在任务列表里选中任务：\n\n```shell\n# 这是注释\nrun --date 2026\n```\n\n"
               "![](/documents/uploads/projects/easytaskops/a.png)\n")
    imgs = knowledge._article_images(article, "https://study.sf.163.com/documents/read/easytaskops/x.md")
    assert [(i["section"], i["group"]) for i in imgs] == [("补数据", 1)]
