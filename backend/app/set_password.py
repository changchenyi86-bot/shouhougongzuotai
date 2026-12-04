"""应急：公司单点登录出故障、大家都进不去时，在服务器上给成员设一个临时密码。

配了单点登录后工作台只能用网易账号登录。应急时：
1. backend.env 加一行 PASSWORD_LOGIN_ENABLED=true，重启后台，登录页会重新出现账号密码；
2. 在后端容器里跑 `python -m app.set_password 易永洁`（工作台账号或姓名都行），打印一个随机临时密码（只显示这一次），
   对方用工作台账号 + 这个密码登录；
3. 公司登录恢复后删掉那一行再重启，账号密码登录就又关上了（设过的密码留在库里，关着时用不了）。
"""

import secrets
import sys

from sqlalchemy import func, or_, select

from app import auth, db
from app.config import settings
from app.models import Staff

# 去掉 0/O、1/l/I 这类容易看错的字符，方便念给对方
ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
LENGTH = 12


def main(argv: list[str]) -> int:
    if len(argv) != 1 or not argv[0].strip():
        print("用法：python -m app.set_password <工作台账号或姓名>", file=sys.stderr)
        return 2
    who = argv[0].strip()
    with db.SessionLocal() as session:
        found = session.scalars(select(Staff).where(
            or_(func.lower(Staff.username) == who.lower(), Staff.name == who))).all()
        if not found:
            print(f"没有账号或姓名是「{who}」的成员", file=sys.stderr)
            return 1
        if len(found) > 1:
            print(f"「{who}」对上了好几位成员（{'、'.join(s.name for s in found)}），请改用工作台账号", file=sys.stderr)
            return 1
        staff = found[0]
        if not staff.active:
            print(f"{staff.name} 的账号已停用，先在团队设置里启用", file=sys.stderr)
            return 1
        password = "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
        staff.password_hash = auth.hash_password(password)
        session.commit()
    print(f"已给 {staff.name}（工作台账号 {staff.username}）设了临时密码：{password}")
    print("这个密码只显示这一次。")
    if not settings.password_login:
        print("注意：现在只能用网易账号登录。要在 backend.env 加 PASSWORD_LOGIN_ENABLED=true 并重启后台，这个密码才能用。")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
