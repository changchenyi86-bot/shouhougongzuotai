"""以图找图（引用、撤回图片时在聊天里找缩略图，引用后在输入框里核对缩略图）：用画出来的假截图跑真的 opencv 比对。"""

import random

import pytest

pytest.importorskip("cv2")

from PIL import Image, ImageDraw

from wecom_agent import ui


def document(seed: int, width: int, height: int) -> Image.Image:
    """白底、一行行细字的截图（像报表、错误提示那种，最难对：缩放差几个像素分数就掉下去）。"""
    rng = random.Random(seed)
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    for top in range(10, height - 16, 21):
        x = 16
        while x < width - 120:
            n = rng.randint(30, 150)
            draw.rectangle((x, top, x + n, top + 8), fill=(rng.randint(40, 120),) * 3)
            x += n + rng.randint(8, 30)
    draw.rectangle((6, 3, width - 7, height - 5), outline=(200, 200, 200))
    return image


def driver() -> ui.WeComDriver:
    d = ui.WeComDriver.__new__(ui.WeComDriver)
    d._image_best = None
    return d


def test_finds_wide_screenshot_between_coarse_steps(tmp_path):
    # 真机 12-07 东北证券：624×114 的截图在聊天里显示成 482 宽，粗找挨着的两步 467、504 都对不上，白翻 20 屏
    path = tmp_path / "图片.png"
    document(1, 624, 114).save(path)
    chat = Image.new("RGB", (1508, 832), (245, 245, 245))
    chat.paste(Image.open(path).resize((482, 88), Image.LANCZOS), (32, 690))
    box = (870, 200, 2378, 1032)
    d = driver()
    assert d._locate_image(box, chat, path, own=False) == (902, 890, 1384, 978)
    assert d._image_best >= 0.95
    assert d._locate_image(box, chat, path, own=True) is None  # 别人发的图不会当成自己发的


def compose(picture: Image.Image, width: int, visible: int = 44) -> Image.Image:
    """引用图片后的输入框：卡片是整张缩小，但上面一大截被工具栏挡住，只露出最下面 visible 像素。"""
    height = round(width * picture.size[1] / picture.size[0])
    canvas = Image.new("RGB", (1508, 767), (250, 250, 250))
    canvas.paste(picture.resize((width, height), Image.LANCZOS), (80, 75 + visible - height))
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((0, 0, 1508, 74), fill=(245, 245, 245))
    for i in range(8):
        draw.ellipse((20 + i * 60, 25, 50 + i * 60, 55), outline=(90, 90, 90), width=3)
    return canvas


@pytest.mark.parametrize("width", [503, 696])
def test_quote_bar_thumbnail_only_bottom_visible(tmp_path, width):
    # 真机 12-08 中意人寿-数仓AI：1585×274 的截图在输入框里缩成宽 696，只露出最下面约 44 像素；
    # 整张去比最高 0.49，只拿最下面一段比 0.98~0.99
    path = tmp_path / "图片_55117239.png"
    document(2, 1585, 274).save(path)
    box = (870, 1033, 2378, 1800)
    d = driver()
    found = d._locate_image(box, compose(Image.open(path), width), path, own=None, tail=ui.BAR_TAIL,
                            step=ui.BAR_STEP, peaks=ui.BAR_PEAKS)
    assert found is not None and abs(found[0] - (870 + 80)) <= 8, (found, d._image_best)
    # 整张去比对不上（上面被挡住了）
    assert d._locate_image(box, compose(Image.open(path), width), path, own=None) is None
    # 输入框里是别的图（右键点到了旁边那条）：对不上，不算引用上
    other = compose(document(3, 1585, 274), width)
    assert d._locate_image(box, other, path, own=None, tail=ui.BAR_TAIL, step=ui.BAR_STEP,
                           peaks=ui.BAR_PEAKS) is None
