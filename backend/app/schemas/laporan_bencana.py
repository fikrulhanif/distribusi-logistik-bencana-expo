from decimal import Decimal, ROUND_HALF_UP
from typing import Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.schemas.common import UtcDatetime

JenisBencana = Literal[
    "banjir",
    "gempa",
    "longsor",
    "kebakaran",
    "angin_kencang",
    "lainnya",
]
TingkatUrgensi = Literal["kritis", "tinggi", "sedang", "rendah"]
StatusLaporanBencana = Literal["menunggu", "diproses", "selesai", "ditolak"]
AksiTindakLanjut = Literal["tolak", "tautkan_posko", "buat_posko", "selesai"]


_COORD_QUANT = Decimal("0.0000001")


def _strip_required(value: str, field_name: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{field_name} wajib diisi")
    return cleaned


def _strip_optional(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


class LaporanBencanaCreateIn(BaseModel):
    client_request_id: str = Field(min_length=1, max_length=64)
    jenis_bencana: JenisBencana
    tingkat_urgensi: TingkatUrgensi = "sedang"
    deskripsi: str = Field(min_length=1)
    alamat: str = Field(min_length=1)
    lat: Decimal = Field(ge=Decimal("-90"), le=Decimal("90"))
    lng: Decimal = Field(ge=Decimal("-180"), le=Decimal("180"))
    estimasi_terdampak: int = Field(default=0, ge=0)
    nama_pelapor: str = Field(min_length=1, max_length=100)
    no_hp_pelapor: str = Field(min_length=1, max_length=20)

    @field_validator("client_request_id")
    @classmethod
    def validate_client_request_id(cls, value: str) -> str:
        return _strip_required(value, "client_request_id")

    @field_validator("deskripsi")
    @classmethod
    def validate_deskripsi(cls, value: str) -> str:
        return _strip_required(value, "deskripsi")

    @field_validator("alamat")
    @classmethod
    def validate_alamat(cls, value: str) -> str:
        return _strip_required(value, "alamat")

    @field_validator("nama_pelapor")
    @classmethod
    def validate_nama_pelapor(cls, value: str) -> str:
        return _strip_required(value, "nama_pelapor")

    @field_validator("no_hp_pelapor")
    @classmethod
    def validate_no_hp_pelapor(cls, value: str) -> str:
        cleaned = _strip_required(value, "no_hp_pelapor")
        digits = sum(ch.isdigit() for ch in cleaned)
        if digits < 8:
            raise ValueError("no_hp_pelapor minimal 8 digit angka")
        return cleaned

    @field_validator("lat", "lng", mode="after")
    @classmethod
    def quantize_coord(cls, value: Decimal) -> Decimal:
        return value.quantize(_COORD_QUANT, rounding=ROUND_HALF_UP)


class LaporanBencanaCreateOut(BaseModel):
    kode_laporan: str
    status: StatusLaporanBencana
    created_at: UtcDatetime
    jenis_bencana: JenisBencana
    tingkat_urgensi: TingkatUrgensi
    alamat: str
    estimasi_terdampak: int
    foto_kejadian_url: str | None = None


class TimelineItemOut(BaseModel):
    tahap: str
    label: str
    waktu: UtcDatetime | None = None
    selesai: bool
    keterangan: str | None = None


class PenangananPublikOut(BaseModel):
    nama_posko: str
    kecamatan: str | None = None
    alamat_posko: str | None = None
    total_pengiriman_aktif: int
    total_pengiriman_tiba: int
    timeline: list[TimelineItemOut] = Field(default_factory=list)


class LaporanBencanaPublikOut(BaseModel):
    kode_laporan: str
    jenis_bencana: JenisBencana
    tingkat_urgensi: TingkatUrgensi
    deskripsi: str
    alamat: str
    lat: float
    lng: float
    estimasi_terdampak: int
    nama_pelapor: str
    no_hp_pelapor_masked: str
    foto_kejadian_url: str | None = None
    status: StatusLaporanBencana
    alasan_tolak: str | None = None
    ditinjau_at: UtcDatetime | None = None
    created_at: UtcDatetime
    updated_at: UtcDatetime
    penanganan: PenangananPublikOut | None = None


class PoskoRingkasOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nama_posko: str
    alamat: str
    lat: float
    lng: float
    kapasitas_jiwa: int
    jml_pengungsi: int
    is_active: bool


class PoskoTerdekatOut(BaseModel):
    id: int
    nama_posko: str
    alamat: str
    lat: float
    lng: float
    kapasitas_jiwa: int
    jml_pengungsi: int
    jarak_meter: float


class LaporanBencanaAdminItemOut(BaseModel):
    id: int
    kode_laporan: str | None
    jenis_bencana: JenisBencana
    tingkat_urgensi: TingkatUrgensi
    deskripsi: str
    alamat: str
    lat: float
    lng: float
    estimasi_terdampak: int
    nama_pelapor: str
    no_hp_pelapor: str
    foto_kejadian: str | None
    foto_kejadian_url: str | None = None
    status: StatusLaporanBencana
    posko_id: int | None
    nama_posko: str | None = None
    ditinjau_oleh: int | None
    ditinjau_at: UtcDatetime | None
    alasan_tolak: str | None
    created_at: UtcDatetime
    updated_at: UtcDatetime


class LaporanBencanaAdminListOut(BaseModel):
    items: list[LaporanBencanaAdminItemOut]
    total: int
    jumlah_menunggu: int


class LaporanBencanaAdminDetailOut(LaporanBencanaAdminItemOut):
    posko: PoskoRingkasOut | None = None
    posko_terdekat: list[PoskoTerdekatOut] = Field(default_factory=list)


class BuatPoskoPayload(BaseModel):
    nama_posko: str = Field(min_length=1, max_length=120)
    kecamatan: str | None = Field(default=None, max_length=100)
    alamat: str = Field(min_length=1)
    kapasitas_jiwa: int = Field(gt=0)
    jml_pengungsi: int | None = Field(default=None, ge=0)
    lat: Decimal = Field(ge=Decimal("-90"), le=Decimal("90"))
    lng: Decimal = Field(ge=Decimal("-180"), le=Decimal("180"))
    kontak_posko: str | None = Field(default=None, max_length=50)

    @field_validator("nama_posko")
    @classmethod
    def validate_nama_posko(cls, value: str) -> str:
        return _strip_required(value, "nama_posko")

    @field_validator("alamat")
    @classmethod
    def validate_alamat(cls, value: str) -> str:
        return _strip_required(value, "alamat")

    @field_validator("kecamatan", "kontak_posko")
    @classmethod
    def validate_optional_strings(cls, value: str | None) -> str | None:
        return _strip_optional(value)

    @field_validator("lat", "lng", mode="after")
    @classmethod
    def quantize_coord(cls, value: Decimal) -> Decimal:
        return value.quantize(_COORD_QUANT, rounding=ROUND_HALF_UP)


class TindakLanjutLaporanIn(BaseModel):
    aksi: AksiTindakLanjut
    alasan_tolak: str | None = None
    posko_id: int | None = Field(default=None, gt=0)
    posko_baru: BuatPoskoPayload | None = None

    @field_validator("alasan_tolak")
    @classmethod
    def validate_alasan_tolak(cls, value: str | None) -> str | None:
        return _strip_optional(value)

    @model_validator(mode="after")
    def validate_by_aksi(self) -> "TindakLanjutLaporanIn":
        if self.aksi == "tolak" and not self.alasan_tolak:
            raise ValueError("alasan_tolak wajib diisi saat menolak laporan")
        if self.aksi == "tautkan_posko" and self.posko_id is None:
            raise ValueError("posko_id wajib diisi untuk aksi tautkan_posko")
        if self.aksi == "buat_posko" and self.posko_baru is None:
            raise ValueError("posko_baru wajib diisi untuk aksi buat_posko")
        return self
