"""企业微信要扫码时，把画面传给工作台，管理员在工作台上用手机扫，不用跑到发送电脑前。

什么时候要扫码（12-04 真机两台都遇到过）：
- 企业微信弹出「当前设备环境异常，需通过手机企业微信扫码进行安全验证」窗口（窗口类名 WeChatLogin，几乎铺满屏幕），
  上面有 5 分钟倒计时，不扫就自动退出登录，再次登录后仍要验证；窗口上只有二维码和「退出登录」，没有「刷新」。
- 企业微信退出了登录，打开后是登录窗口（同一类窗口）：扫码登录，或点「进入企业微信」后再弹上面的验证。

怎么做：
- 认出这类窗口（ui.LOGIN_CLASSES）：发送程序那边一个键都不按（ui.NeedsScan）；这里把窗口截下来，用 OpenCV 找二维码
  （识字组件本来就带着 OpenCV；只找位置，不解码），连同上面的字、倒计时裁一块传给工作台。认不出二维码也照样传，管理员照样能扫。
- 登录着时，企业微信弹出的别的小窗口：有二维码、还有「安全验证」「扫码验证」这类字才算；聊天里客户发的二维码图片、
  消息提醒、单独打开的聊天窗口里客户说的「下线」「重新登录」都不算（这些误报会让这台电脑停发、还发泡泡告警）。
  这类小窗口只看屏幕上露出来的，被挡住就跳过：不切前台（客服电脑1 有人在用），也不让企业微信自己画（登录着时尽量不碰企业微信）。
- 二维码过期：验证窗口到点企业微信会自己退出登录；普通登录二维码上出现「刷新」「已失效」就点一下。
  企业微信退出了（这次运行期间登录过、或弹过验证）就自动重新打开一次；是我们打开的，登录窗口上有「进入企业微信」就点一下，
  好让它再弹出带新二维码的验证窗口。永远不点「退出登录」。
- 工作台上点「刷新二维码」「打开企业微信」、点截图上的按钮：心跳的回复里带回来（commands），这里照做。
  点截图只点企业微信自己的登录窗口、弹窗，聊天主界面不点。
- 二维码等于登录凭据：截图只在内存里传给工作台，不存本机、不写进日志。
"""

import io
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Protocol

log = logging.getLogger("wecom_agent")

# 普通登录二维码过期了：画面上会出现这些字
EXPIRED_WORDS = ("失效", "已过期", "点击刷新", "重新获取")
# 可以点的「刷新」按钮上的字
REFRESH_WORDS = ("刷新", "重新获取", "重新加载", "重新生成")
# 我们自己重新打开企业微信后，登录窗口上可以替人点的按钮（点了会再弹出验证窗口、出新的二维码）
ENTER_WORDS = ("进入企业微信",)
# 自动点按钮时，字里有这些的一律不点
NEVER_CLICK = ("退出", "切换", "取消", "删除")
# 验证窗口上的字（区分「要扫码验证」和「要扫码登录」）
VERIFY_WORDS = ("安全验证", "环境异常", "扫码验证", "身份验证")
# 登录着时的弹窗：同时有二维码和这些字，才算要扫码验证（聊天记录、图片查看器里客户发的二维码不算）
POPUP_WORDS = ("安全验证", "环境异常", "扫码验证", "身份验证", "扫码确认", "扫码登录")
COUNTDOWN = re.compile(r"(?<!\d)(\d{1,2})[:：](\d{2})(?!\d)")

FAST_SECONDS = 3  # 要扫码时每隔几秒看一次、心跳一次
KEEPALIVE_SECONDS = 20  # 画面没变也至少隔这么久传一次（工作台重启后能马上补上）
TEXT_EVERY_SECONDS = 10  # 登录、验证窗口上多久识一次字（看倒计时、二维码过期没有）
REFRESH_GAP_SECONDS = 10  # 自动点「刷新」「进入企业微信」至少隔这么久
ENTER_WITHIN_SECONDS = 180  # 我们打开企业微信（或管理员点了按钮）之后多久之内，替人点「进入企业微信」
SETTLE_SECONDS = 1.5  # 点了按钮后等画面变
FRONT_GAP_SECONDS = 60  # 窗口被别的程序挡住、又截不到时，至少隔这么久才把它切到前面一次（客服电脑1 有人在用）
SHOW_GAP_SECONDS = 120  # 企业微信开着却一个窗口都看不见时，至少隔这么久才去叫一次它的窗口（叫一次就是再打开一次企业微信）
NEGATIVE_KEEP = 64  # 记住多少个「看过了，不是要扫码」的弹窗，不重复识字
MAX_IMAGE_SIDE = 1800  # 传上去的画面最长边（超过就缩小一半）

NOTES = {
    "login": "企业微信要扫码登录",
    "verify": "企业微信弹出了扫码安全验证（不扫会自动退出登录）",
    "screen": "企业微信没登录",
    "not_running": "企业微信没有运行",
}


def find_qr(image) -> tuple[int, int, int, int] | None:
    """图里二维码的位置（左、上、右、下，图里的坐标）；没有返回 None。只定位、不解码：二维码的内容不读、不记。

    真机 12-04 截图实测：客服电脑2（1280×800、缩放 100%）上验证窗口的二维码只有 141 像素，普通的找法要放大 3 倍才认得出，
    QRCodeDetectorAruco 原图就认得出；客服电脑1（缩放 200%）两种原图都认得出。
    """
    try:
        import cv2
        import numpy as np
    except ImportError:  # 没有 OpenCV：认不出二维码，没登录时照样整个登录窗口传上去
        return None
    gray = np.array(image.convert("L"))
    if gray.shape[0] < 40 or gray.shape[1] < 40:
        return None
    tries = []
    if hasattr(cv2, "QRCodeDetectorAruco"):
        tries.append((cv2.QRCodeDetectorAruco(), 1))
    plain = cv2.QRCodeDetector()
    tries += [(plain, 1), (plain, 2), (plain, 3)]
    for detector, scale in tries:
        if scale > 1 and max(gray.shape) * scale > 4000:
            break
        img = gray if scale == 1 else cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_NEAREST)
        try:
            ok, points = detector.detect(img)
        except cv2.error:
            continue
        if not ok or points is None:
            continue
        pts = points.reshape(-1, 2) / scale
        x0, y0 = pts.min(axis=0)
        x1, y1 = pts.max(axis=0)
        w, h = x1 - x0, y1 - y0
        if w >= 40 and h >= 40 and 0.6 <= w / h <= 1.6:
            height, width = gray.shape
            return max(0, int(x0)), max(0, int(y0)), min(width, int(x1) + 1), min(height, int(y1) + 1)
    return None


def has_word(texts: list[str], words: tuple[str, ...]) -> bool:
    joined = "".join("".join(t.split()) for t in texts)
    return any(w in joined for w in words)


@dataclass
class Text:
    text: str
    box: tuple[int, int, int, int]  # 图里的坐标

    @property
    def center(self) -> tuple[int, int]:
        return (self.box[0] + self.box[2]) // 2, (self.box[1] + self.box[3]) // 2


def button(texts: list[Text], words: tuple[str, ...]) -> Text | None:
    """画面上可以替人点的按钮：字里有 words 之一，并且没有「退出」这类字。"""
    for t in texts:
        flat = "".join(t.text.split())
        if any(w in flat for w in words) and not any(n in flat for n in NEVER_CLICK):
            return t
    return None


def countdown(texts: list[Text]) -> int | None:
    """验证窗口上的倒计时（「04:55 内未完成安全验证，将自动退出登录」）还剩几秒；没有返回 None。"""
    for t in texts:
        m = COUNTDOWN.search(t.text)
        if m and any(w in t.text for w in ("内", "验证", "退出", "后")):
            minutes, seconds = int(m.group(1)), int(m.group(2))
            if minutes <= 30 and seconds < 60:
                return minutes * 60 + seconds
    return None


def content_box(size: tuple[int, int], qr: tuple | None, texts: list[Text]) -> tuple[int, int, int, int]:
    """要传上去的那一块：二维码和窗口上的字，四周留点边。验证窗口几乎铺满屏幕，大片空白不用传。"""
    boxes = ([qr] if qr else []) + [t.box for t in texts]
    width, height = size
    if not boxes:
        return 0, 0, width, height
    l, t, r, b = _union(boxes)
    pad = max(24, (qr[3] - qr[1]) // 4) if qr else 24
    return max(0, l - pad), max(0, t - pad), min(width, r + pad), min(height, b + pad)


def png_bytes(image) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def _thumb(image) -> bytes:
    """画面的缩略指纹：用来判断某个弹窗是不是看过了。"""
    return image.convert("L").resize((24, 24)).tobytes()


def _changed(a, b) -> bool:
    """两张画面看得出不一样（倒计时跳一秒这种小变化不算，倒计时另外报）。"""
    if a is None or b is None:
        return a is not b
    if a.size != b.size:
        return True
    from PIL import ImageChops

    diff = ImageChops.difference(a.convert("L"), b.convert("L")).point(lambda v: 255 if v > 32 else 0)
    return diff.histogram()[255] > a.size[0] * a.size[1] * 0.004


@dataclass
class Win:
    """企业微信的一个看得见的窗口。box 是屏幕坐标：左、上、右、下。"""

    hwnd: int
    cls: str
    box: tuple[int, int, int, int]


@dataclass
class Look:
    """看一眼企业微信。"""

    running: bool
    logged_in: bool = False  # 有登录着的主窗口（登录窗口、验证窗口不算）
    login: list[Win] = field(default_factory=list)  # 看得见的登录 / 验证窗口，最上面的在前
    popups: list[Win] = field(default_factory=list)  # 主窗口、登录窗口以外看得见的小窗口，最上面的在前


@dataclass
class Shot:
    kind: str  # none / login / verify / screen / not_running
    note: str = ""
    image: object | None = None  # PIL.Image，裁好的那一块
    origin: tuple[int, int] = (0, 0)  # 画面左上角在屏幕上的位置
    qr: tuple[int, int, int, int] | None = None  # 二维码在画面里的位置
    hwnds: tuple[int, ...] = ()  # 画面里有哪几个企业微信窗口（照工作台点按钮时只点这几个）
    texts: list[Text] = field(default_factory=list)  # 画面上识出的字（画面里的坐标）
    expires_in: int | None = None  # 验证窗口上的倒计时还剩几秒

    @property
    def active(self) -> bool:
        return self.kind != "none"

    @property
    def blocking(self) -> bool:
        """要扫码、没登录：这台电脑现在发不了消息。"""
        return self.kind in ("login", "verify", "screen")


class Desk(Protocol):
    """和 Windows 打交道的几件事（测试时换成假的）。"""

    def locked(self) -> bool: ...

    def look(self) -> Look: ...

    def capture(self, wins: list[Win], front: bool = True) -> tuple[object | None, tuple[int, int]]:
        """把这几个窗口截下来（叠在一起的合成一张），返回 (图, 图左上角在屏幕上的位置)。
        被别的程序挡住又直接截不到时：front=True 把窗口切到前面再截；front=False 不切，返回 (None, …)。"""

    def read(self, image) -> list[Text]: ...

    def click_own(self, x: int, y: int, hwnds: tuple[int, ...]) -> str | None:
        """在屏幕 (x, y) 点一下，前提是那里露出来的是这几个企业微信窗口之一。点了返回 None，没点返回原因。"""

    def launch(self) -> str:
        """打开企业微信，返回说明。"""

    def show_login(self) -> bool:
        """企业微信开着、但一个窗口都看不见（缩到了托盘）：把它的窗口叫出来。叫了返回 True。"""


class Uploader(Protocol):
    def scan(self, kind: str, note: str, image: bytes | None, width: int, height: int,
             qr: tuple | None, seq: int, expires_in: int | None = None) -> None: ...


AUTO_LAUNCH_MAX = 3  # 连着自动重新打开几次还没登录上就不再自动开，等管理员在工作台点（免得整夜反复开）


class Watcher:
    def __init__(self, desk: Desk, auto_open: bool = True, clock=time.monotonic, sleep=time.sleep):
        self.desk, self.auto_open, self.clock, self.sleep = desk, auto_open, clock, sleep
        self.shot = Shot("none")
        self.seq = 0  # 传上去的最后一张画面的编号
        self.scale = 1  # 传上去的画面缩小了几倍（照工作台点按钮时换算回来）
        self._sent: tuple | None = None  # 最后传上去的 (种类, 说明, 画面, 二维码位置)
        self._sent_at: float | None = None
        self._force = False
        self._armed = False  # 企业微信登录过、或弹过验证：它退出了可以自动重新打开
        self._auto_launches = 0  # 自上次登录上以来自动打开了几次
        self._launched_at: float | None = None  # 我们最近一次打开企业微信（或管理员点按钮）的时间
        self._pressed_at: float | None = None  # 最近一次自动点「刷新」「进入企业微信」的时间
        self._shown_at: float | None = None  # 最近一次自动把缩到托盘的企业微信窗口叫出来的时间
        self._texts: tuple[tuple, float, list[Text]] | None = None  # (窗口, 识字时间, 识出的字)
        self._negative: dict[tuple, float] = {}  # 看过了、不是要扫码的弹窗
        self._extra: str | None = None  # 说明后面补的话（如「已自动点了刷新」），换了种类就清掉
        self._fresh: str | None = None  # 这一轮刚做的事，要补进说明的话（换了种类也留着）

    # ---------- 看一眼 ----------

    def tick(self) -> Shot | None:
        """看一眼企业微信现在要不要扫码。屏幕锁着看不到时返回 None（不改原来的结论）。"""
        if self.desk.locked():
            return None
        look = self.desk.look()
        now = self.clock()
        if not look.running:
            if self.auto_open and self._armed and self._auto_launches < AUTO_LAUNCH_MAX:
                self._armed = False
                self._auto_launches += 1
                how = self.desk.launch()
                self._launched_at = now
                log.info("企业微信退出了（之前登录过或弹过验证，可能是验证超时自动退出），自动重新打开：%s", how)
                self._fresh = f"发送程序已自动重新打开（{how}），等它出二维码"
            return self._keep(Shot("not_running", NOTES["not_running"]))
        if look.login:
            boxes = [w.box for w in look.login]
            over = [p for p in look.popups if any(_overlap(p.box, b) for b in boxes)]
            shot = self._login(look.login + over, now)
            if shot.kind == "verify":
                self._armed = True  # 弹验证说明号是登录过的：验证超时退出后可以自动重新打开
            return self._keep(shot)
        if look.logged_in:
            if not self._armed or self._auto_launches:
                log.info("企业微信登录着")
            self._armed, self._auto_launches = True, 0
            return self._keep(self._popup(look.popups, now) or Shot("none"))
        return self._keep(self._login(look.popups, now))  # 没登录：别的样子的登录窗口、提示框

    def _keep(self, shot: Shot) -> Shot:
        if shot.kind != self.shot.kind:
            if shot.kind == "none":
                log.info("企业微信不用扫码了，可以发送")
            else:
                log.info("企业微信：%s", shot.note)  # 只记种类，不记画面、不记二维码
            self._extra = None
        if self._fresh:
            self._extra, self._fresh = self._fresh, None
        if self._extra and shot.active:
            shot.note = f"{shot.note}；{self._extra}"
        self.shot = shot
        return shot

    def _read(self, image, key: tuple, now: float, reuse: bool) -> list[Text]:
        """识字。二维码还在、窗口没变时隔一会儿才重识（字的位置不会变，倒计时也是估出来的）。"""
        if reuse and self._texts and self._texts[0] == key and now - self._texts[1] < TEXT_EVERY_SECONDS:
            return self._texts[2]
        texts = self.desk.read(image)
        self._texts = (key, now, texts)
        return texts

    def _login(self, wins: list[Win], now: float) -> Shot:
        """登录 / 验证窗口（连同叠在上面的提示框）：截下来、找二维码、读字；该点「刷新」「进入企业微信」就点。"""
        if not wins:
            opened = False
            if self._shown_at is None or now - self._shown_at >= SHOW_GAP_SECONDS:
                self._shown_at = now
                opened = self.desk.show_login()
                log.info("企业微信开着，但没登录、一个窗口都看不见：%s", "已把窗口叫出来" if opened else "没找到企业微信装在哪")
            return Shot("screen", "企业微信开着，但没登录、窗口也没打开（可能缩到了托盘）" + ("，已把窗口叫出来" if opened else ""))
        group = _cluster(wins)
        hwnds = tuple(w.hwnd for w in group)
        image, origin = self.desk.capture(group)
        qr = find_qr(image)
        texts = self._read(image, (hwnds, image.size), now, reuse=qr is not None)
        words = [t.text for t in texts]
        target = None
        if qr is None or has_word(words, EXPIRED_WORDS):
            target = button(texts, REFRESH_WORDS)
            if target is None and self._launched_at is not None and now - self._launched_at <= ENTER_WITHIN_SECONDS:
                target = button(texts, ENTER_WORDS)
        if target is not None and (self._pressed_at is None or now - self._pressed_at >= REFRESH_GAP_SECONDS):
            self._pressed_at = now
            if target.text and any(w in target.text for w in ENTER_WORDS):
                self._launched_at = None  # 一次打开只替人点一次「进入企业微信」
            why = self.desk.click_own(origin[0] + target.center[0], origin[1] + target.center[1], hwnds)
            if why:
                log.warning("没点「%s」：%s", target.text, why)
            else:
                log.info("替人点了企业微信登录窗口上的「%s」", target.text)
                self._fresh = f"已自动点了「{target.text}」"
                self.sleep(SETTLE_SECONDS)
                image, origin = self.desk.capture(group)
                qr = find_qr(image)
                texts = self._read(image, (hwnds, image.size), self.clock(), reuse=False)
                words = [t.text for t in texts]
        if qr is not None:
            kind = "verify" if has_word(words, VERIFY_WORDS) else "login"
            note = NOTES[kind]
        else:
            kind = "screen"
            note = "企业微信没登录，画面上没认出二维码（可以在工作台的截图上点按钮）"
        return self._crop(Shot(kind, note, image, origin, qr, hwnds, texts, countdown(texts) if qr else None))

    def _popup(self, wins: list[Win], now: float) -> Shot | None:
        """登录着：企业微信弹出的小窗口里有二维码，还有「安全验证」「扫码验证」这类字，就是要扫码验证。
        没有二维码的不识字（消息提醒、聊天窗口里的字不看）；被挡住截不到的跳过，不切到前面。"""
        for win in wins:
            image, origin = self.desk.capture([win], front=False)
            if image is None:
                continue
            key = (win.hwnd, win.box, _thumb(image))
            if key in self._negative:
                continue
            qr = find_qr(image)
            if qr is None:
                self._remember(key, now)
                continue
            texts = self.desk.read(image)
            if has_word([t.text for t in texts], POPUP_WORDS):
                return self._crop(Shot("verify", NOTES["verify"], image, origin, qr, (win.hwnd,), texts, countdown(texts)))
            self._remember(key, now)
        return None

    def _crop(self, shot: Shot) -> Shot:
        l, t, r, b = content_box(shot.image.size, shot.qr, shot.texts)
        if (l, t, r, b) == (0, 0, *shot.image.size):
            return shot
        shot.image = shot.image.crop((l, t, r, b))
        shot.origin = (shot.origin[0] + l, shot.origin[1] + t)
        if shot.qr:
            shot.qr = (shot.qr[0] - l, shot.qr[1] - t, shot.qr[2] - l, shot.qr[3] - t)
        shot.texts = [Text(x.text, (x.box[0] - l, x.box[1] - t, x.box[2] - l, x.box[3] - t)) for x in shot.texts]
        return shot

    def _remember(self, key: tuple, now: float) -> None:
        self._negative[key] = now
        if len(self._negative) > NEGATIVE_KEEP:
            for old in sorted(self._negative, key=self._negative.get)[: len(self._negative) - NEGATIVE_KEEP]:
                del self._negative[old]

    # ---------- 传给工作台 ----------

    def publish(self, server: Uploader) -> None:
        """画面变了、或者隔了一阵，就把现在的画面传给工作台；不用扫了就告诉工作台清掉。"""
        shot = self.shot
        now = self.clock()
        if not shot.active:
            if self._sent is None or self._sent[0] != "none":
                server.scan("none", "", None, 0, 0, None, self.seq)
                self._sent, self._sent_at = ("none", "", None, None), now
            return
        sent = self._sent
        changed = (sent is None or sent[0] != shot.kind or sent[1] != shot.note or sent[3] != shot.qr
                   or _changed(sent[2], shot.image))
        due = self._sent_at is None or now - self._sent_at >= KEEPALIVE_SECONDS
        if not (changed or due or self._force):
            return
        if changed or self._force:
            self.seq = max(self.seq + 1, int(time.time() * 1000))
        image, scale, qr = shot.image, 1, shot.qr
        if image is not None and max(image.size) > MAX_IMAGE_SIDE:
            scale = 2
            image = image.resize((image.size[0] // 2, image.size[1] // 2))
            qr = tuple(v // 2 for v in qr) if qr else None
        server.scan(shot.kind, shot.note, png_bytes(image) if image is not None else None,
                    image.size[0] if image is not None else 0, image.size[1] if image is not None else 0,
                    qr, self.seq, shot.expires_in)
        self.scale = scale
        self._sent, self._sent_at, self._force = (shot.kind, shot.note, shot.image, shot.qr), now, False

    # ---------- 照工作台说的做 ----------

    def handle(self, commands: list[dict]) -> None:
        for command in commands:
            kind, who = command.get("type"), command.get("by") or "管理员"
            try:
                if kind == "refresh":
                    self._refresh(who)
                elif kind == "click":
                    self._click(command, who)
                elif kind == "open":
                    self._open(who)
                else:
                    log.info("不认识工作台的操作 %s，跳过", kind)
                    continue
            except Exception:  # noqa: BLE001  照做出错不影响心跳和发送
                log.exception("照工作台的操作（%s）做时出错", kind)
            self._force = True

    def _refresh(self, who: str) -> None:
        """「刷新二维码」：企业微信没开就打开；画面上有「刷新」就点；不然重新截一张。"""
        self._launched_at = self.clock()  # 接下来出「进入企业微信」可以替人点
        self._pressed_at = None
        self._texts = None
        look = self.desk.look()
        if not look.running:
            how = self.desk.launch()
            log.info("%s 点了「刷新二维码」：企业微信没在运行，已打开（%s）", who, how)
            self._fresh = f"已按工作台的要求打开企业微信（{how}），等它出二维码"
        else:
            log.info("%s 点了「刷新二维码」：重新看一眼", who)
        self.tick()

    def _click(self, command: dict, who: str) -> None:
        shot = self.shot
        if shot.image is None or not shot.hwnds:
            log.info("%s 在截图上点了一下：现在没有要扫码的画面，不点", who)
            return
        if int(command.get("seq") or 0) != self.seq:
            log.info("%s 点的是旧画面，不点", who)
            return
        x, y = int(command.get("x") or 0) * self.scale, int(command.get("y") or 0) * self.scale
        width, height = shot.image.size
        if not (0 <= x < width and 0 <= y < height):
            log.info("%s 点的位置不在画面里，不点", who)
            return
        why = self.desk.click_own(shot.origin[0] + x, shot.origin[1] + y, shot.hwnds)
        if why:
            log.warning("%s 在截图上点了一下，没点：%s", who, why)
            self._fresh = f"刚才没点：{why}"
            return
        log.info("%s 在截图上点了一下，已在企业微信窗口上照着点了", who)
        self._fresh = f"已照{who}在截图上点的位置点了一下"
        self.sleep(SETTLE_SECONDS)
        self._texts = None
        self.tick()

    def _open(self, who: str) -> None:
        self._launched_at = self.clock()
        look = self.desk.look()
        if not look.running:
            how = self.desk.launch()
            log.info("%s 点了「打开企业微信」：%s", who, how)
            self._fresh = f"已按工作台的要求打开企业微信（{how}），等它出二维码"
        elif not look.logged_in and not look.login and not look.popups:
            shown = self.desk.show_login()
            log.info("%s 点了「打开企业微信」：%s", who, "已把窗口叫出来" if shown else "没找到能叫出来的窗口")
        else:
            log.info("%s 点了「打开企业微信」：企业微信已经开着", who)
        self.sleep(SETTLE_SECONDS)
        self.tick()

    @property
    def interval(self) -> float | None:
        """要扫码、没登录时心跳快一点（几秒一次），工作台上的画面、按钮反应才快；平时返回 None 用原来的间隔。"""
        return FAST_SECONDS if self.shot.active else None


def _cluster(wins: list[Win]) -> list[Win]:
    """叠在一起的几个窗口（登录窗口和上面弹出的提示框）算一组；有几组时取面积最大的那组。最上面的在前。"""
    groups: list[list[Win]] = []
    for win in wins:
        hit = [g for g in groups if any(_overlap(win.box, o.box) for o in g)]
        merged = [win]
        for g in hit:
            merged += g
            groups.remove(g)
        groups.append(sorted(merged, key=wins.index))

    def area(group: list[Win]) -> int:
        l, t, r, b = _union([w.box for w in group])
        return (r - l) * (b - t)

    return max(groups, key=area)


def _overlap(a: tuple, b: tuple) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _union(boxes: list[tuple]) -> tuple[int, int, int, int]:
    return min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)
