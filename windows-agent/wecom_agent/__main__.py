"""命令行入口：

    python -m wecom_agent setup       填写工作台地址和口令
    python -m wecom_agent calibrate   校准企业微信窗口里各位置
    python -m wecom_agent test        试着打开一个群（可选发测试消息、图片和文件）
    python -m wecom_agent run         开始工作：自动发送工作台确认过的回复
"""

import logging
import logging.handlers
import sys
import tempfile
import time
from pathlib import Path

from wecom_agent import VERSION
from wecom_agent import config as config_mod
from wecom_agent.config import LOG_DIR
from wecom_agent.server import Server, ServerError, ServerRejected


def _setup_logging() -> None:
    LOG_DIR.mkdir(exist_ok=True)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s")
    file_handler = logging.handlers.RotatingFileHandler(LOG_DIR / "agent.log", maxBytes=2_000_000, backupCount=5,
                                                        encoding="utf-8")
    file_handler.setFormatter(fmt)
    console = logging.StreamHandler(sys.stdout)
    console.setFormatter(fmt)
    logger = logging.getLogger("wecom_agent")
    logger.setLevel(logging.INFO)
    logger.addHandler(file_handler)
    logger.addHandler(console)


def _ask(prompt: str, default: str) -> str:
    value = input(f"{prompt}" + (f"（直接回车用：{default}）" if default else "") + "：").strip()
    return value or default


def cmd_setup() -> int:
    cfg = config_mod.load()
    print("请按提示填写，填错了可以重新运行 1-install.bat 或直接编辑 config.ini。\n")
    cfg.server.url = _ask("工作台后端地址，例如 http://192.168.1.20:8000", cfg.server.url).rstrip("/")
    cfg.server.token = _ask("发送程序口令（和工作台服务器上 SEND_AGENT_TOKEN 的值一样）", cfg.server.token)
    cfg.server.agent_id = _ask("给这台电脑起个名字，会显示在工作台上", cfg.server.agent_id)
    config_mod.save(cfg)
    print(f"\n已保存到 {config_mod.CONFIG_FILE}。正在测试能否连上工作台…")
    try:
        Server(cfg.server).heartbeat(False, "发送程序已安装，等待校准")
        print("连接成功。")
        return 0
    except ServerRejected as exc:
        print(f"工作台拒绝了连接：{exc}\n请检查口令是否和服务器上的 SEND_AGENT_TOKEN 一致。")
    except ServerError as exc:
        print(f"连不上工作台：{exc}\n请检查地址是否正确、这台电脑能否访问工作台。")
    return 1


def cmd_calibrate() -> int:
    from wecom_agent import calibrate

    return 0 if calibrate.run(config_mod.load()) else 1


TEST_TITLE = "企业微信发送程序 · 测试"


def _ask(prompt: str) -> str:
    """要人输入之前先把这个黑色窗口切回最前面：打开群、发消息时企业微信会切到前面把它盖住。"""
    from wecom_agent.ui import console_front

    console_front(TEST_TITLE)
    return input(prompt)


def cmd_test() -> int:
    from wecom_agent.ui import console_front, set_console_title

    log = logging.getLogger("wecom_agent")
    set_console_title(TEST_TITLE)
    try:
        return _test(log)
    finally:
        console_front(TEST_TITLE)  # 最后的结果要让人看得到


def _test(log: logging.Logger) -> int:
    from wecom_agent.ui import UIError, WeComDriver

    cfg = config_mod.load()
    if not cfg.ui.calibrated:
        print("还没有校准，请先运行 2-calibrate.bat")
        return 1
    driver = WeComDriver(cfg.ui)
    ready, detail = driver.status()
    print(f"企业微信状态：{detail}")
    if not ready:
        return 1
    single = _ask("测群聊还是单聊（直接回车=群聊，输入 2=单聊）：").strip() == "2"
    name = _ask("请输入联系人在企业微信里显示的名字：" if single else "请输入要测试的群名（建议用测试群）：").strip()
    try:
        driver.open_group(name, single=single)
    except UIError as exc:
        log.error("打开群失败：%s", exc)
        return 1
    log.info("已打开并核对%s「%s」，这一步没有发送任何消息。", "联系人" if single else "群", name)
    if _ask(f"要真的发一条测试消息到{'这个联系人' if single else '这个群'}吗？输入 y 并回车确认，直接回车跳过：").strip().lower() != "y":
        return 0
    result = driver.send(name, "【测试】这是售后工作台自动发送的测试消息，请忽略。", single=single)
    if not result.ok:
        log.error("测试文字发送失败：%s", result.error)
        return 1
    log.info("测试文字发送检查通过，请到企业微信对应聊天里看一下。")

    with tempfile.TemporaryDirectory(prefix="wecom-agent-test-") as tmp:
        image, document = _test_files(Path(tmp))
        remaining = [
            ("测试图片", "", [image]),
            ("测试文件", "", [document]),
            ("说明文字", "【测试】上面是一张测试图片和一个测试文件，请忽略。", []),
        ]
        for label, content, files in remaining:
            prompt = f"要发{label}到「{name}」吗？输入 y 并回车确认，直接回车结束测试："
            if _ask(prompt).strip().lower() != "y":
                return 0
            result = driver.send(name, content, files, single=single)
            if not result.ok:
                log.error("%s发送失败：%s", label, result.error)
                return 1
            log.info("%s发送检查通过，请到企业微信对应聊天里看一下。", label)
    return 0


def _test_files(folder: Path) -> list[Path]:
    from PIL import Image, ImageDraw

    img = folder / "测试图片.png"
    im = Image.new("RGB", (360, 200), "#eef3ff")
    ImageDraw.Draw(im).rectangle([12, 12, 348, 188], outline="#3370ff", width=6)
    im.save(img)
    doc = folder / "测试文件.txt"
    doc.write_text("这是售后工作台自动发送的测试文件，请忽略。\n", encoding="utf-8")
    return [img, doc]


def cmd_run() -> int:
    from wecom_agent.runner import Runner
    from wecom_agent.ui import WeComDriver, keep_awake
    from wecom_agent.ep import start as start_ep

    cfg = config_mod.load()
    if not cfg.server.token:
        print("还没有填写工作台地址和口令，请先运行 1-install.bat")
        return 1
    log = logging.getLogger("wecom_agent")
    log.info("发送程序 %s 已启动（%s → %s）", VERSION, cfg.server.agent_id, cfg.server.url)
    print("关闭这个窗口即停止发送。紧急停止：把鼠标快速甩到屏幕任意一个角落。")
    print("运行期间请不要使用这台电脑的鼠标键盘，也不要锁屏。\n")
    server = Server(cfg.server, ep_enabled=bool(cfg.ep.enabled and cfg.ep.app_key))
    relay = start_ep(server, cfg.ep)
    driver = WeComDriver(cfg.ui)
    ready, detail = driver.status()
    log.info("企业微信状态：%s", detail)
    log.info("已让系统不给本程序限速" if driver.full_speed else "没能关闭系统对后台程序的限速，识字可能偏慢")
    # 在主线程里调（下面 Runner.run 一直在主线程跑），程序运行期间一直有效
    log.info("运行期间电脑不会因为没人碰而关屏、睡眠" if keep_awake() else "没能阻止电脑没人碰时关屏、睡眠，请把电源设置里的关屏、睡眠改成「从不」")
    try:
        started = time.monotonic()
        driver.ocr.warm()  # 提前加载识字模型，第一条消息就不用等
        log.info("识字组件已就绪（加载用了 %.1f 秒）", time.monotonic() - started)
    except Exception:  # noqa: BLE001  加载失败不退出：发送时会再试，失败原因会报给工作台
        log.exception("提前加载识字组件失败")
    watcher = None
    if cfg.agent.scan:
        from wecom_agent.desk import WinDesk
        from wecom_agent.scan import Watcher

        watcher = Watcher(WinDesk(cfg.ui, driver.ocr), auto_open=cfg.agent.auto_open_wecom)
        log.info("企业微信要扫码（登录、安全验证）时会把画面传给工作台，管理员在工作台「团队设置 · 发送号」里扫")
    try:
        Runner(server, driver, cfg.agent, watcher=watcher).run()
    except KeyboardInterrupt:
        log.info("已停止")
    finally:
        if relay:
            relay.stop.set()
    return 0


def main() -> int:
    from wecom_agent.ui import disable_quick_edit

    _setup_logging()
    disable_quick_edit()
    command = sys.argv[1] if len(sys.argv) > 1 else "run"
    commands = {"setup": cmd_setup, "calibrate": cmd_calibrate, "test": cmd_test, "run": cmd_run}
    if command not in commands:
        print(__doc__)
        return 2
    try:
        return commands[command]()
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
