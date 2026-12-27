from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, utcnow

ROLE_ENUM = ("admin", "posko", "relawan")
JENIS_KEBUTUHAN_ENUM = ("harian", "sekali")
TIPE_DONATUR_ENUM = ("instansi", "komunitas", "individu")


class User(TimestampMixin, Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(
            "(role = 'posko' AND posko_id IS NOT NULL) OR (role <> 'posko' AND posko_id IS NULL)",
            name="ck_users_role_posko",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    nama: Mapped[str] = mapped_column(String(100), nullable=False)
    email: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    no_hp: Mapped[str | None] = mapped_column(String(20), nullable=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(
        SAEnum(*ROLE_ENUM, name="user_role"), nullable=False
    )
    posko_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("posko.id"), nullable=True
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("1")
    )


class KategoriBarang(Base):
    __tablename__ = "kategori_barang"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    nama_kategori: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    deskripsi: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("1")
    )


class BarangLogistik(TimestampMixin, Base):
    __tablename__ = "barang_logistik"
    __table_args__ = (
        CheckConstraint("stok_gudang >= 0", name="ck_barang_stok_gudang_nonneg"),
        CheckConstraint(
            "stok_dalam_perjalanan >= 0", name="ck_barang_stok_transit_nonneg"
        ),
        CheckConstraint(
            "isi_per_kemasan IS NULL OR isi_per_kemasan > 0",
            name="ck_barang_isi_kemasan_positif",
        ),
        CheckConstraint(
            "min_stok_alert >= 0", name="ck_barang_min_stok_alert_nonneg"
        ),
        CheckConstraint(
            "kebutuhan_per_orang IS NULL OR (kebutuhan_per_orang > 0 AND jenis_kebutuhan IS NOT NULL)",
            name="ck_barang_kebutuhan_per_orang",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    kategori_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("kategori_barang.id"), nullable=False
    )
    nama_barang: Mapped[str] = mapped_column(String(120), nullable=False)
    satuan_dasar: Mapped[str] = mapped_column(String(20), nullable=False)
    nama_kemasan: Mapped[str | None] = mapped_column(String(50), nullable=True)
    isi_per_kemasan: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    is_pokok: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("0")
    )
    kebutuhan_per_orang: Mapped[Decimal | None] = mapped_column(
        Numeric(10, 4), nullable=True
    )
    jenis_kebutuhan: Mapped[str | None] = mapped_column(
        SAEnum(*JENIS_KEBUTUHAN_ENUM, name="jenis_kebutuhan_enum"), nullable=True
    )
    stok_gudang: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0.00"), server_default=text("0.00")
    )
    stok_dalam_perjalanan: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0.00"), server_default=text("0.00")
    )
    min_stok_alert: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("10.00"), server_default=text("10.00")
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("1")
    )


class Donatur(Base):
    __tablename__ = "donatur"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    nama_donatur: Mapped[str] = mapped_column(String(120), nullable=False)
    tipe: Mapped[str] = mapped_column(
        SAEnum(*TIPE_DONATUR_ENUM, name="tipe_donatur_enum"),
        nullable=False,
        default="individu",
        server_default="individu",
    )
    kontak: Mapped[str | None] = mapped_column(String(50), nullable=True)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("1")
    )


class Posko(TimestampMixin, Base):
    __tablename__ = "posko"
    __table_args__ = (
        CheckConstraint("kapasitas_jiwa > 0", name="ck_posko_kapasitas_positif"),
        CheckConstraint("jml_pengungsi >= 0", name="ck_posko_pengungsi_nonneg"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    nama_posko: Mapped[str] = mapped_column(String(120), nullable=False)
    alamat: Mapped[str] = mapped_column(Text, nullable=False)
    lat: Mapped[Decimal] = mapped_column(Numeric(10, 7), nullable=False)
    lng: Mapped[Decimal] = mapped_column(Numeric(10, 7), nullable=False)
    kapasitas_jiwa: Mapped[int] = mapped_column(Integer, nullable=False)
    jml_pengungsi: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("1")
    )


class StokPosko(Base):
    __tablename__ = "stok_posko"
    __table_args__ = (
        UniqueConstraint("posko_id", "barang_id", name="uq_stok_posko_posko_barang"),
        CheckConstraint("sisa_stok >= 0", name="ck_stok_posko_nonneg"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    posko_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("posko.id"), nullable=False
    )
    barang_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("barang_logistik.id"), nullable=False
    )
    sisa_stok: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0.00"), server_default=text("0.00")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=utcnow, onupdate=utcnow
    )
