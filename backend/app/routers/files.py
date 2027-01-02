from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.security import PUBLIC_FILE_SUBJECT, decode_file_access_token
from app.models.laporan_bencana import LaporanBencana

router = APIRouter(prefix="/files", tags=["Files"])

MAGIC_SIGNATURES = (
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
)


def _detect_media_type(path: Path) -> str:
    with path.open("rb") as file:
        header = file.read(12)
    for signature, media_type in MAGIC_SIGNATURES:
        if header.startswith(signature):
            return media_type
    if header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return "image/webp"
    return "application/octet-stream"


@router.get("/{filename}")
def get_file(
    filename: str,
    token: Annotated[str | None, Query()] = None,
    db: Session = Depends(get_db),
) -> FileResponse:
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token file wajib disertakan",
        )

    # Reject traversal / weird filenames before touching the filesystem.
    if (
        not filename
        or filename.startswith(".")
        or filename != Path(filename).name
        or "/" in filename
        or "\\" in filename
        or ".." in filename
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nama file tidak valid",
        )

    payload = decode_file_access_token(token, filename)

    if payload.get("sub") == PUBLIC_FILE_SUBJECT:
        public_report_id = db.execute(
            select(LaporanBencana.id).where(
                LaporanBencana.foto_kejadian == filename
            )
        ).scalar_one_or_none()
        if public_report_id is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Token publik tidak valid untuk file ini",
            )

    upload_dir = Path(settings.UPLOAD_DIR).resolve()
    file_path = (upload_dir / filename).resolve()
    if upload_dir not in file_path.parents:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nama file tidak valid",
        )
    if not file_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="File tidak ditemukan",
        )

    return FileResponse(
        file_path,
        media_type=_detect_media_type(file_path),
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )
