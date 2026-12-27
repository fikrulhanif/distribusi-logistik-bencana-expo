from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import hash_password, require_admin
from app.models.master import Posko, User
from app.schemas.user import UserCreate, UserOut, UserUpdate

router = APIRouter(prefix="/users", tags=["Users"])


def _ensure_posko_exists(db: Session, posko_id: int) -> Posko:
    posko = db.get(Posko, posko_id)
    if posko is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Posko tidak ditemukan",
        )
    return posko


def _ensure_posko_active(db: Session, posko_id: int) -> Posko:
    posko = _ensure_posko_exists(db, posko_id)
    if not posko.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Posko tidak aktif",
        )
    return posko


@router.get("", response_model=list[UserOut])
def list_users(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> list[User]:
    return list(db.scalars(select(User).order_by(User.id.asc())).all())


@router.post("", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def create_user(
    payload: UserCreate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> User:
    if payload.posko_id is not None:
        _ensure_posko_active(db, payload.posko_id)

    existing = db.scalar(select(User).where(User.email == payload.email))
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email sudah terdaftar",
        )

    user = User(
        nama=payload.nama,
        email=payload.email,
        no_hp=payload.no_hp,
        password_hash=hash_password(payload.password),
        role=payload.role,
        posko_id=payload.posko_id,
        is_active=True,
    )
    try:
        db.add(user)
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email sudah terdaftar",
        )
    except Exception:
        db.rollback()
        raise
    return user


@router.put("/{user_id}", response_model=UserOut)
def update_user(
    user_id: int,
    payload: UserUpdate,
    db: Annotated[Session, Depends(get_db)],
    current_admin: Annotated[User, Depends(require_admin)],
) -> User:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User tidak ditemukan",
        )

    fields_set = payload.model_fields_set
    new_role = payload.role if payload.role is not None else user.role
    new_posko_id = (
        payload.posko_id if "posko_id" in fields_set else user.posko_id
    )

    if user.id == current_admin.id and (
        payload.is_active is False or new_role != "admin"
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Admin tidak dapat menonaktifkan atau mengubah role akunnya sendiri",
        )

    if new_role == "posko" and new_posko_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="posko_id wajib diisi untuk role posko",
        )
    if new_role != "posko" and new_posko_id is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="posko_id harus null untuk role selain posko",
        )
    if new_posko_id is not None and (
        new_posko_id != user.posko_id or user.role != "posko"
    ):
        _ensure_posko_active(db, new_posko_id)

    if payload.email is not None and payload.email != user.email:
        existing = db.scalar(
            select(User).where(User.email == payload.email, User.id != user.id)
        )
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Email sudah terdaftar",
            )

    if payload.nama is not None:
        user.nama = payload.nama
    if payload.email is not None:
        user.email = payload.email
    if "no_hp" in fields_set:
        user.no_hp = payload.no_hp
    if payload.password is not None:
        user.password_hash = hash_password(payload.password)
    if payload.role is not None:
        user.role = payload.role
    if "posko_id" in fields_set:
        user.posko_id = payload.posko_id
    if payload.is_active is not None:
        user.is_active = payload.is_active

    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email sudah terdaftar",
        )
    except Exception:
        db.rollback()
        raise
    return user
