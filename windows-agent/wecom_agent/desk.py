"""scan.Watcher 用的 Windows 那一半：找企业微信的登录 / 验证窗口、截图、识字、点按钮、打开企业微信。

只做一个人坐在电脑前会做的事：看屏幕、点企业微信自己窗口上的按钮、双击图标打开企业微信。
"""

import ctypes
import logging
import subprocess
import time

from wecom_agent import ui
from wecom_agent.config import ROOT, UIConfig
from wecom_agent.scan import Look, Text, Win

log = logging.getLogger("wecom_agent")

EXE_FILE = ROOT / "wecom-exe.txt"  # 记下企业微信装在哪：它退出了也能把它打开
COMMON_EXE = (r"C:\Program Files (x86)\WXWork\WXWork.exe", r"C:\Program Files\WXWork\WXWork.exe", r"D:\WXWork\WXWork.exe")
SKIP_CLASSES = {"PerryShadowWnd", "SearchResultWindow2", "DuiMenuWnd"}  # 阴影、搜索下拉、菜单
MIN_POPUP = (120, 80)
FRONT_GAP_SECONDS = 60  # 窗口被别的程序挡住、又直接截不到时，至少隔这么久才把它切到前面一次（客服电脑1 有人在用）
SW_SHOWNOACTIVATE = 4
CREATE_NO_WINDOW = 0x08000000


class WinDesk:
    def __init__(self, cfg: UIConfig, ocr: "ui.Ocr"):
        self.cfg, self.ocr = cfg, ocr
        self._exe: str | None = None
        self._front_at: float | None = None

    def locked(self) -> bool:
        return ui.desktop_locked()

    # ---------- 看 ----------

    def look(self) -> Look:
        running, windows = ui.list_windows(self.cfg.process_name)
        if not running:
            return Look(False)
        self._remember_exe(windows)
        user32 = ui.user32
        login, popups, logged_in = [], [], False
        for w in windows:  # EnumWindows 的顺序：最上面的在前
            if w.class_name in ui.LOGIN_CLASSES:
                if not w.visible:
                    continue
                if user32.IsIconic(w.hwnd):
                    user32.ShowWindow(w.hwnd, SW_SHOWNOACTIVATE)  # 验证窗口被最小化了：还原（不抢键盘），才截得到
                    time.sleep(0.3)
                login.append(Win(w.hwnd, w.class_name, self._box(w.hwnd)))
                continue
            if w.width >= self.cfg.min_main_width and w.height >= self.cfg.min_main_height:
                if w.visible or w.title == ui.MAIN_TITLE:
                    logged_in = True  # 主窗口（在托盘里也算）、单独弹出的聊天窗口
                continue
            if not w.visible or user32.IsIconic(w.hwnd) or w.class_name in SKIP_CLASSES or "shadow" in w.class_name.lower():
                continue
            box = self._box(w.hwnd)
            if box[2] - box[0] < MIN_POPUP[0] or box[3] - box[1] < MIN_POPUP[1] or box[0] <= -10000:
                continue
            popups.append(Win(w.hwnd, w.class_name, box))
        return Look(True, logged_in and not login, login, popups)

    @staticmethod
    def _box(hwnd: int) -> tuple[int, int, int, int]:
        x, y, w, h = ui._window_rect(hwnd)
        return x, y, x + w, y + h

    def _screen(self) -> tuple[int, int, int, int]:
        m = ui.user32.GetSystemMetrics
        left, top = m(76), m(77)  # SM_XVIRTUALSCREEN、SM_YVIRTUALSCREEN
        return left, top, left + m(78), top + m(79)

    def capture(self, wins: list[Win], front: bool = True) -> tuple[object | None, tuple[int, int]]:
        """截这几个窗口。露在最上面就直接截屏；被别的程序挡住就让窗口自己画一张（不抢前台），
        还不行才把它切到前面再截（客服电脑1 有人在用，一分钟最多一次）。

        front=False（企业微信登录着、看它弹出的小窗口时）：只截屏幕上露出来的，被挡住就返回 None，
        不让企业微信窗口自己画（PrintWindow 要发消息给企业微信），也不切前台。登录着时尽量不碰企业微信。"""
        sl, st, sr, sb = self._screen()
        l, t, r, b = (min(w.box[0] for w in wins), min(w.box[1] for w in wins),
                      max(w.box[2] for w in wins), max(w.box[3] for w in wins))
        box = (max(l, sl), max(t, st), min(r, sr), min(b, sb))
        if box[2] <= box[0] or box[3] <= box[1]:
            box = (sl, st, sr, sb)
        if not self._covered(wins):
            return ui.screenshot(box), (box[0], box[1])
        if not front:
            return None, (box[0], box[1])
        drawn = self._print(wins, box)
        if drawn is not None:
            return drawn, (box[0], box[1])
        now = time.monotonic()
        if self._front_at is None or now - self._front_at >= FRONT_GAP_SECONDS:
            self._front_at = now
            log.info("企业微信的登录 / 验证窗口被别的窗口挡住了，切到前面再截")
            ui._foreground(wins[0].hwnd)
        return ui.screenshot(box), (box[0], box[1])

    def _owner_at(self, x: int, y: int) -> tuple[int, str]:
        user32 = ui.user32
        user32.WindowFromPoint.argtypes = [ui.wintypes.POINT]
        user32.WindowFromPoint.restype = ui.wintypes.HWND
        hwnd = user32.WindowFromPoint(ui.wintypes.POINT(x, y))
        if not hwnd:
            return 0, ""
        root = user32.GetAncestor(hwnd, ui.GA_ROOT) or hwnd
        pid = ui.wintypes.DWORD()
        user32.GetWindowThreadProcessId(root, ctypes.byref(pid))
        return root, ui._process_name(pid.value)

    def _own_name(self) -> str:
        name = self.cfg.process_name
        return (name[:-4] if name.lower().endswith(".exe") else name).lower()

    def _covered(self, wins: list[Win]) -> bool:
        own = self._own_name()
        for w in wins:
            l, t, r, b = w.box
            for fx in (0.2, 0.5, 0.8):
                for fy in (0.2, 0.5, 0.8):
                    _, name = self._owner_at(int(l + (r - l) * fx), int(t + (b - t) * fy))
                    if name and name.lower() != own:
                        return True
        return False

    def _print(self, wins: list[Win], box: tuple[int, int, int, int]):
        """让窗口自己把画面画到图里（PrintWindow），被别的窗口挡着也截得到、也截不到别的程序。画不出来返回 None。"""
        try:
            from PIL import Image, ImageStat

            canvas = Image.new("RGB", (box[2] - box[0], box[3] - box[1]), "white")
            for w in reversed(wins):  # 先画下面的
                part = _print_window(w.hwnd)
                if part is None:
                    return None
                canvas.paste(part, (w.box[0] - box[0], w.box[1] - box[1]))
            if max(ImageStat.Stat(canvas.convert("L")).stddev) < 2:
                return None  # 一片空白或全黑：没画出来
            return canvas
        except Exception:  # noqa: BLE001
            log.exception("让企业微信窗口自己画画面失败")
            return None

    def read(self, image) -> list[Text]:
        return [Text(ln.text, (ln.x0, ln.y0, ln.x1, ln.y1)) for ln in self.ocr.read((0, 0, *image.size), image=image)]

    # ---------- 点 ----------

    def click_own(self, x: int, y: int, hwnds: tuple[int, ...]) -> str | None:
        root, name = self._owner_at(x, y)
        if root not in hwnds and hwnds:
            ui._foreground(hwnds[0])  # 被别的窗口挡住了：切到前面再看一次
            time.sleep(0.2)
            root, name = self._owner_at(x, y)
        if root not in hwnds:
            return f"那个位置上露出来的不是企业微信的登录窗口、弹窗（是「{name or '别的'}」），没点"
        ui._foreground(root)
        import pyautogui

        pyautogui.click(x, y)
        return None

    # ---------- 打开企业微信 ----------

    def _remember_exe(self, windows) -> None:
        if self._exe:
            return
        try:
            import psutil

            pid = next((w.pid for w in windows if w.pid), 0)
            exe = psutil.Process(pid).exe() if pid else ""
        except Exception:  # noqa: BLE001
            return
        if exe:
            self._exe = exe
            try:
                if not EXE_FILE.exists() or EXE_FILE.read_text(encoding="utf-8").strip() != exe:
                    EXE_FILE.write_text(exe, encoding="utf-8")
            except OSError:
                pass

    def _find_exe(self) -> str | None:
        from pathlib import Path

        found = [self._exe]
        try:
            found.append(EXE_FILE.read_text(encoding="utf-8").strip())
        except OSError:
            pass
        try:
            import winreg

            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Tencent\WXWork") as key:
                found.append(str(winreg.QueryValueEx(key, "Executable")[0]))
        except OSError:
            pass
        found += list(COMMON_EXE)
        return next((p for p in found if p and Path(p).is_file()), None)

    def launch(self) -> str:
        exe = self._find_exe()
        if not exe:
            return "没找到企业微信装在哪，请在发送电脑上手动打开一次"
        # 经 cmd 的 start 打开：企业微信不挂在发送程序下面，发送程序重启（结束进程树）时不会把它一起关掉
        subprocess.Popen(["cmd", "/c", "start", "", exe], creationflags=CREATE_NO_WINDOW, close_fds=True)
        return "和双击桌面图标一样打开了企业微信"

    def show_login(self) -> bool:
        """企业微信开着、窗口都缩到了托盘：再打开一次企业微信，它会把自己的窗口叫出来（和双击图标一样）。"""
        return self._find_exe() is not None and not self.launch().startswith("没找到")


def _print_window(hwnd: int):
    import win32gui
    import win32ui
    from PIL import Image

    l, t, r, b = win32gui.GetWindowRect(hwnd)
    width, height = r - l, b - t
    if width <= 0 or height <= 0:
        return None
    window_dc = win32gui.GetWindowDC(hwnd)
    mfc_dc = win32ui.CreateDCFromHandle(window_dc)
    save_dc = mfc_dc.CreateCompatibleDC()
    bitmap = win32ui.CreateBitmap()
    try:
        bitmap.CreateCompatibleBitmap(mfc_dc, width, height)
        save_dc.SelectObject(bitmap)
        if not ctypes.windll.user32.PrintWindow(hwnd, save_dc.GetSafeHdc(), 2):  # PW_RENDERFULLCONTENT
            return None
        info = bitmap.GetInfo()
        return Image.frombuffer("RGB", (info["bmWidth"], info["bmHeight"]), bitmap.GetBitmapBits(True), "raw", "BGRX", 0, 1)
    finally:
        win32gui.DeleteObject(bitmap.GetHandle())
        save_dc.DeleteDC()
        mfc_dc.DeleteDC()
        win32gui.ReleaseDC(hwnd, window_dc)
