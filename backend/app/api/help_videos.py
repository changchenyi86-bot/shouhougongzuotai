"""「操作演示」页：同事看演示视频；管理员上传、改说明和分步、换视频、排序、删除。"""

import json
from datetime import datetime
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import attachments, help_videos
from app.auth import current_staff, require_admin
from app.config import settings
from app.db import get_session
from app.models import Attachment, HelpVideo, Staff

router = APIRouter(prefix="/api/help-videos")


class Chapter(BaseModel):
    at: int = Field(ge=0, description="从第几秒开始")
    title: str


class HelpVideoOut(BaseModel):
    id: int
    title: str
    description: str
    topic: str | None
    duration: int | None
    chapters: list[Chapter]
    size: int
    filename: str
    video_url: str
    poster_url: str | None
    updated_by: str | None
    updated_at: datetime


class HelpVideoPatch(BaseModel):
    title: str | None = None
    description: str | None = None
    topic: str | None = Field(None, description="upgrade / ticket；空字符串表示不放入口")
    chapters: list[Chapter] | None = None


class OrderIn(BaseModel):
    ids: list[int]


def _out(session: Session, v: HelpVideo) -> HelpVideoOut:
    att = session.get(Attachment, v.attachment_id)
    # 换了视频地址就变（带上文件编号），浏览器不会拿缓存里的旧视频
    ver = v.attachment_id.hex[:8]
    return HelpVideoOut(
        id=v.id, title=v.title, description=v.description or "", topic=v.topic, duration=v.duration,
        chapters=[Chapter(**c) for c in v.chapters or []], size=att.size if att else 0,
        filename=att.filename if att else "", video_url=f"/api/help-videos/{v.id}/video?v={ver}",
        poster_url=f"/api/help-videos/{v.id}/poster?v={v.poster_id.hex[:8]}" if v.poster_id else None,
        updated_by=v.updated_by, updated_at=v.updated_at,
    )


def _get(session: Session, video_id: int) -> HelpVideo:
    row = session.get(HelpVideo, video_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "这段视频已经删了")
    return row


async def _read(file: UploadFile) -> bytes:
    limit = attachments.upload_max_bytes()
    data = await file.read(limit + 1)
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "文件是空的")
    if len(data) > limit:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                            f"视频超过 {settings.upload_max_mb}MB，请压缩后再传（录屏导出 1080p、H.264 一般几分钟只有二三十 MB）")
    return data


def _chapters(raw: str | None) -> list[dict] | None:
    if raw is None or not raw.strip():
        return None
    try:
        items = json.loads(raw)
        return [Chapter(**c).model_dump() for c in items]
    except Exception as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "分步的格式不对") from exc


def _bad(exc: help_videos.VideoError) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc))


@router.get("", response_model=list[HelpVideoOut])
def list_videos(staff: Staff = Depends(current_staff), session: Session = Depends(get_session)) -> list[HelpVideoOut]:
    """所有能登录工作台的技术支持、运维、管理员都能看（开发只看运营看板，进不来）。"""
    return [_out(session, v) for v in help_videos.ordered(session)]


def _file(session: Session, att_id, mime: str | None = None) -> FileResponse:
    att = session.get(Attachment, att_id) if att_id else None
    path = attachments.path_of(att_id) if att_id else None
    if att is None or path is None or not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "文件不存在")
    # 只在浏览器里播，不另存；地址带版本号，换了视频地址就变，所以可以缓存
    return FileResponse(path, media_type=mime or att.mime, headers={
        "Content-Disposition": f"inline; filename*=UTF-8''{quote(att.filename)}",
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
    })


@router.get("/{video_id}/video", dependencies=[Depends(current_staff)])
def video_file(video_id: int, session: Session = Depends(get_session)) -> FileResponse:
    """视频本身：支持拖进度（按 Range 分段取）。要登录，转发链接到外面放不了。"""
    return _file(session, _get(session, video_id).attachment_id)


@router.get("/{video_id}/poster", dependencies=[Depends(current_staff)])
def poster_file(video_id: int, session: Session = Depends(get_session)) -> FileResponse:
    return _file(session, _get(session, video_id).poster_id, "image/jpeg")


@router.post("", response_model=HelpVideoOut, status_code=status.HTTP_201_CREATED)
async def upload(
    file: UploadFile = File(...),
    title: str = Form(""),
    description: str = Form(""),
    topic: str = Form(""),
    chapters: str = Form("", description="分步，JSON：[{at, title}]"),
    staff: Staff = Depends(require_admin),
    session: Session = Depends(get_session),
) -> HelpVideoOut:
    data = await _read(file)
    items = _chapters(chapters)

    def store() -> HelpVideoOut:
        try:
            row = help_videos.add(session, data, file.filename or "", title, staff.name, description, topic, items)
        except help_videos.VideoError as exc:
            session.rollback()
            raise _bad(exc) from exc
        session.commit()
        return _out(session, row)

    # 取时长、封面要解码视频，放到线程里做
    return await run_in_threadpool(store)


@router.put("/{video_id}/file", response_model=HelpVideoOut)
async def replace(
    video_id: int,
    file: UploadFile = File(...),
    staff: Staff = Depends(require_admin),
    session: Session = Depends(get_session),
) -> HelpVideoOut:
    """换成重录的视频：标题、说明、入口、分步都留着。"""
    data = await _read(file)

    def store() -> HelpVideoOut:
        row = _get(session, video_id)
        try:
            help_videos.replace_file(session, row, data, file.filename or "", staff.name)
        except help_videos.VideoError as exc:
            session.rollback()
            raise _bad(exc) from exc
        session.commit()
        return _out(session, row)

    return await run_in_threadpool(store)


@router.patch("/{video_id}", response_model=HelpVideoOut)
def edit(video_id: int, body: HelpVideoPatch, staff: Staff = Depends(require_admin),
         session: Session = Depends(get_session)) -> HelpVideoOut:
    row = _get(session, video_id)
    try:
        if body.title is not None:
            if not body.title.strip():
                raise help_videos.VideoError("标题不能空着")
            row.title = body.title.strip()[:100]
        if body.description is not None:
            row.description = body.description.strip()
        if body.topic is not None:
            row.topic = help_videos.check_topic(body.topic)
            help_videos.take_topic(session, row.topic, row.id)
        if body.chapters is not None:
            row.chapters = help_videos.clean_chapters([c.model_dump() for c in body.chapters], row.duration)
    except help_videos.VideoError as exc:
        session.rollback()
        raise _bad(exc) from exc
    row.updated_by = staff.name
    session.commit()
    return _out(session, row)


@router.post("/order", response_model=list[HelpVideoOut])
def reorder(body: OrderIn, staff: Staff = Depends(require_admin),
            session: Session = Depends(get_session)) -> list[HelpVideoOut]:
    """按给的顺序排；没列到的排在后面、保持原来的先后。"""
    rows = help_videos.ordered(session)
    rank = {vid: i for i, vid in enumerate(body.ids)}
    rows.sort(key=lambda v: (rank.get(v.id, len(rank)), v.sort, v.id))
    for i, v in enumerate(rows, 1):
        v.sort = i
    session.commit()
    return [_out(session, v) for v in rows]


@router.delete("/{video_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(video_id: int, staff: Staff = Depends(require_admin), session: Session = Depends(get_session)) -> None:
    help_videos.remove(session, _get(session, video_id))
    session.commit()
