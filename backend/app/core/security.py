from datetime import datetime, timedelta, timezone
from typing import Annotated, Callable
from urllib.parse import quote

import bcrypt
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.models.master import User

bearer_scheme = HTTPBearer(auto_error=False)

ACCESS_TOKEN_TYPE = "access"
FILE_TOKEN_TYPE = "file_access"
PUBLIC_FILE_SUBJECT = "public"
PUBLIC_FILE_TOKEN_EXPIRE_SECONDS = 900  # 15 menit

def credentials_exception() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Token tidak valid atau sudah kedaluwarsa",
        headers={"WWW-Authenticate": "Bearer"},
    )


def file_token_exception() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Token file tidak valid atau sudah kedaluwarsa",
    )


def hash_password(password: str) -> str:
    """Hash password with bcrypt. bcrypt only uses the first 72 bytes."""
    password_bytes = password.encode("utf-8")
    if len(password_bytes) > 72:
        raise ValueError("Password maksimal 72 byte")
    return bcrypt.hashpw(password_bytes, bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(
            password.encode("utf-8"), password_hash.encode("utf-8")
        )
    except (ValueError, TypeError):
        return False


def _encode_token(payload: dict) -> str:
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def _decode_token(token: str, expected_type: str) -> dict:
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM],
            options={"require": ["exp", "iat", "sub", "typ"]},
        )
    except jwt.PyJWTError as exc:
        raise exc
    if payload.get("typ") != expected_type:
        raise jwt.InvalidTokenError("Token type mismatch")
    return payload


def create_access_token(user: User) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "role": user.role,
        "typ": ACCESS_TOKEN_TYPE,
        "iat": now,
        "exp": now + timedelta(seconds=settings.ACCESS_TOKEN_EXPIRE_SECONDS),
    }
    return _encode_token(payload)


def create_file_access_token(
    filename: str,
    user_id: int | None = None,
    *,
    subject: str | None = None,
    expires_seconds: int | None = None,
) -> str:
    """Create a short-lived JWT bound to a single filename."""
    now = datetime.now(timezone.utc)
    if subject is not None:
        token_sub = subject.strip() or "file"
    elif user_id is not None:
        token_sub = str(user_id)
    else:
        token_sub = "file"

    if expires_seconds is not None:
        ttl = expires_seconds
    elif token_sub == PUBLIC_FILE_SUBJECT:
        ttl = PUBLIC_FILE_TOKEN_EXPIRE_SECONDS
    else:
        ttl = settings.FILE_TOKEN_EXPIRE_SECONDS

    payload = {
        "sub": token_sub,
        "typ": FILE_TOKEN_TYPE,
        "filename": filename,
        "iat": now,
        "exp": now + timedelta(seconds=ttl),
    }
    return _encode_token(payload)


def decode_file_access_token(token: str, expected_filename: str) -> dict:
    try:
        payload = _decode_token(token, FILE_TOKEN_TYPE)
    except jwt.PyJWTError:
        raise file_token_exception()
    if payload.get("filename") != expected_filename:
        raise file_token_exception()
    sub = payload.get("sub")
    if not isinstance(sub, str):
        raise file_token_exception()
    is_valid_sub = (
        sub in (PUBLIC_FILE_SUBJECT, "file")
        or (sub.isdigit() and int(sub) > 0)
    )
    if not is_valid_sub:
        raise file_token_exception()
    return payload


def build_file_url(
    filename: str,
    user_id: int | None = None,
    *,
    subject: str | None = None,
    expires_seconds: int | None = None,
) -> str:
    """Build a tokenized URL served by GET /api/v1/files/{filename}?token=..."""
    token = create_file_access_token(
        filename,
        user_id=user_id,
        subject=subject,
        expires_seconds=expires_seconds,
    )
    return f"{settings.API_V1_PREFIX}/files/{quote(filename, safe='')}?token={token}"


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise credentials_exception()

    try:
        payload = _decode_token(credentials.credentials, ACCESS_TOKEN_TYPE)
        user_id = int(payload["sub"])
    except (jwt.PyJWTError, KeyError, TypeError, ValueError):
        raise credentials_exception()

    user = db.get(User, user_id)
    if user is None:
        raise credentials_exception()
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akun tidak aktif",
        )
    return user


def require_roles(*roles: str) -> Callable[..., User]:
    def dependency(
        current_user: Annotated[User, Depends(get_current_user)],
    ) -> User:
        if current_user.role not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Akses ditolak untuk role ini",
            )
        return current_user

    return dependency


require_admin = require_roles("admin")


def ensure_posko_access(current_user: User, posko_id: int) -> None:
    """Admin can access all posko; role posko only its own posko."""
    if current_user.role == "admin":
        return
    if current_user.role == "posko" and current_user.posko_id == posko_id:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Anda tidak memiliki akses ke posko ini",
    )


def ensure_relawan_owner(
    current_user: User, relawan_id: int, *, allow_admin: bool = True
) -> None:
    """Admin can access all (if allowed); role relawan only its own resources."""
    if allow_admin and current_user.role == "admin":
        return
    if current_user.role == "relawan" and current_user.id == relawan_id:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Anda tidak memiliki akses ke data relawan ini",
    )


def require_posko_ownership(
    posko_id: int,
    current_user: Annotated[User, Depends(get_current_user)],
) -> User:
    ensure_posko_access(current_user, posko_id)
    return current_user


def require_relawan_ownership(
    relawan_id: int,
    current_user: Annotated[User, Depends(get_current_user)],
) -> User:
    ensure_relawan_owner(current_user, relawan_id)
    return current_user
