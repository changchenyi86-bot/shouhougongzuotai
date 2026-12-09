"""聊天区右边的群成员栏：认出分界线，找消息时只认线左边（真机 12-09 两台、9 个群量出来的样子画假截图）。"""

import types

import numpy as np
from PIL import Image
from wecom_agent import ui
from wecom_agent.ui import OcrLine, panel_left

BG = (245, 247, 250)
LINE = (229, 232, 234)


def chat_area(width, height, line=None, line_width=2, gap=22, bubble_right=None, scroll=None, subtitle=0,
              thumb=None):
    """识字范围的截图。line：成员栏分界线在第几列（None 没有成员栏）；scroll：滚动条 (左, 右, 上, 下)；
    thumb：滑块颜色（None 用纯灰，给一对数是上下渐变）。"""
    a = np.full((height, width, 3), BG, np.uint8)
    if subtitle:
        a[:subtitle, 20:width - 40] = 90  # 群名下面那行副标题，横跨整宽
    if line is not None:
        a[subtitle:, line:line + line_width] = LINE
        x = line + line_width + gap
        for y in range(subtitle + 20, height - 40, 70):  # 成员头像和名字
            a[y:y + 40, x:x + 40] = (120, 160, 200)
            a[y + 10:y + 26, x + 50:width - 20] = 60
    if bubble_right is not None:  # 自己发的消息气泡
        for y in range(subtitle + 40, height - 60, 140):
            a[y:y + 60, bubble_right - 500:bubble_right] = (200, 230, 255)
            a[y + 20:y + 40, bubble_right - 480:bubble_right - 30] = 30
    if scroll:
        left, right, top, bottom = scroll
        if thumb:
            shade = np.linspace(thumb[0], thumb[1], bottom - top).astype(np.uint8)[:, None, None]
            a[top:bottom, left:right] = shade
        else:
            a[top:bottom, left:right] = 200
    return Image.fromarray(a)


def test_finds_panel_line_on_both_computers():
    # 客服电脑1：识字范围 (873,145)-(2760,1121)，线在 2378~2379（2 像素），线右 22 列底色，滚动条 2354~2365，气泡右边 2345
    one = chat_area(1887, 976, line=2378 - 873, line_width=2, gap=22, bubble_right=2345 - 873,
                    scroll=(2354 - 873, 2366 - 873, 300, 800), subtitle=52)
    assert panel_left(one) == 2378 - 873
    # 客服电脑2：识字范围 (370,61)-(1280,602)，线在 1089（1 像素），线右 11 列底色，滚动条 1077~1082 是渐变色
    two = chat_area(910, 541, line=1089 - 370, line_width=1, gap=11, bubble_right=1072 - 370,
                    scroll=(1077 - 370, 1083 - 370, 100, 400), subtitle=18, thumb=(225, 244))
    assert panel_left(two) == 1089 - 370


def test_no_panel_found_when_there_is_none():
    assert panel_left(chat_area(1887, 976, bubble_right=1800, subtitle=52)) is None
    assert panel_left(chat_area(1887, 976, bubble_right=1800, scroll=(1820, 1832, 0, 976))) is None
    assert panel_left((1, 2, 3)) is None  # 不是截图（测试里的假画面）：当没有


def test_own_message_next_to_panel_title_found_without_it():
    # 真机 12-09 测试1群：自己发的消息靠右，和成员栏标题「网易数帆 >」一样高，原来拼成一行、右端到了 2512，右键落在空白处
    box = (873, 145, 2760, 1121)
    frame = chat_area(1887, 976, line=2378 - 873, bubble_right=2345 - 873, subtitle=52)
    said = "你先试试导入一个抽取的模型看看会不会报错"
    everything = [OcrLine(said, 1807, 777, 2300, 819), OcrLine("网易数帆 >", 2402, 780, 2512, 815),
                  OcrLine("三花-李江蔚", 2450, 850, 2600, 880)]
    read = []

    def ocr_read(area, image=None, like=None):
        read.append((area, image.size))
        return [ln for ln in everything if ln.x1 <= area[2]]

    d = ui.WeComDriver.__new__(ui.WeComDriver)
    d.ocr = types.SimpleNamespace(read=ocr_read)
    quote = types.SimpleNamespace(from_self=True, msg_type="text")
    assert d._locate_quote(box, frame, quote, said) == (1807, 777, 2300, 819)
    assert read == [((873, 145, 2378, 1121), (2378 - 873, 976))]  # 只认线左边那块
    assert all(ln.x1 <= 2378 for ln in d._recall_seen)
    x, _ = ui.click_spot(d._recall_seen, (1807, 777, 2300, 819))
    assert 1807 < x < 2300  # 右键点在消息上，不在两者中间的空白处
