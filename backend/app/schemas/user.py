import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.common import UtcDatetime

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
Role = Literal["admin", "posko", "relawan"]


def _validate_email(value: str) -> str:
    value = value.strip().lower()
    if not EMAIL_PATTERN.match(value):
        raise ValueError("Format email tidak valid")
    return value


def _validate_password(value: str) -> str:
    if len(value.encode("utf-8")) > 72:
        raise ValueError("Password maksimal 72 byte")
    return value


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nama: str
    email: str
    no_hp: str | None
    role: str
    posko_id: int | None
    is_active: bool
    created_at: UtcDatetime
    updated_at: UtcDatetime


class UserCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=100)
    email: str = Field(min_length=3, max_length=100)
    no_hp: str | None = Field(default=None, max_length=20)
    password: str = Field(min_length=6, max_length=72)
    role: Role
    posko_id: int | None = None

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        return _validate_email(value)

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str) -> str:
        return _validate_password(value)

    @field_validator("nama")
    @classmethod
    def validate_nama(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Nama wajib diisi")
        return value

    @model_validator(mode="after")
    def validate_role_posko(self) -> "UserCreate":
        if self.role == "posko" and self.posko_id is None:
            raise ValueError("posko_id wajib diisi untuk role posko")
        if self.role != "posko" and self.posko_id is not None:
            raise ValueError("posko_id harus null untuk role selain posko")
        return self


class UserUpdate(BaseModel):
    nama: str | None = Field(default=None, min_length=1, max_length=100)
    email: str | None = Field(default=None, min_length=3, max_length=100)
    no_hp: str | None = Field(default=None, max_length=20)
    password: str | None = Field(default=None, min_length=6, max_length=72)
    role: Role | None = None
    posko_id: int | None = None
    is_active: bool | None = None

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return _validate_email(value)

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return _validate_password(value)

    @field_validator("nama")
    @classmethod
    def validate_nama(cls, value: str | None) -> str | None:
        if value is None:
            return value
        value = value.strip()
        if not value:
            raise ValueError("Nama wajib diisi")
        return value
