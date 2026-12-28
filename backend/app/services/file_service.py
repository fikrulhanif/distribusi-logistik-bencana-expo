import hashlib
import uuid
from dataclasses import dataclass
from pathlib import Path

from app.core.config import settings


class UploadValidationError(ValueError):
    """Invalid image upload (empty/invalid magic bytes)."""


class UploadTooLargeError(UploadValidationError):
    """Upload exceeds configured maximum size."""


@dataclass(frozen=True)
class ValidatedImage:
    data: bytes
    extension: str
    media_type: str
    sha256: str


def _detect_image_type(data: bytes) -> tuple[str, str] | None:
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg", "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png", "image/png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp", "image/webp"
    return None


def validate_image_bytes(data: bytes, *, max_size_mb: int) -> ValidatedImage:
    max_bytes = max_size_mb * 1024 * 1024
    if len(data) > max_bytes:
        raise UploadTooLargeError(
            f"Ukuran file melebihi batas maksimal {max_size_mb} MB"
        )
    if not data:
        raise UploadValidationError("File kosong")
    detected = _detect_image_type(data)
    if detected is None:
        raise UploadValidationError(
            "Tipe file tidak didukung (hanya JPEG, PNG, atau WEBP)"
        )
    extension, media_type = detected
    return ValidatedImage(
        data=data,
        extension=extension,
        media_type=media_type,
        sha256=hashlib.sha256(data).hexdigest(),
    )


def read_upload_file(upload, *, max_size_mb: int) -> ValidatedImage:
    """Read an UploadFile up to max_size_mb + 1 byte and validate it."""
    max_bytes = max_size_mb * 1024 * 1024
    try:
        upload.file.seek(0)
    except (AttributeError, OSError):
        pass
    data = upload.file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise UploadTooLargeError(
            f"Ukuran file melebihi batas maksimal {max_size_mb} MB"
        )
    return validate_image_bytes(data, max_size_mb=max_size_mb)


def save_validated_image(image: ValidatedImage) -> str:
    """Save image bytes under a random UUID v4 filename; return the filename."""
    upload_dir = Path(settings.UPLOAD_DIR)
    upload_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4()}.{image.extension}"
    (upload_dir / filename).write_bytes(image.data)
    return filename


def delete_upload(filename: str | None) -> None:
    if not filename:
        return
    upload_dir = Path(settings.UPLOAD_DIR).resolve()
    path = (upload_dir / filename).resolve()
    if upload_dir not in path.parents:
        return
    try:
        if path.is_file():
            path.unlink()
    except OSError:
        pass
