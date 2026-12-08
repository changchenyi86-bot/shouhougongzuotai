"""发不出去时的提示（12-07 用户定）：同事不在客户群里，没有「复制后自己发」这条路，要找泡泡群 @技术支持小易 或易永洁。"""
from pathlib import Path

from app import send_queue

ROOT = Path(__file__).resolve().parents[2]
# 再出现这些说法就是又在叫人复制后自己发
BANNED = ("复制后手动发", "复制后在企业微信里手动", "只能复制文字", "我已手动发送", "手动撤回", "只复制文字，我自己发")


def test_no_hint_tells_people_to_copy_and_send_themselves():
    hits = []
    for base, exts in ((ROOT / "backend" / "app", {".py"}), (ROOT / "web" / "src", {".ts", ".tsx"})):
        if not base.exists():  # 后端镜像里没有前端代码
            continue
        for f in base.rglob("*"):
            if f.suffix in exts:
                text = f.read_text(encoding="utf-8")
                hits += [f"{f.relative_to(ROOT)}: {w}" for w in BANNED if w in text]
    assert hits == []


def test_not_sent_says_who_to_ask():
    assert send_queue.not_sent("飞书机器人没连上。") == (
        "飞书机器人没连上，消息没发出去。请在泡泡「大数据客户成功部」群 @技术支持小易，或直接找易永洁")
