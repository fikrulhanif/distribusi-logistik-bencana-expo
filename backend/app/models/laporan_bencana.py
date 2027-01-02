from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    CHAR,
    CheckConstraint,
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin

JENIS_BENCANA_ENUM = (
    "banjir",
    "gempa",
    "longsor",
    "kebakaran",
    "angin_kencang",
    "lainnya",
)
TINGKAT_URGENSI_ENUM = ("kritis", "tinggi", "sedang", "rendah")
STATUS_LAPORAN_BENCANA_ENUM = ("menunggu", "diproses", "selesai", "ditolak")


class LaporanBencana(TimestampMixin, Base):
    __tablename__ = "laporan_bencana"
    __table_args__ = (
        CheckConstraint(
            "lat >= -90 AND lat <= 90",
            name="ck_laporan_bencana_lat",
        ),
        CheckConstraint(
            "lng >= -180 AND lng <= 180",
            name="ck_laporan_bencana_lng",
        ),
        CheckConstraint(
            "estimasi_terdampak >= 0",
            name="ck_laporan_bencana_estimasi_nonneg",
        ),
        Index("ix_laporan_bencana_status_created", "status", "created_at"),
        Index("ix_laporan_bencana_posko_id", "posko_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    client_request_id: Mapped[str] = mapped_column(
        String(64), nullable=False, unique=True
    )
    request_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    kode_laporan: Mapped[str | None] = mapped_column(
        String(30), nullable=True, unique=True
    )
    jenis_bencana: Mapped[str] = mapped_column(
        SAEnum(*JENIS_BENCANA_ENUM, name="jenis_bencana_enum"),
        nullable=False,
    )
    tingkat_urgensi: Mapped[str] = mapped_column(
        SAEnum(*TINGKAT_URGENSI_ENUM, name="tingkat_urgensi_enum"),
        nullable=False,
        default="sedang",
        server_default="sedang",
    )
    deskripsi: Mapped[str] = mapped_column(Text, nullable=False)
    alamat: Mapped[str] = mapped_column(Text, nullable=False)
    lat: Mapped[Decimal] = mapped_column(Numeric(10, 7), nullable=False)
    lng: Mapped[Decimal] = mapped_column(Numeric(10, 7), nullable=False)
    estimasi_terdampak: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    nama_pelapor: Mapped[str] = mapped_column(String(100), nullable=False)
    no_hp_pelapor: Mapped[str] = mapped_column(String(20), nullable=False)
    foto_kejadian: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(
        SAEnum(*STATUS_LAPORAN_BENCANA_ENUM, name="status_laporan_bencana_enum"),
        nullable=False,
        default="menunggu",
        server_default="menunggu",
    )
    posko_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("posko.id"), nullable=True
    )
    ditinjau_oleh: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=True
    )
    ditinjau_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    alasan_tolak: Mapped[str | None] = mapped_column(Text, nullable=True)
