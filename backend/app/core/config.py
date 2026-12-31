from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    APP_NAME: str = "LogiSiaga API"
    API_V1_PREFIX: str = "/api/v1"
    DEBUG: bool = False

    # Database
    DATABASE_URL: str = (
        "mysql+pymysql://root:@127.0.0.1:3306/db_logisiaga?charset=utf8mb4"
    )

    # Auth / JWT (wajib diisi di .env)
    SECRET_KEY: str
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_SECONDS: int = 86400
    FILE_TOKEN_EXPIRE_SECONDS: int = 600

    # Upload
    UPLOAD_DIR: str = str(BACKEND_DIR / "uploads")
    MAX_UPLOAD_SIZE_MB: int = 5
    MAX_AI_UPLOAD_SIZE_MB: int = 3

    # Validasi radius GPS saat konfirmasi serah-terima (meter; 0 = nonaktif)
    DELIVERY_MAX_RADIUS_METERS: int = 0

    # Cloud AI (only used by backend)
    GEMINI_API_KEY: str = ""
    GEMINI_FALLBACK_API_KEY: str = ""
    GEMINI_MODEL: str = ""
    GEMINI_FALLBACK_MODEL: str = ""
    GROQ_API_KEY: str = ""
    GROQ_MODEL: str = ""
    GROQ_VISION_MODEL: str = ""
    AI_TIMEOUT_SECONDS: float = 25.0

    # CORS
    CORS_ORIGINS: str = "*"

    @field_validator("SECRET_KEY")
    @classmethod
    def validate_secret_key(cls, value: str) -> str:
        value = value.strip()
        placeholders = (
            "change-me",
            "changeme",
            "ganti-dengan",
            "secret-key",
            "your-secret",
            "placeholder",
            "example",
        )
        if len(value) < 32:
            raise ValueError("SECRET_KEY minimal 32 karakter")
        if any(placeholder in value.lower() for placeholder in placeholders):
            raise ValueError("SECRET_KEY tidak boleh memakai nilai placeholder")
        return value

    @field_validator("DELIVERY_MAX_RADIUS_METERS")
    @classmethod
    def validate_delivery_max_radius(cls, value: int) -> int:
        if value < 0:
            raise ValueError("DELIVERY_MAX_RADIUS_METERS tidak boleh negatif")
        return value

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
