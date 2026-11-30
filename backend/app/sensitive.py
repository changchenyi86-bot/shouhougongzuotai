"""粗查一段文字里有没有不能给别的客户看的信息（手机号、邮箱、IP、密码口令）。

只是兜底：客户名称、人名、账号这类没有固定格式的，由 AI 检查（app/ai/auto_review.py）。
"""

import re

_IP = re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])")
_PATTERNS = [
    ("手机号", re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)")),
    ("邮箱", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")),
    ("密码或密钥", re.compile(
        r"(?i)(?:密码|口令|password|passwd|pwd|token|secret|access[_ ]?key|secret[_ ]?key)\s*(?:是|为)?\s*[:：=]\s*\S{4,}")),
]
# 四段数字也可能是版本号（如 6.3.0.1）：第一段 10 以上、前面不是 v / 版本 的才算 IP
_VERSION_BEFORE = re.compile(r"(?i)(?:v|版本|version)\s*$")


def _ips(text: str) -> list[str]:
    out = []
    for m in _IP.finditer(text):
        parts = [int(p) for p in m.group(0).split(".")]
        if any(p > 255 for p in parts) or parts[0] < 10 or m.group(0) in ("127.0.0.1",):
            continue
        if _VERSION_BEFORE.search(text[max(0, m.start() - 8):m.start()]):
            continue
        out.append(m.group(0))
    return out


def hits(text: str | None) -> list[str]:
    """查到的敏感信息类别，如 ["手机号", "IP 地址"]；没有返回空。"""
    text = text or ""
    found = [label for label, pattern in _PATTERNS if pattern.search(text)]
    if _ips(text):
        found.append("IP 地址")
    return found
