from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=100)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        return value.strip().lower()


class LoginUserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nama: str
    email: str
    role: str
    posko_id: int | None


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: LoginUserOut


class ChangePasswordRequest(BaseModel):
    password_lama: str = Field(min_length=1, max_length=72)
    password_baru: str = Field(min_length=6, max_length=72)

    @field_validator("password_baru")
    @classmethod
    def validate_password_baru(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("Password maksimal 72 byte")
        return value

    @model_validator(mode="after")
    def validate_password_berbeda(self) -> "ChangePasswordRequest":
        if self.password_baru == self.password_lama:
            raise ValueError("Kata sandi baru harus berbeda dari kata sandi lama")
        return self


class ChangePasswordResponse(BaseModel):
    message: str
