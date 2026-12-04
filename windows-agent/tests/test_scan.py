"""企业微信要扫码时把画面传给工作台：认出验证 / 登录窗口和二维码、倒计时、自动重新打开、照做工作台的操作。"""

import pytest
from PIL import Image, ImageDraw

from wecom_agent import scan
from wecom_agent.config import AgentConfig
from wecom_agent.runner import Runner
from wecom_agent.scan import Look, Text, Watcher, Win

cv2 = pytest.importorskip("cv2")
np = pytest.importorskip("numpy")

VERIFY_TEXTS = [("当前设备环境异常，需通过手机企业微信扫码进行安全验证", (444, 225, 838, 245)),
                ("04:55内未完成安全验证，将自动退出登录，再次登录后仍需验证", (451, 255, 830, 271)),
                ("退出登录", (611, 501, 669, 522))]


def qr_image(size: int) -> Image.Image:
    """一张二维码（内容是假的），边长约 size 像素：模块按最近邻放大，和屏幕上画出来的一样。"""
    code = cv2.QRCodeEncoder.create().encode("https://example.invalid/not-a-real-login-code-0123456789abcdef")
    return Image.fromarray(code).resize((size, size), Image.NEAREST)


def verify_window(qr_size=141, at=(569, 312), size=(1280, 752)) -> Image.Image:
    """仿 12-04 客服电脑2 上截到的验证窗口：1280×752，二维码 141 像素。"""
    img = Image.new("RGB", size, (246, 247, 249))
    draw = ImageDraw.Draw(img)
    draw.rectangle((at[0] - 8, at[1] - 8, at[0] + qr_size + 8, at[1] + qr_size + 8), fill="white")
    img.paste(qr_image(qr_size), at)
    draw.rectangle((592, 495, 688, 527), fill=(230, 230, 230))
    return img


@pytest.mark.parametrize("qr_size", [141, 283])
def test_find_qr_on_screen_sized_codes(qr_size):
    img = verify_window(qr_size)
    x0, y0, x1, y1 = scan.find_qr(img)
    # 生成的码四周带 4 格空白，找到的是里面的码：在贴进去的那块里面，差不多那么大
    assert 569 <= x0 < x1 <= 569 + qr_size and 312 <= y0 < y1 <= 312 + qr_size
    assert x1 - x0 >= qr_size * 0.7 and y1 - y0 >= qr_size * 0.7


def test_find_qr_nothing_on_plain_window():
    assert scan.find_qr(Image.new("RGB", (800, 600), "white")) is None
    assert scan.find_qr(Image.new("RGB", (20, 20), "white")) is None


def test_countdown_and_buttons():
    texts = [Text(t, b) for t, b in VERIFY_TEXTS]
    assert scan.countdown(texts) == 295
    assert scan.countdown([Text("17:09", (0, 0, 1, 1))]) is None  # 不是倒计时（没有「内」「验证」这类字）
    assert scan.button(texts, ("登录",)) is None  # 「退出登录」永远不替人点
    assert scan.button([Text("进入企业微信", (0, 0, 9, 9))], scan.ENTER_WORDS).text == "进入企业微信"


class FakeDesk:
    def __init__(self):
        self.locked_now = False
        self.running = True
        self.logged_in = True
        self.login: list[Win] = []
        self.popups: list[Win] = []
        self.images: dict[int, Image.Image] = {}
        self.texts: dict[int, list[tuple[str, tuple]]] = {}
        self.reads = 0
        self.clicks: list[tuple[int, int, tuple]] = []
        self.launches = 0
        self.on_click = None
        self.on_launch = None
        self.covered: set[int] = set()  # 被别的程序挡住、又直接截不到的窗口
        self.shows = 0

    def locked(self):
        return self.locked_now

    def look(self):
        if not self.running:
            return Look(False)
        return Look(True, self.logged_in and not self.login, list(self.login), list(self.popups))

    def capture(self, wins, front=True):
        win = wins[0]
        if win.hwnd in self.covered and not front:
            return None, (win.box[0], win.box[1])
        return self.images[win.hwnd].copy(), (win.box[0], win.box[1])

    def read(self, image):
        self.reads += 1
        for hwnd, img in self.images.items():
            if img.size == image.size:
                return [Text(t, b) for t, b in self.texts.get(hwnd, [])]
        return []

    def click_own(self, x, y, hwnds):
        self.clicks.append((x, y, hwnds))
        if self.on_click:
            self.on_click(x, y)
        return None

    def launch(self):
        self.launches += 1
        self.running = True
        if self.on_launch:
            self.on_launch()
        return "打开了"

    def show_login(self):
        self.shows += 1
        return True


class FakeUploader:
    def __init__(self):
        self.calls = []

    def scan(self, kind, note, image, width, height, qr, seq, expires_in=None):
        self.calls.append(dict(kind=kind, note=note, image=image, width=width, height=height, qr=qr, seq=seq,
                               expires_in=expires_in))


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def make(desk=None):
    desk = desk or FakeDesk()
    clock = Clock()
    watcher = Watcher(desk, clock=clock, sleep=lambda s: setattr(clock, "t", clock.t + s))
    return desk, watcher, clock


def show_verify(desk, hwnd=2, box=(0, 0, 1280, 752)):
    desk.login = [Win(hwnd, "WeChatLogin", box)]
    desk.images[hwnd] = verify_window()
    desk.texts[hwnd] = VERIFY_TEXTS


def test_verify_window_is_cropped_uploaded_and_blocks_sending():
    desk, watcher, clock = make()
    show_verify(desk)
    shot = watcher.tick()
    assert shot.kind == "verify" and shot.blocking and shot.expires_in == 295
    # 只传二维码和字那一块（窗口几乎铺满屏幕，大片空白不传）
    w, h = shot.image.size
    assert w < 600 and h < 450
    qx0, qy0, qx1, qy1 = shot.qr
    assert shot.origin[0] + qx0 == pytest.approx(569, abs=12) and shot.origin[1] + qy0 == pytest.approx(312, abs=12)
    up = FakeUploader()
    watcher.publish(up)
    first = up.calls[-1]
    assert first["kind"] == "verify" and first["image"].startswith(b"\x89PNG") and first["expires_in"] == 295
    assert (first["width"], first["height"]) == (w, h) and first["qr"] == shot.qr
    # 画面没变：不重复传；隔 20 秒传一次（工作台重启后能补上），编号不变
    watcher.tick()
    watcher.publish(up)
    assert len(up.calls) == 1
    clock.t += scan.KEEPALIVE_SECONDS
    watcher.tick()
    watcher.publish(up)
    assert len(up.calls) == 2 and up.calls[-1]["seq"] == first["seq"]
    assert watcher.interval == scan.FAST_SECONDS
    # 识字不用每 3 秒一次：二维码还在、窗口没变时隔一会儿才重识
    assert desk.reads <= 3


def test_scanned_and_logged_in_clears_once():
    desk, watcher, _ = make()
    show_verify(desk)
    watcher.tick()
    up = FakeUploader()
    watcher.publish(up)
    desk.login = []  # 扫完了，验证窗口关了
    shot = watcher.tick()
    assert shot.kind == "none" and not shot.active and watcher.interval is None
    watcher.publish(up)
    watcher.publish(up)
    assert [c["kind"] for c in up.calls] == ["verify", "none"]


def test_chat_image_with_qr_is_not_a_verify_popup():
    """登录着时，企业微信弹出的图片查看器里有客户发的二维码：没有「安全验证」这类字，不算。只识一次字。"""
    desk, watcher, _ = make()
    desk.popups = [Win(5, "ImagePreviewWnd", (100, 100, 700, 600))]
    img = Image.new("RGB", (600, 500), "white")
    img.paste(qr_image(200), (200, 150))
    desk.images[5] = img
    desk.texts[5] = [("1/3", (10, 10, 40, 30)), ("扫码进群", (200, 400, 300, 420))]
    assert watcher.tick().kind == "none"
    assert watcher.tick().kind == "none"
    assert desk.reads == 1


def test_verify_popup_while_logged_in():
    desk, watcher, _ = make()
    img = Image.new("RGB", (500, 420), "white")
    img.paste(qr_image(200), (150, 120))
    desk.popups = [Win(6, "SafeVerifyWnd", (300, 200, 800, 620))]
    desk.images[6] = img
    desk.texts[6] = [("请使用手机企业微信扫码验证", (60, 40, 440, 70))]
    shot = watcher.tick()
    assert shot.kind == "verify" and shot.hwnds == (6,) and shot.blocking


def test_popups_without_qr_never_block_sending():
    """消息提醒、单独打开的聊天窗口里客户说「下线」「重新登录」：没有二维码，不识字、不算要扫码（误报会停发、发告警）。"""
    desk, watcher, _ = make()
    desk.popups = [Win(7, "TrayNotifyWnd", (1000, 600, 1360, 760))]
    desk.images[7] = Image.new("RGB", (360, 160), "white")
    desk.texts[7] = [("你的帐号已在其他设备登录，你已被迫下线", (20, 40, 340, 70)), ("重新登录", (130, 110, 230, 140))]
    assert watcher.tick().kind == "none" and desk.reads == 0


def test_covered_popup_is_skipped_not_brought_to_front():
    desk, watcher, _ = make()
    img = Image.new("RGB", (500, 420), "white")
    img.paste(qr_image(200), (150, 120))
    desk.popups = [Win(6, "SafeVerifyWnd", (300, 200, 800, 620))]
    desk.images[6] = img
    desk.texts[6] = [("请使用手机企业微信扫码验证", (60, 40, 440, 70))]
    desk.covered = {6}
    assert watcher.tick().kind == "none"
    desk.covered = set()
    assert watcher.tick().kind == "verify"


def test_verify_timeout_exit_reopens_wecom_and_clicks_enter_once():
    """验证超时企业微信自己退出了登录：自动重新打开；登录窗口上有「进入企业微信」就替人点一下，再弹出带新二维码的验证。"""
    desk, watcher, clock = make()
    show_verify(desk)
    assert watcher.tick().kind == "verify"
    desk.running, desk.login = False, []
    shot = watcher.tick()
    assert shot.kind == "not_running" and desk.launches == 1 and "自动重新打开" in shot.note
    assert not shot.blocking  # 「没运行」按发送程序原来的说法报，不当成要扫码
    # 打开后是「进入企业微信」的登录窗口（没有二维码）
    desk.login = [Win(3, "WeChatLogin", (500, 200, 780, 600))]
    desk.images[3] = Image.new("RGB", (280, 400), "white")
    desk.texts[3] = [("平台-小数", (90, 180, 190, 200)), ("进入企业微信", (80, 300, 200, 330)), ("切换账号", (100, 360, 180, 380))]
    desk.on_click = lambda x, y: show_verify(desk, hwnd=4)
    shot = watcher.tick()
    assert desk.clicks == [(500 + 140, 200 + 315, (3,))]  # 点的是「进入企业微信」，不是「切换账号」
    assert shot.kind == "screen" and "进入企业微信" in shot.note  # 这一轮截的还是点之前那个窗口
    desk.login = [Win(4, "WeChatLogin", (0, 0, 1280, 752))]
    assert watcher.tick().kind == "verify"
    # 同一次打开只替人点一次
    desk.login = [Win(3, "WeChatLogin", (500, 200, 780, 600))]
    clock.t += 60
    watcher.tick()
    assert len(desk.clicks) == 1


def test_auto_reopen_stops_after_three_tries_until_logged_in():
    desk, watcher, clock = make()
    for i in range(4):
        show_verify(desk)
        watcher.tick()
        desk.running, desk.login = False, []
        watcher.tick()
        clock.t += 400
    assert desk.launches == scan.AUTO_LAUNCH_MAX
    # 登录上一次以后又可以自动打开
    desk.running, desk.login, desk.logged_in = True, [], True
    watcher.tick()
    desk.running = False
    watcher.tick()
    assert desk.launches == scan.AUTO_LAUNCH_MAX + 1


def test_never_started_while_logged_in_is_not_reopened():
    desk, watcher, _ = make()
    desk.running = False
    assert watcher.tick().kind == "not_running" and desk.launches == 0


def test_expired_login_qr_clicks_refresh():
    desk, watcher, _ = make()
    desk.logged_in = False
    desk.login = [Win(3, "WeChatLogin", (500, 200, 780, 600))]
    desk.images[3] = Image.new("RGB", (280, 400), "white")
    desk.texts[3] = [("二维码已失效", (80, 150, 200, 170)), ("点击刷新", (100, 180, 180, 200)), ("退出登录", (100, 360, 180, 380))]

    def refreshed(x, y):
        img = Image.new("RGB", (280, 400), "white")
        img.paste(qr_image(180), (50, 60))
        desk.images[3] = img
        desk.texts[3] = [("请使用企业微信扫码登录", (40, 20, 240, 40))]

    desk.on_click = refreshed
    shot = watcher.tick()
    assert desk.clicks == [(500 + 140, 200 + 190, (3,))]
    assert shot.kind == "login" and shot.qr is not None and "刷新" in shot.note


def test_admin_commands(monkeypatch):
    desk, watcher, _ = make()
    show_verify(desk)
    watcher.tick()
    up = FakeUploader()
    watcher.publish(up)
    seq = up.calls[-1]["seq"]
    ox, oy = watcher.shot.origin
    watcher.handle([{"type": "click", "seq": seq - 1, "x": 10, "y": 10, "by": "李四"}])  # 旧画面：不点
    assert desk.clicks == []
    watcher.handle([{"type": "click", "seq": seq, "x": 30, "y": 40, "by": "李四"}])
    assert desk.clicks == [(ox + 30, oy + 40, (2,))]
    watcher.handle([{"type": "click", "seq": seq, "x": 99999, "y": 40}])  # 画面外：不点
    assert len(desk.clicks) == 1
    # 操作完马上重新截一张传上去
    watcher.publish(up)
    assert len(up.calls) == 2 and up.calls[-1]["seq"] > seq
    # 「刷新二维码」：企业微信没开就打开
    desk.running, desk.login = False, []
    watcher.handle([{"type": "refresh", "by": "李四"}])
    assert desk.launches == 1
    # 「打开企业微信」：已经开着就不再开
    watcher.handle([{"type": "open"}, {"type": "unknown"}])
    assert desk.launches == 1


def test_big_screens_are_halved_and_clicks_scaled_back():
    desk, watcher, _ = make()
    desk.logged_in = False
    desk.login = [Win(3, "WeChatLogin", (40, 40, 2760, 900))]
    desk.images[3] = Image.new("RGB", (2720, 860), "white")  # 没认出二维码、没认出字：整个窗口传
    up = FakeUploader()
    watcher.tick()
    watcher.publish(up)
    assert (up.calls[-1]["width"], up.calls[-1]["height"]) == (1360, 430)
    watcher.handle([{"type": "click", "seq": up.calls[-1]["seq"], "x": 100, "y": 50}])
    assert desk.clicks == [(40 + 200, 40 + 100, (3,))]


def test_locked_screen_changes_nothing():
    desk, watcher, _ = make()
    desk.locked_now = True
    assert watcher.tick() is None


class FakeServer:
    def __init__(self, commands=None):
        self.heartbeats = []
        self.commands = commands or []
        self.uploads = []

    def heartbeat(self, ready, detail):
        self.heartbeats.append((ready, detail))
        out, self.commands = self.commands, []
        return out

    def scan(self, *args, **kw):
        self.uploads.append(args[0])


class ReadyDriver:
    def status(self):
        return True, "企业微信已就绪"


def test_runner_heartbeat_reports_scan_and_runs_commands():
    desk, watcher, _ = make()
    show_verify(desk)
    server = FakeServer([{"type": "refresh", "by": "李四"}])
    runner = Runner(server, ReadyDriver(), AgentConfig(), watcher=watcher)
    wait = runner.heartbeat_once()
    ready, detail = server.heartbeats[-1]
    assert not ready and "扫码" in detail and "团队设置 · 发送号" in detail
    assert wait == scan.FAST_SECONDS
    assert server.uploads == ["verify", "verify"]  # 照做「刷新二维码」后马上又传了一张
    desk.login = []
    assert runner.heartbeat_once() == AgentConfig().heartbeat_seconds
    assert server.heartbeats[-1] == (True, "企业微信已就绪") and server.uploads[-1] == "none"


def test_runner_without_watcher_and_old_server():
    class OldServer(FakeServer):
        def heartbeat(self, ready, detail):
            self.heartbeats.append((ready, detail))  # 旧版工作台：不回 commands

    server = OldServer()
    runner = Runner(server, ReadyDriver(), AgentConfig())
    assert runner.heartbeat_once() == AgentConfig().heartbeat_seconds
    assert server.heartbeats == [(True, "企业微信已就绪")]


def test_hidden_login_window_is_called_out_at_most_every_two_minutes():
    """企业微信开着、没登录、一个窗口都看不见：隔一阵叫一次窗口（叫一次就是再打开一次企业微信），不每次心跳都叫。"""
    desk, watcher, clock = make()
    desk.logged_in = False
    assert watcher.tick().kind == "screen" and desk.shows == 1
    clock.t += 3
    assert watcher.tick().kind == "screen" and desk.shows == 1
    clock.t += 120
    watcher.tick()
    assert desk.shows == 2
