"""「操作演示」视频：存、取时长和封面、分步，管理员在页面上传，也能在服务器上用命令放进去。

视频文件存成附件（source=help），和聊天里的图片文件放在同一个目录；播放走 /api/help-videos/{id}/video，要登录。

命令（在后台容器里跑）：
    python -m app.help_videos list
    python -m app.help_videos add 视频.mp4 --title 标题 [--description 说明] [--topic upgrade|ticket] [--chapters 分步.txt]
    python -m app.help_videos replace 编号 视频.mp4 [--chapters 分步.txt]
分步文件一行一步，「分:秒 标题」，比如「1:10 第 2 步 BI 运维审批并排期」。
"""

import argparse
import io
import re
import uuid
from pathlib import Path

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app import attachments
from app.models import Attachment, HelpVideo

SOURCE = "help"
# 在哪个弹窗放「看演示」入口；一处只放一段，后设的顶掉先设的
TOPICS = {"upgrade": "提交升级弹窗", "ticket": "转工单、新建工单弹窗"}
# 浏览器都放得出来的编码；HEVC（H.265）在不少电脑的浏览器里只有声音没画面
PLAYABLE = {"h264", "av1", "vp9"}
POSTER_AT = 2.0  # 封面取第几秒：演示视频开头是标题页
POSTER_WIDTH = 960
MAX_CHAPTERS = 50


class VideoError(ValueError):
    """视频不能用（不是视频、浏览器放不出来、分步写得不对），给人看的原因。"""


def probe(data: bytes) -> tuple[int, bytes | None]:
    """返回 (时长秒数, 封面 JPEG)。不是浏览器能放的视频时抛 VideoError。"""
    import av

    try:
        container = av.open(io.BytesIO(data))
    except Exception as exc:  # PyAV 认不出的格式
        raise VideoError("这不是视频文件，或者文件坏了") from exc
    with container:
        stream = next((s for s in container.streams.video), None)
        if stream is None:
            raise VideoError("文件里没有画面")
        codec = (stream.codec_context.name or "").lower()
        if codec not in PLAYABLE:
            raise VideoError(f"视频编码是 {codec or '未知'}，浏览器放不出来；请导出成 H.264 编码的 mp4 再传")
        seconds = 0.0
        if container.duration:
            seconds = container.duration / 1_000_000
        elif stream.duration and stream.time_base:
            seconds = float(stream.duration * stream.time_base)
        poster = None
        try:
            at = min(POSTER_AT, seconds / 2) if seconds else 0
            if at and stream.time_base:
                container.seek(int(at / stream.time_base), stream=stream, backward=True)
            for frame in container.decode(stream):
                if frame.time is not None and frame.time + 0.02 < at:
                    continue
                img = frame.to_image()
                if img.width > POSTER_WIDTH:
                    img = img.resize((POSTER_WIDTH, round(img.height * POSTER_WIDTH / img.width)))
                buf = io.BytesIO()
                img.convert("RGB").save(buf, "JPEG", quality=82)
                poster = buf.getvalue()
                break
        except Exception:  # 取不到封面不影响播放，页面上显示标题卡片
            poster = None
    return int(seconds), poster  # 和浏览器播放条一样往下取整


def parse_chapters(text: str) -> list[dict]:
    """「分:秒 标题」一行一个 → [{at, title}]，按时间排好。写错的行报出来。"""
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        m = re.match(r"^(?:(\d+):)?(\d{1,2}):(\d{2})\s+(.+)$", line)
        if not m:
            raise VideoError(f"分步第 {n} 行「{line[:30]}」看不懂，要写成「1:10 第 2 步 运维审批」")
        h, mm, ss, title = m.groups()
        out.append({"at": int(h or 0) * 3600 + int(mm) * 60 + int(ss), "title": title.strip()})
    return clean_chapters(out)


def clean_chapters(items: list[dict] | None, duration: int | None = None) -> list[dict]:
    rows = []
    for c in items or []:
        title = str(c.get("title") or "").strip()[:80]
        try:
            at = max(0, int(c.get("at") or 0))
        except (TypeError, ValueError):
            raise VideoError("分步的时间要是秒数") from None
        if not title:
            continue
        if duration and at > duration:
            raise VideoError(f"分步「{title}」的时间超出了视频长度")
        rows.append({"at": at, "title": title})
    if len(rows) > MAX_CHAPTERS:
        raise VideoError(f"分步最多 {MAX_CHAPTERS} 条")
    return sorted(rows, key=lambda c: c["at"])


def _store(session: Session, data: bytes, filename: str, operator: str) -> tuple[Attachment, Attachment | None, int]:
    duration, poster = probe(data)
    video = attachments.save(session, data, filename or "操作演示.mp4", SOURCE, operator,
                             limit=attachments.upload_max_bytes())
    if not video.mime.startswith("video/"):
        session.rollback()
        attachments.path_of(video.id).unlink(missing_ok=True)
        raise VideoError("只能传视频文件（mp4）")
    cover = None
    if poster:
        stem = Path(video.filename).stem
        cover = attachments.save(session, poster, f"{stem}-封面.jpg", SOURCE, operator)
    return video, cover, duration


def _drop_files(session: Session, *ids: uuid.UUID | None) -> None:
    for att_id in ids:
        if att_id is None:
            continue
        att = session.get(Attachment, att_id)
        if att is not None:
            session.delete(att)
        attachments.path_of(att_id).unlink(missing_ok=True)


def take_topic(session: Session, topic: str | None, keep: int | None) -> None:
    """一个弹窗只放一段：别的视频占着这个入口就让出来。"""
    if topic:
        session.execute(update(HelpVideo).where(HelpVideo.topic == topic, HelpVideo.id != (keep or 0)).values(topic=None))


def check_topic(topic: str | None) -> str | None:
    topic = (topic or "").strip() or None
    if topic and topic not in TOPICS:
        raise VideoError("入口只能放在提交升级或转工单弹窗里")
    return topic


def add(session: Session, data: bytes, filename: str, title: str, operator: str, description: str = "",
        topic: str | None = None, chapters: list[dict] | None = None) -> HelpVideo:
    """新加一段（调用方 commit）。"""
    title = title.strip()[:100] or Path(filename or "").stem[:100] or "操作演示"
    topic = check_topic(topic)
    video, cover, duration = _store(session, data, filename, operator)
    last = session.scalar(select(func.max(HelpVideo.sort))) or 0
    take_topic(session, topic, None)
    row = HelpVideo(title=title, description=description.strip(), topic=topic, attachment_id=video.id,
                    poster_id=cover.id if cover else None, duration=duration,
                    chapters=clean_chapters(chapters, duration), sort=last + 1,
                    created_by=operator, updated_by=operator)
    session.add(row)
    session.flush()
    return row


def replace_file(session: Session, row: HelpVideo, data: bytes, filename: str, operator: str,
                 chapters: list[dict] | None = None) -> HelpVideo:
    """换成重录的视频：标题、说明、入口不变；分步给了就换，没给就留着（超出新长度的去掉）。"""
    video, cover, duration = _store(session, data, filename, operator)
    old = (row.attachment_id, row.poster_id)
    row.attachment_id, row.poster_id, row.duration = video.id, cover.id if cover else None, duration
    if chapters is not None:
        row.chapters = clean_chapters(chapters, duration)
    else:
        row.chapters = [c for c in row.chapters or [] if not duration or c["at"] <= duration]
    row.updated_by = operator
    session.flush()
    _drop_files(session, *old)
    return row


def remove(session: Session, row: HelpVideo) -> None:
    files = (row.attachment_id, row.poster_id)
    session.delete(row)
    session.flush()
    _drop_files(session, *files)


def ordered(session: Session) -> list[HelpVideo]:
    return list(session.scalars(select(HelpVideo).order_by(HelpVideo.sort, HelpVideo.id)))


def _clock(seconds: int | None) -> str:
    s = int(seconds or 0)
    return f"{s // 60}:{s % 60:02d}"


def main(argv: list[str] | None = None) -> None:
    from app import db

    ap = argparse.ArgumentParser(description="工作台「操作演示」视频")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list", help="列出已有的视频")
    p_add = sub.add_parser("add", help="加一段视频")
    p_add.add_argument("file")
    p_add.add_argument("--title", required=True)
    p_add.add_argument("--description", default="")
    p_add.add_argument("--topic", choices=sorted(TOPICS), help="在哪个弹窗放「看演示」入口")
    p_add.add_argument("--chapters", help="分步文件：一行「分:秒 标题」")
    p_rep = sub.add_parser("replace", help="换成重录的视频")
    p_rep.add_argument("id", type=int)
    p_rep.add_argument("file")
    p_rep.add_argument("--chapters", help="分步文件：一行「分:秒 标题」；不给就保留原来的")
    args = ap.parse_args(argv)

    # 只建自己的表，不跑 init_db（会和在跑的后台抢锁）
    db.Base.metadata.create_all(db.engine, tables=[HelpVideo.__table__])
    with db.SessionLocal() as session:
        if args.cmd == "list":
            for v in ordered(session):
                print(f"{v.id}\t{v.title}\t{_clock(v.duration)}\t入口：{TOPICS.get(v.topic or '', '无')}\t分步 {len(v.chapters or [])} 条")
            return
        chapters = parse_chapters(Path(args.chapters).read_text(encoding="utf-8")) if args.chapters else None
        data = Path(args.file).read_bytes()
        if args.cmd == "add":
            row = add(session, data, Path(args.file).name, args.title, "命令行", args.description, args.topic, chapters)
        else:
            row = session.get(HelpVideo, args.id)
            if row is None:
                raise SystemExit(f"没有编号 {args.id} 的视频")
            replace_file(session, row, data, Path(args.file).name, "命令行", chapters)
        session.commit()
        print(f"已保存：{row.id}\t{row.title}\t{_clock(row.duration)}\t分步 {len(row.chapters or [])} 条")


if __name__ == "__main__":
    main()
