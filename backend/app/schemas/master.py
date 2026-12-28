from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.common import UtcDatetime

JenisKebutuhan = Literal["harian", "sekali"]
TipeDonatur = Literal["instansi", "komunitas", "individu"]


def _strip_required(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("Nilai tidak boleh kosong")
    return value


def _strip_optional(value: str | None) -> str | None:
    if value is None:
        return value
    value = value.strip()
    return value or None


# ---------------------------------------------------------------------------
# Kategori Barang
# ---------------------------------------------------------------------------
class KategoriOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nama_kategori: str
    deskripsi: str | None
    is_active: bool


class KategoriCreate(BaseModel):
    nama_kategori: str = Field(min_length=1, max_length=100)
    deskripsi: str | None = None

    @field_validator("nama_kategori")
    @classmethod
    def validate_nama(cls, value: str) -> str:
        return _strip_required(value)

    @field_validator("deskripsi")
    @classmethod
    def validate_deskripsi(cls, value: str | None) -> str | None:
        return _strip_optional(value)


class KategoriUpdate(BaseModel):
    nama_kategori: str | None = Field(default=None, min_length=1, max_length=100)
    deskripsi: str | None = None
    is_active: bool | None = None

    @field_validator("nama_kategori")
    @classmethod
    def validate_nama(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return _strip_required(value)

    @field_validator("deskripsi")
    @classmethod
    def validate_deskripsi(cls, value: str | None) -> str | None:
        return _strip_optional(value)


# ---------------------------------------------------------------------------
# Barang Logistik
# ---------------------------------------------------------------------------
class BarangOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kategori_id: int
    nama_barang: str
    satuan_dasar: str
    nama_kemasan: str | None
    isi_per_kemasan: float | None
    is_pokok: bool
    kebutuhan_per_orang: float | None
    jenis_kebutuhan: str | None
    stok_gudang: float
    stok_dalam_perjalanan: float
    min_stok_alert: float
    is_active: bool
    created_at: UtcDatetime
    updated_at: UtcDatetime


class BarangCreate(BaseModel):
    kategori_id: int = Field(gt=0)
    nama_barang: str = Field(min_length=1, max_length=120)
    satuan_dasar: str = Field(min_length=1, max_length=20)
    nama_kemasan: str | None = Field(default=None, max_length=50)
    isi_per_kemasan: Decimal | None = Field(
        default=None, gt=0, max_digits=12, decimal_places=2
    )
    is_pokok: bool = False
    kebutuhan_per_orang: Decimal | None = Field(
        default=None, gt=0, max_digits=10, decimal_places=4
    )
    jenis_kebutuhan: JenisKebutuhan | None = None
    min_stok_alert: Decimal = Field(
        default=Decimal("10.00"), ge=0, max_digits=12, decimal_places=2
    )

    @field_validator("nama_barang", "satuan_dasar")
    @classmethod
    def validate_required_text(cls, value: str) -> str:
        return _strip_required(value)

    @field_validator("nama_kemasan")
    @classmethod
    def validate_nama_kemasan(cls, value: str | None) -> str | None:
        return _strip_optional(value)

    @model_validator(mode="after")
    def validate_kebutuhan(self) -> "BarangCreate":
        if self.kebutuhan_per_orang is not None and self.jenis_kebutuhan is None:
            raise ValueError(
                "jenis_kebutuhan wajib diisi jika kebutuhan_per_orang diisi"
            )
        return self


class BarangUpdate(BaseModel):
    kategori_id: int | None = Field(default=None, gt=0)
    nama_barang: str | None = Field(default=None, min_length=1, max_length=120)
    satuan_dasar: str | None = Field(default=None, min_length=1, max_length=20)
    nama_kemasan: str | None = Field(default=None, max_length=50)
    isi_per_kemasan: Decimal | None = Field(
        default=None, gt=0, max_digits=12, decimal_places=2
    )
    is_pokok: bool | None = None
    kebutuhan_per_orang: Decimal | None = Field(
        default=None, gt=0, max_digits=10, decimal_places=4
    )
    jenis_kebutuhan: JenisKebutuhan | None = None
    min_stok_alert: Decimal | None = Field(
        default=None, ge=0, max_digits=12, decimal_places=2
    )
    is_active: bool | None = None

    @field_validator("nama_barang", "satuan_dasar")
    @classmethod
    def validate_required_text(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return _strip_required(value)

    @field_validator("nama_kemasan")
    @classmethod
    def validate_nama_kemasan(cls, value: str | None) -> str | None:
        return _strip_optional(value)


# ---------------------------------------------------------------------------
# Donatur
# ---------------------------------------------------------------------------
class DonaturOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nama_donatur: str
    tipe: str
    kontak: str | None
    is_active: bool


class DonaturCreate(BaseModel):
    nama_donatur: str = Field(min_length=1, max_length=120)
    tipe: TipeDonatur = "individu"
    kontak: str | None = Field(default=None, max_length=50)

    @field_validator("nama_donatur")
    @classmethod
    def validate_nama(cls, value: str) -> str:
        return _strip_required(value)

    @field_validator("kontak")
    @classmethod
    def validate_kontak(cls, value: str | None) -> str | None:
        return _strip_optional(value)


class DonaturUpdate(BaseModel):
    nama_donatur: str | None = Field(default=None, min_length=1, max_length=120)
    tipe: TipeDonatur | None = None
    kontak: str | None = Field(default=None, max_length=50)
    is_active: bool | None = None

    @field_validator("nama_donatur")
    @classmethod
    def validate_nama(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return _strip_required(value)

    @field_validator("kontak")
    @classmethod
    def validate_kontak(cls, value: str | None) -> str | None:
        return _strip_optional(value)


# ---------------------------------------------------------------------------
# Posko
# ---------------------------------------------------------------------------
class PoskoOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nama_posko: str
    alamat: str
    lat: float
    lng: float
    kapasitas_jiwa: int
    jml_pengungsi: int
    is_active: bool
    created_at: UtcDatetime
    updated_at: UtcDatetime
    # Dihitung on-read oleh scoring_service (tidak disimpan di tabel posko).
    skor_prioritas: float | None = None
    status_urgensi: str | None = None
    tgl_kirim_terakhir: UtcDatetime | None = None


class RincianBobotOut(BaseModel):
    s_okupansi: float
    s_defisit: float
    s_jeda: float
    bobot_okupansi: float
    bobot_defisit: float
    bobot_jeda: float
    kontribusi_okupansi: float
    kontribusi_defisit: float
    kontribusi_jeda: float
    hari_jeda: int | None


class PoskoPetaOut(BaseModel):
    id: int
    nama_posko: str
    alamat: str
    lat: float
    lng: float
    kapasitas_jiwa: int
    jml_pengungsi: int
    is_active: bool
    skor_prioritas: float
    status_urgensi: str
    jarak_km: float | None
    tgl_kirim_terakhir: UtcDatetime | None
    rincian_bobot: RincianBobotOut


class StokPoskoOut(BaseModel):
    id: int
    posko_id: int
    barang_id: int
    nama_barang: str
    satuan_dasar: str
    nama_kemasan: str | None
    isi_per_kemasan: float | None
    is_pokok: bool
    sisa_stok: float
    updated_at: UtcDatetime


class PoskoCreate(BaseModel):
    nama_posko: str = Field(min_length=1, max_length=120)
    alamat: str = Field(min_length=1)
    lat: Decimal = Field(ge=-90, le=90, max_digits=10, decimal_places=7)
    lng: Decimal = Field(ge=-180, le=180, max_digits=10, decimal_places=7)
    kapasitas_jiwa: int = Field(gt=0)
    jml_pengungsi: int = Field(default=0, ge=0)

    @field_validator("nama_posko", "alamat")
    @classmethod
    def validate_required_text(cls, value: str) -> str:
        return _strip_required(value)


class PoskoUpdate(BaseModel):
    nama_posko: str | None = Field(default=None, min_length=1, max_length=120)
    alamat: str | None = Field(default=None, min_length=1)
    lat: Decimal | None = Field(
        default=None, ge=-90, le=90, max_digits=10, decimal_places=7
    )
    lng: Decimal | None = Field(
        default=None, ge=-180, le=180, max_digits=10, decimal_places=7
    )
    kapasitas_jiwa: int | None = Field(default=None, gt=0)
    jml_pengungsi: int | None = Field(default=None, ge=0)
    is_active: bool | None = None

    @field_validator("nama_posko", "alamat")
    @classmethod
    def validate_required_text(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return _strip_required(value)
