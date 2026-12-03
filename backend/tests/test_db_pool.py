"""12-03 白屏：数据库连接池比处理请求的线程少，连接被占满后整个后台卡死。"""

from app import auth, db
from app.config import settings


def test_pool_has_room_for_every_request_thread():
    # FastAPI 同步接口最多 40 个线程同时跑，加上生成建议、评测的后台线程，连接池都要放得下
    request_threads = 40
    assert settings.db_pool_size + settings.db_max_overflow >= request_threads + settings.ai_workers + settings.eval_workers
    assert settings.db_pool_timeout <= 15


def test_login_check_gives_back_the_connection(client):
    cookie = client.cookies.get(auth.COOKIE)
    assert cookie
    with db.SessionLocal() as session:
        staff = auth.current_staff(wb_session=cookie, session=session)
        # 接口函数还要排队等线程：查完登录信息不能占着连接（事务）等
        assert not session.in_transaction()
        assert staff.name == "李四"


def test_upload_still_saves(client):
    r = client.post("/api/attachments", files={"file": ("a.txt", b"hello", "text/plain")})
    assert r.status_code == 201, r.text
    assert r.json()["filename"] == "a.txt"
