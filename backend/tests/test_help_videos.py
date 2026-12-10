"""「操作演示」页（12-10 用户要求）：演示视频放进工作台，登录了就能看，不用再靠人转发。"""

import io
import json
import uuid
from fractions import Fraction

import av
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import attachments, help_videos
from app.config import settings
from app.main import app
from app.models import Attachment


@pytest.fixture(autouse=True)
def _files(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "attachment_dir", str(tmp_path / "att"))


def _video(seconds=3, codec="libx264", color=(200, 40, 40)) -> bytes:
    """内存里做一段很小的 mp4。"""
    buf = io.BytesIO()
    with av.open(buf, "w", format="mp4") as out:
        s = out.add_stream(codec, rate=10)
        s.width, s.height, s.pix_fmt = 64, 48, "yuv420p"
        s.time_base = Fraction(1, 10)
        for i in range(seconds * 10):
            img = np.zeros((48, 64, 3), dtype=np.uint8)
            img[:, :] = color
            img[:, : i % 64] = 255
            frame = av.VideoFrame.from_ndarray(img, format="rgb24")
            frame.pts = i
            for p in s.encode(frame):
                out.mux(p)
        for p in s.encode():
            out.mux(p)
    return buf.getvalue()


def _upload(client, data=None, **form):
    form = {"title": "提交升级：从会话到升级完成", **form}
    if "chapters" in form and not isinstance(form["chapters"], str):
        form["chapters"] = json.dumps(form["chapters"], ensure_ascii=False)
    return client.post("/api/help-videos", data=form,
                       files={"file": ("提交升级-操作演示.mp4", data or _video(), "video/mp4")})


def _support(client, role="support"):
    teams = {t["name"]: t for t in client.get("/api/teams").json()}
    team = "开发" if role == "developer" else "BI 组"
    r = client.post("/api/staff", json={"name": f"同事{role}", "username": f"u{role}", "password": "secret-123",
                                        "role": role, "team_id": teams[team]["id"]})
    assert r.status_code == 201, r.text
    c = TestClient(app)
    assert c.post("/api/auth/login", json={"username": f"u{role}", "password": "secret-123"}).status_code == 200
    return c


def test_admin_uploads_and_colleague_watches(client):
    r = _upload(client, description="客户要升级时看", topic="upgrade",
                chapters=[{"at": 2, "title": "第 1 步 提交升级"}, {"at": 0, "title": "开头"}])
    assert r.status_code == 201, r.text
    v = r.json()
    assert v["duration"] == 3 and v["topic"] == "upgrade" and v["description"] == "客户要升级时看"
    assert [c["title"] for c in v["chapters"]] == ["开头", "第 1 步 提交升级"]  # 按时间排好
    assert v["poster_url"] and v["video_url"].startswith(f"/api/help-videos/{v['id']}/video?v=")

    colleague = _support(client)
    [listed] = colleague.get("/api/help-videos").json()
    assert listed["id"] == v["id"]
    # 视频能拖进度：按 Range 分段给
    whole = colleague.get(v["video_url"])
    assert whole.status_code == 200 and whole.headers["content-type"] == "video/mp4"
    assert whole.headers["accept-ranges"] == "bytes" and "inline" in whole.headers["content-disposition"]
    part = colleague.get(v["video_url"], headers={"Range": "bytes=0-99"})
    assert part.status_code == 206 and len(part.content) == 100 and part.content == whole.content[:100]
    poster = colleague.get(v["poster_url"])
    assert poster.status_code == 200 and poster.content[:3] == b"\xff\xd8\xff"
    # 同事只能看，不能改
    assert colleague.patch(f"/api/help-videos/{v['id']}", json={"title": "x"}).status_code == 403
    assert colleague.delete(f"/api/help-videos/{v['id']}").status_code == 403
    assert _upload(colleague).status_code == 403


def test_not_logged_in_or_developer_cannot_watch(client):
    v = _upload(client).json()
    outsider = TestClient(app)
    assert outsider.get("/api/help-videos").status_code == 401
    assert outsider.get(v["video_url"]).status_code == 401
    dev = _support(client, "developer")
    assert dev.get("/api/help-videos").status_code == 403
    assert dev.get(v["video_url"]).status_code == 403


def test_rejects_what_browsers_cannot_play(client):
    r = client.post("/api/help-videos", data={"title": "x"}, files={"file": ("a.mp4", b"not a video", "video/mp4")})
    assert r.status_code == 422 and "不是视频" in r.json()["detail"]
    r = _upload(client, _video(codec="mpeg4"))
    assert r.status_code == 422 and "H.264" in r.json()["detail"]
    r = _upload(client, chapters=[{"at": 99, "title": "超出"}])
    assert r.status_code == 422 and "超出" in r.json()["detail"]
    assert client.get("/api/help-videos").json() == []


def test_one_entry_per_dialog_edit_order_replace_delete(client):
    a = _upload(client, title="提交升级", topic="upgrade").json()
    b = _upload(client, title="提交工单", topic="ticket").json()
    # 把升级弹窗的入口给 b：a 让出来
    r = client.patch(f"/api/help-videos/{b['id']}", json={"topic": "upgrade", "description": "新说明",
                                                          "chapters": [{"at": 1, "title": "第 1 步"}]})
    assert r.status_code == 200 and r.json()["topic"] == "upgrade" and r.json()["description"] == "新说明"
    topics = {v["id"]: v["topic"] for v in client.get("/api/help-videos").json()}
    assert topics == {a["id"]: None, b["id"]: "upgrade"}
    assert client.patch(f"/api/help-videos/{a['id']}", json={"topic": "别处"}).status_code == 422
    assert client.patch(f"/api/help-videos/{a['id']}", json={"title": "  "}).status_code == 422

    # 排序
    assert [v["id"] for v in client.get("/api/help-videos").json()] == [a["id"], b["id"]]
    assert [v["id"] for v in client.post("/api/help-videos/order", json={"ids": [b["id"], a["id"]]}).json()] == [b["id"], a["id"]]
    assert [v["id"] for v in client.get("/api/help-videos").json()] == [b["id"], a["id"]]

    # 换成重录的视频：地址变了，旧文件删掉，分步留着
    old_file = attachments.path_of(uuid.UUID(hex=_att_hex(client, b)))
    assert old_file.exists()
    r = client.put(f"/api/help-videos/{b['id']}/file", files={"file": ("重录.mp4", _video(seconds=4, color=(0, 0, 200)), "video/mp4")})
    assert r.status_code == 200, r.text
    nb = r.json()
    assert nb["duration"] == 4 and nb["video_url"] != b["video_url"] and nb["chapters"] == [{"at": 1, "title": "第 1 步"}]
    assert nb["topic"] == "upgrade" and nb["filename"] == "重录.mp4"
    assert not old_file.exists()
    assert client.get(nb["video_url"]).status_code == 200

    # 删除：文件一起删
    new_file = attachments.path_of(uuid.UUID(hex=_att_hex(client, nb)))
    assert client.delete(f"/api/help-videos/{b['id']}").status_code == 204
    assert not new_file.exists()
    assert [v["id"] for v in client.get("/api/help-videos").json()] == [a["id"]]
    assert client.get(nb["video_url"]).status_code == 404


def _att_hex(client, v) -> str:
    from app import db
    from app.models import HelpVideo

    with db.SessionLocal() as s:
        return s.get(HelpVideo, v["id"]).attachment_id.hex


def test_parse_chapters_text():
    assert help_videos.parse_chapters("0:00 开头\n\n1:10 第 2 步 BI 运维审批并排期\n0:10  第 1 步 提交升级 ") == [
        {"at": 0, "title": "开头"}, {"at": 10, "title": "第 1 步 提交升级"}, {"at": 70, "title": "第 2 步 BI 运维审批并排期"}]
    assert help_videos.parse_chapters("1:02:03 很长")[0]["at"] == 3723
    with pytest.raises(help_videos.VideoError, match="第 1 行"):
        help_videos.parse_chapters("第 1 步 没写时间")


def test_command_line_add_and_replace(client, tmp_path, capsys):
    f = tmp_path / "提交工单-操作演示.mp4"
    f.write_bytes(_video())
    ch = tmp_path / "分步.txt"
    ch.write_text("0:00 开头\n0:02 第 1 步 转工单\n", encoding="utf-8")
    help_videos.main(["add", str(f), "--title", "提交工单：从会话到结案", "--topic", "ticket", "--chapters", str(ch)])
    [v] = client.get("/api/help-videos").json()
    assert v["title"] == "提交工单：从会话到结案" and v["topic"] == "ticket" and len(v["chapters"]) == 2
    help_videos.main(["replace", str(v["id"]), str(f)])
    [v2] = client.get("/api/help-videos").json()
    assert v2["video_url"] != v["video_url"] and len(v2["chapters"]) == 2
    help_videos.main(["list"])
    assert "提交工单：从会话到结案" in capsys.readouterr().out
    from app import db

    with db.SessionLocal() as s:  # 旧文件的附件记录也删了
        assert s.query(Attachment).filter(Attachment.source == "help").count() == 2  # 视频 + 封面
