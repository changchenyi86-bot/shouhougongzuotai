"""读写 config.ini。位置、口令等都在这里，不写进代码。"""

import configparser
from dataclasses import dataclass, field, fields
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_FILE = ROOT / "config.ini"
LOG_DIR = ROOT / "logs"
DIAG_DIR = ROOT / "diagnostics"


@dataclass
class ServerConfig:
    url: str = "http://localhost:8000"
    token: str = ""
    agent_id: str = "客服电脑1"


@dataclass
class AgentConfig:
    poll_seconds: float = 3  # 没有任务时多久问一次（工作台不支持“有任务立刻通知”时才用得上）
    long_poll_seconds: float = 20  # 领任务时让工作台最多留着这次请求多久：一有任务马上返回，不用等下一次询问
    heartbeat_seconds: float = 15
    min_interval_seconds: float = 5  # 本机两次发送至少间隔（服务端也有限制）
    scan: bool = True  # 企业微信要扫码（登录、安全验证）时把画面传给工作台，管理员在工作台扫
    auto_open_wecom: bool = True  # 企业微信登录过（或弹过验证）后退出了，自动重新打开一次，好出新的二维码


@dataclass
class EpConfig:
    enabled: bool = False
    app_key: str = ""
    base_url: str = "https://overmind-project.netease.com"
    path_prefixes: str = "/api/"
    timeout_seconds: float = 30


@dataclass
class UIConfig:
    """企业微信窗口里各位置，用窗口宽高的比例表示（0~1），由校准程序写入。"""

    process_name: str = "WXWork.exe"
    # 每次发送前把企业微信窗口摆到固定位置和大小，保证校准的位置不变
    window_x: int = 40
    window_y: int = 40
    window_width: int = 1280
    window_height: int = 860
    min_main_width: int = 700  # 比这小的窗口视为登录窗口
    min_main_height: int = 450
    search_x: float = 0
    search_y: float = 0
    input_x: float = 0
    input_y: float = 0
    # 聊天标题区域
    header_left: float = 0
    header_top: float = 0
    header_right: float = 0
    header_bottom: float = 0
    # 搜索结果出现的区域
    results_left: float = 0
    results_top: float = 0
    results_right: float = 0
    results_bottom: float = 1
    require_member_count: bool = False
    send_key: str = "enter"  # 企业微信设置里如果改成了 Ctrl+Enter 发送，这里填 ctrl+enter
    search_wait: float = 1.5  # 输入群名后最多等搜索结果多少秒（结果出来并稳定后就继续，不用等满）
    open_wait: float = 1.2  # 点开群后最多等聊天窗口切换多少秒（标题换过来就继续，不用等满）
    ocr_threads: int = 4  # 识字用几个线程。大小核的 CPU 上填大核的个数最快；0 = 每个核心一个（通常更慢）
    mention_debug: bool = False  # true：@ 群成员时每一步都截图存到 logs/screens（排查用，会慢一些）
    recall_debug: bool = False  # true：撤回关键步骤截图，供真机排查
    quote_debug: bool = False  # true：引用回复的关键步骤截图（右键菜单、引用条、发出后），供真机排查
    # 往上翻找消息（撤回、引用）时每次滚几格。要比聊天区矮、相邻两屏有重叠：真机 12-03 一格约 200 像素，
    # 聊天区 832 像素，翻 5 格就比一屏还高，夹在中间的消息会漏掉
    page_notches: int = 3
    # 往上翻找消息最多看几屏（最新一屏算第 1 屏）。12-07 从 6 改成 20，能找到上一个工作日的消息；
    # 每多一屏约慢 1 秒（只有要找的消息在很上面、或找不到时才会翻这么多），翻到最早的消息会提前停
    find_pages: int = 20
    calibrated: bool = False


@dataclass
class Config:
    server: ServerConfig = field(default_factory=ServerConfig)
    agent: AgentConfig = field(default_factory=AgentConfig)
    ui: UIConfig = field(default_factory=UIConfig)
    ep: EpConfig = field(default_factory=EpConfig)


def _load_section(parser: configparser.ConfigParser, name: str, obj) -> None:
    if not parser.has_section(name):
        return
    for f in fields(obj):
        if not parser.has_option(name, f.name):
            continue
        raw = parser.get(name, f.name)
        if f.type in (bool, "bool"):
            value = raw.strip().lower() in ("1", "true", "yes", "on")
        elif f.type in (int, "int"):
            value = int(float(raw))
        elif f.type in (float, "float"):
            value = float(raw)
        else:
            value = raw.strip()
        setattr(obj, f.name, value)


def load(path: Path = CONFIG_FILE) -> Config:
    cfg = Config()
    parser = configparser.ConfigParser(interpolation=None)
    if path.exists():
        parser.read(path, encoding="utf-8-sig")  # 记事本保存的 UTF-8 可能带 BOM
    for name in ("server", "agent", "ui", "ep"):
        _load_section(parser, name, getattr(cfg, name))
    cfg.server.url = cfg.server.url.rstrip("/")
    return cfg


def save(cfg: Config, path: Path = CONFIG_FILE) -> None:
    parser = configparser.ConfigParser(interpolation=None)
    for name in ("server", "agent", "ui", "ep"):
        obj = getattr(cfg, name)
        parser[name] = {f.name: _fmt(getattr(obj, f.name)) for f in fields(obj)}
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("# 电脑端发送程序配置。[ui] 部分由 2-calibrate.bat 自动填写，一般不用手动改。\n")
        parser.write(fh)


def _fmt(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        return f"{value:.4f}".rstrip("0").rstrip(".") or "0"
    return str(value)
