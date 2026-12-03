"""同事的个人微信：名单上的外部账号按我方处理。"""

from datetime import datetime, timezone

COLLEAGUE = "wmColleague0123456789abcdefghijklmno"
CUSTOMER = "wmCustomer0123456789abcdefghijklmnop"
N = 0


def _msg(client, sender, content, name="客户张三", group="wrA", group_name="某银行-BD-支持"):
    global N
    N += 1
    r = client.post("/api/messages", json={
        "channel": "wecom", "external_id": f"c{N}", "group_id": group, "group_name": group_name,
        "is_external_group": True, "sender_id": sender, "sender_name": name, "content": content,
        "sent_at": datetime(2026, 11, 27, 3, N % 60, tzinfo=timezone.utc).isoformat(),
    })
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _items(client, group="wrA"):
    return {i["message"]["id"]: i for i in
            client.get("/api/conversation", params={"channel": "wecom", "group_id": group}).json()["items"]}


def test_colleague_list_treats_personal_wechat_as_staff(client, fake_llm):
    mid = _msg(client, COLLEAGUE, "这个是分区表结构没更新，加字段要带 CASCADE", name="唐伊杰")
    _msg(client, COLLEAGUE, "我看下", name="唐伊杰", group="wrB")
    _msg(client, COLLEAGUE, "稍等", name="唐伊杰", group="wrC")
    item = _items(client)[mid]
    assert item["message"]["from_customer"] is True and item["suggestion"]["status"] == "ready"

    cands = client.get("/api/colleague-accounts/candidates").json()
    assert [c["sender_id"] for c in cands] == [COLLEAGUE] and cands[0]["groups"] == 3

    r = client.post("/api/colleague-accounts", json={"sender_id": COLLEAGUE})
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["closed"] == 3 and out["account"]["name"] == "唐伊杰"
    item = _items(client)[mid]
    assert item["message"]["from_customer"] is False and item["suggestion"]["status"] == "closed"
    assert client.get("/api/colleague-accounts/candidates").json() == []

    # 之后同事再说话不生成建议；客户的问题照常
    calls = len(fake_llm.calls)
    mid2 = _msg(client, COLLEAGUE, "我确认下")
    assert _items(client)[mid2]["suggestion"] is None and len(fake_llm.calls) == calls
    mid3 = _msg(client, CUSTOMER, "抽数任务能批量改来源吗？")
    assert _items(client)[mid3]["suggestion"]["status"] == "ready"

    acc = client.get("/api/colleague-accounts").json()[0]
    assert acc["source"] == "manual" and acc["is_colleague"] is True and acc["added_by"] == "李四"

    # 移出名单后又按客户处理
    assert client.delete(f"/api/colleague-accounts/wecom/{COLLEAGUE}").status_code == 204
    assert _items(client)[mid]["message"]["from_customer"] is True
    assert client.get("/api/colleague-accounts").json() == []


def test_colleague_list_admin_only(client):
    r = client.post("/api/staff", json={"name": "王五", "username": "ww", "password": "secret-123", "role": "support"})
    assert r.status_code == 201
    from fastapi.testclient import TestClient

    from app.main import app

    c = TestClient(app)
    assert c.post("/api/auth/login", json={"username": "ww", "password": "secret-123"}).status_code == 200
    assert c.get("/api/colleague-accounts").status_code == 403
    assert c.post("/api/colleague-accounts", json={"sender_id": COLLEAGUE}).status_code == 403


def test_name_with_company_is_colleague_right_away(client, fake_llm):
    """名字里带「网易」的外部账号一说话就按我方处理，不生成建议；管理员认定不是同事后按客户处理。"""
    calls = len(fake_llm.calls)
    mid = _msg(client, COLLEAGUE, "我看下", name="网易-王建")
    item = _items(client)[mid]
    assert item["message"]["from_customer"] is False and item["suggestion"] is None and len(fake_llm.calls) == calls
    assert item["message"]["sender_kind"] == "wechat"
    assert client.get("/api/colleague-accounts/candidates").json() == []

    from app import colleagues, db
    with db.SessionLocal() as session:
        added = colleagues.auto_mark(session)
        assert [(a.name, a.source, a.reason, a.added_by) for a in added] == [("网易-王建", "auto", "名字里有「网易」", "自动识别")]
    with db.SessionLocal() as session:
        assert colleagues.auto_mark(session) == []  # 已在名单上的不重复加

    r = client.post("/api/colleague-accounts/not-colleague", json={"sender_id": COLLEAGUE})
    assert r.status_code == 200, r.text
    assert r.json()["is_colleague"] is False and r.json()["source"] == "manual" and r.json()["name"] == "网易-王建"
    assert _items(client)[mid]["message"]["from_customer"] is True
    mid2 = _msg(client, COLLEAGUE, "报表打不开了", name="网易-王建")
    assert _items(client)[mid2]["suggestion"]["status"] == "ready"
    with db.SessionLocal() as session:
        assert colleagues.auto_mark(session) == []  # 认定过不是同事的不再自动加
    assert client.get("/api/colleague-accounts/candidates").json() == []

    # 又改主意：标回同事，还没处理的建议一起结束
    r = client.post("/api/colleague-accounts", json={"sender_id": COLLEAGUE})
    assert r.status_code == 201 and r.json()["closed"] == 1 and r.json()["account"]["is_colleague"] is True
    assert _items(client)[mid2]["suggestion"]["status"] == "closed"


def test_auto_mark_by_many_customers(client):
    """在 5 家不同客户的群里说过话的外部账号自动认作同事；同一家客户的好几个群不算。"""
    from app import colleagues, db

    for i, cust in enumerate(["科博达", "通威股份", "甄云", "爱梦睡眠"]):
        _msg(client, COLLEAGUE, "好的", name="姜姜不吃姜", group=f"wrJ{i}", group_name=f"{cust}-网易-BI-支持")
    for i, name in enumerate(["东北证券-网易-BD-支持", "东北证券-网易-BI-支持", "东北证券-网易-BD-运维",
                              "东北证券(两融)-网易-BI-支持", "东北证券-网易BI-支持"]):
        _msg(client, CUSTOMER, "收到", name="李龙", group=f"wrD{i}", group_name=name)
    with db.SessionLocal() as session:
        assert colleagues.auto_mark(session) == []
    cands = {c["name"]: c for c in client.get("/api/colleague-accounts/candidates").json()}
    assert cands["姜姜不吃姜"]["customers"] == 4 and cands["李龙"]["customers"] == 1

    mid = _msg(client, COLLEAGUE, "直接打给我就行", name="姜姜不吃姜", group="wrJ9", group_name="进出口银行-网易-BI-支持")
    assert _items(client, "wrJ9")[mid]["suggestion"]["status"] == "ready"
    with db.SessionLocal() as session:
        added = colleagues.auto_mark(session)
        assert [(a.name, a.reason) for a in added] == [("姜姜不吃姜", "在 5 家客户的群里说过话")]
    item = _items(client, "wrJ9")[mid]
    assert item["message"]["from_customer"] is False and item["suggestion"]["status"] == "closed"
    assert [c["name"] for c in client.get("/api/colleague-accounts/candidates").json()] == ["李龙"]


def test_customer_key():
    from app.colleagues import customer_key

    assert customer_key("科博达-网易BI-支持", "g") == customer_key("科博达-网易-BD-支持", "g") == "科博达"
    assert customer_key("中意人寿(中科软)-网易-BI-支持", "g") == "中意人寿"
    assert customer_key("科博达BI-支持", "g") == "科博达"
    assert customer_key("网易&新核云合作沟通群", "g") == "网易&新核云合作沟通群"
    assert customer_key(None, "wrX") == "wrX"
