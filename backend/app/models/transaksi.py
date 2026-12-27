from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    CHAR,
    CheckConstraint,
    Date,
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    JSON,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, utcnow

STATUS_PERMINTAAN_ENUM = (
    "menunggu",
    "disetujui",
    "diproses_sebagian",
    "selesai",
    "ditolak",
)
STATUS_PENGIRIMAN_ENUM = (
    "dalam_perjalanan",
    "terkirim_utuh",
    "terkirim_sebagian",
    "gagal_retur",
)
METODE_VERIFIKASI_ENUM = ("qr", "pin")
KONDISI_ENUM = ("baik", "rusak_sebagian", "kurang")


class TransaksiMasuk(Base):
    __tablename__ = "transaksi_masuk"
    __table_args__ = (
        UniqueConstraint(
            "admin_id", "client_request_id", name="uq_transaksi_masuk_admin_req"
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    client_request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    request_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    donatur_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("donatur.id"), nullable=False
    )
    admin_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=False
    )
    tgl_masuk: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=utcnow
    )
    foto_nota: Mapped[str | None] = mapped_column(String(255), nullable=True)
    catatan: Mapped[str | None] = mapped_column(Text, nullable=True)


class DetailTransaksiMasuk(Base):
    __tablename__ = "detail_transaksi_masuk"
    __table_args__ = (
        UniqueConstraint(
            "transaksi_masuk_id", "barang_id", name="uq_detail_transaksi_masuk"
        ),
        CheckConstraint("qty > 0", name="ck_detail_transaksi_masuk_qty_positif"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    transaksi_masuk_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("transaksi_masuk.id", ondelete="CASCADE"),
        nullable=False,
    )
    barang_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("barang_logistik.id"), nullable=False
    )
    qty: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    tgl_kedaluwarsa: Mapped[date | None] = mapped_column(Date, nullable=True)


class LogKondisiPosko(Base):
    __tablename__ = "log_kondisi_posko"
    __table_args__ = (
        CheckConstraint("jml_pengungsi >= 0", name="ck_log_kondisi_pengungsi_nonneg"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    posko_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("posko.id"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=False
    )
    jml_pengungsi: Mapped[int] = mapped_column(Integer, nullable=False)
    catatan_kondisi: Mapped[str | None] = mapped_column(Text, nullable=True)
    tgl_lapor: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=utcnow
    )


class DetailKondisiPosko(Base):
    __tablename__ = "detail_kondisi_posko"
    __table_args__ = (
        UniqueConstraint(
            "log_kondisi_id", "barang_id", name="uq_detail_kondisi_posko"
        ),
        CheckConstraint("sisa_stok >= 0", name="ck_detail_kondisi_sisa_nonneg"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    log_kondisi_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("log_kondisi_posko.id", ondelete="CASCADE"),
        nullable=False,
    )
    barang_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("barang_logistik.id"), nullable=False
    )
    sisa_stok: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)


class PermintaanPosko(Base):
    __tablename__ = "permintaan_posko"
    __table_args__ = (
        UniqueConstraint(
            "created_by", "client_request_id", name="uq_permintaan_posko_creator_req"
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    client_request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    request_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    posko_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("posko.id"), nullable=False
    )
    created_by: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=False
    )
    catatan_lapangan: Mapped[str | None] = mapped_column(Text, nullable=True)
    tag_urgensi: Mapped[Any | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str] = mapped_column(
        SAEnum(*STATUS_PERMINTAAN_ENUM, name="status_permintaan_enum"),
        nullable=False,
        default="menunggu",
        server_default="menunggu",
    )
    diputuskan_oleh: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=True
    )
    diputuskan_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    alasan_tolak: Mapped[str | None] = mapped_column(Text, nullable=True)
    tgl_minta: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=utcnow
    )


class DetailPermintaanPosko(Base):
    __tablename__ = "detail_permintaan_posko"
    __table_args__ = (
        UniqueConstraint("permintaan_id", "barang_id", name="uq_detail_permintaan"),
        CheckConstraint("qty_minta > 0", name="ck_detail_permintaan_qty_positif"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    permintaan_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("permintaan_posko.id", ondelete="CASCADE"),
        nullable=False,
    )
    barang_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("barang_logistik.id"), nullable=False
    )
    qty_minta: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)


class Pengiriman(Base):
    __tablename__ = "pengiriman"
    __table_args__ = (
        UniqueConstraint(
            "admin_id", "client_request_id", name="uq_pengiriman_admin_req"
        ),
        CheckConstraint(
            "pin_attempts >= 0", name="ck_pengiriman_pin_attempts_nonneg"
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    client_request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    request_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    kode_trx: Mapped[str | None] = mapped_column(String(30), nullable=True, unique=True)
    permintaan_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("permintaan_posko.id"), nullable=True
    )
    posko_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("posko.id"), nullable=False
    )
    admin_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=False
    )
    relawan_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=False
    )
    status: Mapped[str] = mapped_column(
        SAEnum(*STATUS_PENGIRIMAN_ENUM, name="status_pengiriman_enum"),
        nullable=False,
        default="dalam_perjalanan",
        server_default="dalam_perjalanan",
    )
    qr_token: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    pin_verifikasi: Mapped[str] = mapped_column(String(6), nullable=False)
    pin_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    pin_locked_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    pin_dibuka_admin_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    qr_used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    metode_verifikasi: Mapped[str | None] = mapped_column(
        SAEnum(*METODE_VERIFIKASI_ENUM, name="metode_verifikasi_enum"), nullable=True
    )
    foto_bukti: Mapped[str | None] = mapped_column(String(255), nullable=True)
    diterima_oleh: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=True
    )
    lat_terima: Mapped[Decimal | None] = mapped_column(Numeric(10, 7), nullable=True)
    lng_terima: Mapped[Decimal | None] = mapped_column(Numeric(10, 7), nullable=True)
    catatan_selisih: Mapped[str | None] = mapped_column(Text, nullable=True)
    dilaporkan_gagal_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    alasan_retur: Mapped[str | None] = mapped_column(Text, nullable=True)
    tgl_retur: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    retur_oleh: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id"), nullable=True
    )
    tgl_kirim: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=utcnow
    )
    tgl_tiba: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class DetailPengiriman(Base):
    __tablename__ = "detail_pengiriman"
    __table_args__ = (
        UniqueConstraint("pengiriman_id", "barang_id", name="uq_detail_pengiriman"),
        CheckConstraint("qty_kirim > 0", name="ck_detail_pengiriman_qty_kirim_positif"),
        CheckConstraint(
            "qty_diterima IS NULL OR (qty_diterima >= 0 AND qty_diterima <= qty_kirim)",
            name="ck_detail_pengiriman_qty_diterima_valid",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    pengiriman_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("pengiriman.id", ondelete="CASCADE"),
        nullable=False,
    )
    barang_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("barang_logistik.id"), nullable=False
    )
    qty_kirim: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    qty_diterima: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    kondisi: Mapped[str] = mapped_column(
        SAEnum(*KONDISI_ENUM, name="kondisi_barang_enum"),
        nullable=False,
        default="baik",
        server_default="baik",
    )
