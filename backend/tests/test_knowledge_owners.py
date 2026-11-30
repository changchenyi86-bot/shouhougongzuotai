"""知识库按群分给负责人；混合群（BI + 中台）按产品线分给 BI 负责人或中台负责人。"""

from app import db, knowledge_owners
from app.ai import reflow

from .test_feedback import _adopt, _msg, _sug, support

MIXED = ("wrMix", "某证券-BI+BD-支持群")


def _teams(client):
    return {t["name"]: t["id"] for t in client.get("/api/teams").json()}


def _member(client, name, username, team):
    c = support(client, name, username)
    assert client.patch(f"/api/staff/{c.staff_id}", json={"team_id": _teams(client)[team]}).status_code == 200
    return c


def _knowledge(client, fake_llm, branch, content):
    fake_llm.results[reflow.Judgement] = reflow.Judgement(
        general=True, reason="通用", title=content, question=content, answer="这样做就行。", branch=branch)
    mid = _msg(client, content, group=MIXED[0], name=MIXED[1])
    _adopt(client, _sug(client, mid, group=MIXED[0])["id"], "您好，按这个步骤操作就行，有问题再找我们。")
    cid = _sug(client, mid, group=MIXED[0])["candidate"]["id"]
    assert client.post(f"/api/candidates/{cid}/confirm", json={}).json()["status"] == "pending"
    return cid


def test_mixed_group_split_by_line(client, fake_llm):
    bi = _member(client, "王五", "ww", "BI 组")
    ed = _member(client, "陈七", "cq", "中台组")
    other = _member(client, "赵六", "zl", "BI 组")
    _msg(client, "你好", group=MIXED[0], name=MIXED[1])
    groups = {g["group_id"]: g for g in client.get("/api/groups").json()}
    assert groups[MIXED[0]]["mixed"] is True and groups[MIXED[0]]["line_owners"] == {"bi": None, "ed": None}
    assert client.put("/api/groups/owner", json={"channel": "wecom", "group_id": MIXED[0],
                                                 "owner_id": bi.staff_id}).status_code == 204
    # 中台那条线单独设负责人；只有管理员能设
    body = {"channel": "wecom", "group_id": MIXED[0], "line": "ed", "owner_id": ed.staff_id}
    assert bi.put("/api/groups/line-owner", json=body).status_code == 403
    assert client.put("/api/groups/line-owner", json=body).status_code == 204
    assert client.get("/api/groups").json()[0]["line_owners"]["ed"]["name"] == "陈七"

    bi_cid = _knowledge(client, fake_llm, "有数", "看板怎么分享")
    ed_cid = _knowledge(client, fake_llm, "数据中台", "离线任务怎么重跑")
    general = _knowledge(client, fake_llm, "通用", "怎么改登录密码")

    def pending(c):
        return {x["id"]: x["assignee"] for x in c.get("/api/candidates", params={"view": "pending"}).json()}

    assert pending(bi) == {bi_cid: "王五", general: "王五"}  # 有数的和通用的归群负责人（BI）
    assert pending(ed) == {ed_cid: "陈七"}
    assert pending(other) == {}
    assert len(pending(client)) == 3  # 管理员看全部
    assert ed.get("/api/candidates/counts").json()["pending"] == 1
    assert ed.post(f"/api/candidates/{bi_cid}/approve", json={}).status_code == 403
    assert ed.post(f"/api/candidates/{ed_cid}/approve", json={}).json()["reviewer"] == "陈七"
    # 中台负责人也能看这个群的会话（审核时回去看上下文）
    assert ed.get("/api/conversation", params={"channel": "wecom", "group_id": MIXED[0]}).status_code == 200
    assert other.get("/api/conversation", params={"channel": "wecom", "group_id": MIXED[0]}).status_code == 403


def test_infer_line_owners(client, fake_llm):
    bi = _member(client, "王五", "ww", "BI 组")
    _member(client, "陈七", "cq", "中台组")
    _msg(client, "你好", group=MIXED[0], name=MIXED[1])
    _msg(client, "你好", group="wrOnlyBI", name="某银行-有数项目群")
    client.put("/api/groups/owner", json={"channel": "wecom", "group_id": MIXED[0], "owner_id": bi.staff_id})
    # 陈七在这个群回复过：推断为中台负责人
    mid = _msg(client, "离线任务失败了", group=MIXED[0], name=MIXED[1])
    from app.models import Suggestion
    import uuid

    with db.SessionLocal() as session:
        session.get(Suggestion, uuid.UUID(_sug(client, mid, group=MIXED[0])["id"])).handled_by = "陈七"
        session.commit()
    with db.SessionLocal() as session:
        rows = knowledge_owners.infer(session)
    assert len(rows) == 1  # 只有混合群
    assert rows[0]["bi"] == "王五" and rows[0]["ed"] == "陈七" and "回复最多" in rows[0]["ed_basis"]
    with db.SessionLocal() as session:
        knowledge_owners.infer(session, apply=True)
    line = client.get("/api/groups").json()
    mixed = next(g for g in line if g["group_id"] == MIXED[0])
    assert mixed["line_owners"]["bi"]["name"] == "王五" and mixed["line_owners"]["ed"]["name"] == "陈七"


def test_ticket_knowledge_goes_to_ticket_group_owner(client, fake_llm):
    from app.models import Channel, KnowledgeCandidate, Ticket

    owner = _member(client, "孙八", "sb", "BI 组")
    _msg(client, "你好", group="wrTk", name="某银行-有数群")
    assert client.put("/api/groups/owner", json={"channel": "wecom", "group_id": "wrTk",
                                                 "owner_id": owner.staff_id}).status_code == 204
    with db.SessionLocal() as session:
        ticket = Ticket(number="GD-261130-901", title="工单知识", kind="follow_up", source="manual", created_by="李四",
                        channel=Channel.WECOM, group_id="wrTk")
        session.add(ticket)
        session.flush()
        cand = KnowledgeCandidate(ticket_id=ticket.id, title="看板导出", question="看板导出失败？", answer="清缓存。",
                                  branch="有数", status="pending", auto_flags=["ticket"])
        session.add(cand)
        session.commit()
        cid = str(cand.id)
    items = {x["id"]: x["assignee"] for x in owner.get("/api/candidates", params={"view": "pending"}).json()}
    assert items == {cid: "孙八"}
