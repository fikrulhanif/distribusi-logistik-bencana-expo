from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Enum as SAEnum,
    ForeignKey,
    JSON,
    Numeric,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, CreatedAtMixin

TIPE_MUTASI_ENUM = ("masuk", "keluar_kirim", "retur", "selisih", "penyesuaian")
TIPE_INPUT_AI_ENUM = ("nota_foto", "pesan_teks")


class LogMutasiStok(CreatedAtMixin, Base):
    __tablename__ = "log_mutasi_stok"
    __table_args__ = (
        CheckConstraint(
            "(tipe = 'penyesuaian' AND qty <> 0) OR (tipe <> 'penyesuaian' AND qty > 0)",
            name="ck_log_mutasi_qty_valid",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    barang_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("barang_logistik.id"), nullable=False
    )
    tipe: Mapped[str] = mapped_column(
        SAEnum(*TIPE_MUTASI_ENUM, name="tipe_mutasi_enum"), nullable=False
    )
    qty: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    referensi_tipe: Mapped[str] = mapped_column(String(50), nullable=False)
    referensi_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    catatan: Mapped[str | None] = mapped_column(Text, nullable=True)
    user_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=False
    )


class AiAllocationLog(CreatedAtMixin, Base):
    __tablename__ = "ai_allocation_logs"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    posko_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("posko.id"), nullable=False
    )
    pengiriman_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("pengiriman.id"), nullable=True
    )
    skor_urgensi: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False)
    rincian_bobot_json: Mapped[Any] = mapped_column(JSON, nullable=False)
    rekomendasi_json: Mapped[Any] = mapped_column(JSON, nullable=False)
    is_override: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("0")
    )
    alasan_override: Mapped[str | None] = mapped_column(Text, nullable=True)


class AiOcrResult(CreatedAtMixin, Base):
    __tablename__ = "ai_ocr_results"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    tipe_input: Mapped[str] = mapped_column(
        SAEnum(*TIPE_INPUT_AI_ENUM, name="tipe_input_ai_enum"), nullable=False
    )
    referensi_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    provider: Mapped[str] = mapped_column(String(30), nullable=False)
    raw_output: Mapped[str | None] = mapped_column(Text, nullable=True)
    parsed_items_json: Mapped[Any] = mapped_column(JSON, nullable=False)


class AiPhotoCheck(CreatedAtMixin, Base):
    __tablename__ = "ai_photo_checks"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    pengiriman_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("pengiriman.id"), nullable=False
    )
    provider: Mapped[str] = mapped_column(
        String(30), nullable=False, default="gemini", server_default="gemini"
    )
    is_valid_proof: Mapped[bool] = mapped_column(Boolean, nullable=False)
    ringkasan_deteksi: Mapped[str] = mapped_column(Text, nullable=False)
    alasan: Mapped[str | None] = mapped_column(Text, nullable=True)
