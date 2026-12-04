"""附件上传、下载。"""

import posixpath
import uuid
from urllib.parse import quote, urlparse

import httpx
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app import attachments
from app.ai.knowledge import PUBLIC_IMAGE_PREFIX
from app.api.sending import require_agent
from app.auth import current_staff
from app.config import settings
from app.db import get_session
from app.models import Attachment, Staff
from app.schemas import AttachmentOut

router = APIRouter(prefix="/api")


@router.post("/attachments", response_model=AttachmentOut, status_code=status.HTTP_201_CREATED)
async def upload(
    file: UploadFile = File(...),
    recognize: bool = Query(False, description="建工单时附的截图：后台先识别文字，AI 整理工单时用"),
    staff: Staff = Depends(current_staff),
    session: Session = Depends(get_session),
) -> Attachment:
    """上传要发到群里的图片或文件，或建工单时附的截图、文件。"""
    limit = attachments.upload_max_bytes()
    data = await file.read(limit + 1)
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "文件是空的")
    if len(data) > limit:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                            f"文件超过 {settings.upload_max_mb}MB，工作台最多上传 {settings.upload_max_mb}MB 的文件。"
                            "请压缩或拆开后再发，或改发网盘链接")

    def store() -> Attachment:
        # 读文件要 await，存库是同步的：放到线程里做，不在事件循环里等数据库连接（等的时候整个后台都会停住）
        att = attachments.save(session, data, file.filename or "", "upload", staff.name, limit=limit)
        session.commit()
        return att

    att = await run_in_threadpool(store)
    if recognize and settings.media_extract_enabled:
        from app.ai import media, worker

        worker.submit(media.run, att.id, True)
    return att


class FromUrlIn(BaseModel):
    url: str


@router.post("/attachments/from-url", response_model=AttachmentOut, status_code=status.HTTP_201_CREATED)
def from_url(body: FromUrlIn, staff: Staff = Depends(current_staff),
             session: Session = Depends(get_session)) -> Attachment:
    """把建议卡上的文档截图存成附件，好随回复一起发。只收公开帮助文档上的图片。"""
    url = body.url.strip()
    if not url.startswith(PUBLIC_IMAGE_PREFIX) or ".." in urlparse(url).path:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "只能取公开帮助文档上的图片")
    limit = attachments.max_bytes()
    try:
        with httpx.Client(timeout=20, follow_redirects=False) as client, client.stream("GET", url) as r:
            r.raise_for_status()
            data = b""
            for chunk in r.iter_bytes():
                data += chunk
                if len(data) > limit:
                    raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "图片太大")
    except httpx.HTTPError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"下载图片失败：{exc}") from exc
    if not data:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "下载到的图片是空的")
    att = attachments.save(session, data, posixpath.basename(urlparse(url).path) or "文档截图.png", "doc", staff.name)
    if not att.is_image:
        session.rollback()
        attachments.path_of(att.id).unlink(missing_ok=True)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "这个地址不是图片")
    session.commit()
    return att


def _file(session: Session, att_id: uuid.UUID, download: bool) -> FileResponse:
    att = session.get(Attachment, att_id)
    path = attachments.path_of(att_id)
    if att is None or not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "文件不存在")
    disposition = "attachment" if download or not att.is_image else "inline"
    return FileResponse(path, media_type=att.mime, headers={
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(att.filename)}",
        "X-Content-Type-Options": "nosniff",
    })


@router.get("/attachments/{att_id}", dependencies=[Depends(current_staff)])
def download(att_id: uuid.UUID, download: bool = False, session: Session = Depends(get_session)) -> FileResponse:
    """图片在浏览器里直接显示，其他文件下载。"""
    return _file(session, att_id, download)


@router.get("/agent/attachments/{att_id}", dependencies=[Depends(require_agent)])
def agent_download(att_id: uuid.UUID, session: Session = Depends(get_session)) -> FileResponse:
    """发送程序下载要发出的附件。"""
    return _file(session, att_id, True)
