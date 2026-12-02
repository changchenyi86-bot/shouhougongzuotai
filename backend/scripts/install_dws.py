"""构建后端镜像时装钉钉官方命令行工具 dws（工作台以钉钉账号本人的身份收发群消息靠它）。

只取 Linux 二进制，并按钉钉在 npm 包里公布的 sha256 核对，对不上就不装。来源按顺序试：
GitHub 发布页 → Gitee 镜像 → npm 镜像（整个 npm 包约 140 MB，最慢，最后才用）。
都失败时退出码非 0；Dockerfile 里允许失败，钉钉功能会显示「服务器上没有钉钉命令行工具」，不影响其他功能。
"""

import hashlib
import io
import json
import os
import platform
import sys
import tarfile
import urllib.request

VERSION = os.environ.get("DWS_VERSION", "1.0.70")
# 来自 dingtalk-workspace-cli@1.0.70 的 package.json（dwsUpgrade.assets）和 assets/checksums.txt
SHA256 = {
    "amd64": os.environ.get("DWS_SHA256_AMD64", "b3273c91b23d7f300c5b1dae0a6737919fffc2badd3a9834de3289d3e89cdb81"),
    "arm64": os.environ.get("DWS_SHA256_ARM64", "b5631700e7c86f88fdfcb9278aa28ca83577832991089a23cf77968e414d02b8"),
}
REPO = "DingTalk-Real-AI/dingtalk-workspace-cli"
NPM_REGISTRY = os.environ.get("NPM_REGISTRY", "https://registry.npmmirror.com").rstrip("/")
TARGET = os.environ.get("DWS_TARGET", "/usr/local/bin/dws")


def arch() -> str:
    machine = platform.machine().lower()
    return "arm64" if machine in ("aarch64", "arm64") else "amd64"


def fetch(url: str, timeout: int) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "shouhou-workbench-build"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def from_github(name: str) -> bytes:
    return fetch(f"https://github.com/{REPO}/releases/download/v{VERSION}/{name}", 180)


def from_gitee(name: str) -> bytes:
    release = json.loads(fetch(f"https://gitee.com/api/v5/repos/{REPO}/releases/tags/v{VERSION}", 30))
    for asset in release.get("assets") or []:
        if asset.get("name") == name and asset.get("browser_download_url"):
            return fetch(asset["browser_download_url"], 180)
    raise RuntimeError("Gitee 发布页里没有这个文件")


def from_npm(name: str) -> bytes:
    data = fetch(f"{NPM_REGISTRY}/dingtalk-workspace-cli/-/dingtalk-workspace-cli-{VERSION}.tgz", 600)
    with tarfile.open(fileobj=io.BytesIO(data)) as pkg:
        member = pkg.extractfile(f"package/assets/{name}")
        if member is None:
            raise RuntimeError("npm 包里没有这个文件")
        return member.read()


def main() -> int:
    a = arch()
    name = f"dws-linux-{a}.tar.gz"
    for source in (from_github, from_gitee, from_npm):
        try:
            data = source(name)
        except Exception as exc:  # noqa: BLE001  换下一个来源
            print(f"dws：{source.__name__} 下载失败：{exc}", file=sys.stderr)
            continue
        digest = hashlib.sha256(data).hexdigest()
        if digest != SHA256[a]:
            print(f"dws：{source.__name__} 下载的文件校验不对（{digest}），不用", file=sys.stderr)
            continue
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            member = next((m for m in archive.getmembers() if os.path.basename(m.name) == "dws" and m.isfile()), None)
            if member is None:
                print("dws：压缩包里没有 dws 可执行文件", file=sys.stderr)
                return 1
            binary = archive.extractfile(member).read()
        with open(TARGET, "wb") as out:
            out.write(binary)
        os.chmod(TARGET, 0o755)
        print(f"dws {VERSION}（{a}）已装到 {TARGET}，来源 {source.__name__}")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
