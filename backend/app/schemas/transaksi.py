from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_validator,
)

from app.schemas.common import UtcDatetime


class DonasiItemIn(BaseModel):
    barang_id: int = Field(gt=0)
    qty: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    tgl_kedaluwarsa: date | None = None


class DonasiItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    barang_id: int
    qty: float
    tgl_kedaluwarsa: date | None


class DonasiMasukOut(BaseModel):
    id: int
    client_request_id: str
    donatur_id: int
    admin_id: int
    tgl_masuk: UtcDatetime
    foto_nota: str | None
    foto_nota_url: str | None
    catatan: str | None
    items: list[DonasiItemOut]


class PenyesuaianStokIn(BaseModel):
    barang_id: int = Field(gt=0)
    delta_qty: Decimal = Field(max_digits=12, decimal_places=2)
    catatan: str = Field(min_length=1)

    @field_validator("delta_qty")
    @classmethod
    def validate_delta(cls, value: Decimal) -> Decimal:
        if value == 0:
            raise ValueError("delta_qty tidak boleh 0")
        return value

    @field_validator("catatan")
    @classmethod
    def validate_catatan(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("catatan wajib diisi")
        return value


class PenyesuaianStokOut(BaseModel):
    barang_id: int
    stok_gudang: float
    stok_dalam_perjalanan: float
    delta_qty: float
    catatan: str
    log_mutasi_id: int
    created_at: UtcDatetime


class SisaStokItemIn(BaseModel):
    barang_id: int = Field(gt=0)
    sisa_stok: Decimal = Field(ge=0, max_digits=12, decimal_places=2)


class LaporanKondisiIn(BaseModel):
    jml_pengungsi: int = Field(ge=0)
    catatan_kondisi: str | None = None
    sisa_stok: list[SisaStokItemIn] = Field(default_factory=list)

    @field_validator("catatan_kondisi")
    @classmethod
    def validate_catatan_kondisi(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

    @field_validator("sisa_stok")
    @classmethod
    def validate_unique_barang(
        cls, items: list[SisaStokItemIn]
    ) -> list[SisaStokItemIn]:
        seen: set[int] = set()
        for item in items:
            if item.barang_id in seen:
                raise ValueError(
                    f"barang_id duplikat pada sisa_stok: {item.barang_id}"
                )
            seen.add(item.barang_id)
        return items


class DetailKondisiOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    barang_id: int
    sisa_stok: float


class LaporanKondisiOut(BaseModel):
    id: int
    posko_id: int
    user_id: int
    jml_pengungsi: int
    catatan_kondisi: str | None
    tgl_lapor: UtcDatetime
    sisa_stok: list[DetailKondisiOut]
    skor_prioritas: float
    status_urgensi: str


class PermintaanItemIn(BaseModel):
    barang_id: int = Field(gt=0)
    qty_minta: Decimal = Field(gt=0, max_digits=12, decimal_places=2)


class PermintaanPoskoCreate(BaseModel):
    client_request_id: str
    posko_id: int | None = Field(default=None, gt=0)
    catatan_lapangan: str | None = None
    tag_urgensi: list[str] | None = None
    items: list[PermintaanItemIn] = Field(min_length=1)

    @field_validator("catatan_lapangan")
    @classmethod
    def validate_catatan_lapangan(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

    @field_validator("tag_urgensi")
    @classmethod
    def validate_tag_urgensi(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        cleaned: list[str] = []
        for tag in value:
            tag_clean = tag.strip()
            if not tag_clean:
                raise ValueError("tag_urgensi tidak boleh berisi string kosong")
            cleaned.append(tag_clean)
        return cleaned or None

    @field_validator("items")
    @classmethod
    def validate_unique_barang(
        cls, items: list[PermintaanItemIn]
    ) -> list[PermintaanItemIn]:
        seen: set[int] = set()
        for item in items:
            if item.barang_id in seen:
                raise ValueError(
                    f"barang_id duplikat pada items: {item.barang_id}"
                )
            seen.add(item.barang_id)
        return items


class DetailPermintaanOut(BaseModel):
    id: int
    barang_id: int
    nama_barang: str
    satuan_dasar: str
    qty_minta: float
    qty_dalam_perjalanan: Decimal = Decimal("0")
    qty_diterima: Decimal = Decimal("0")
    qty_sisa: Decimal = Decimal("0")

    @field_serializer("qty_dalam_perjalanan", "qty_diterima", "qty_sisa")
    def serialize_qty(self, value: Decimal) -> float:
        return float(value)


class PermintaanPengirimanRingkasOut(BaseModel):
    id: int
    kode_trx: str | None
    status: str


class PermintaanPoskoOut(BaseModel):
    id: int
    client_request_id: str
    posko_id: int
    nama_posko: str
    created_by: int
    catatan_lapangan: str | None
    tag_urgensi: list[str] | None
    status: str
    diputuskan_oleh: int | None
    diputuskan_at: UtcDatetime | None
    alasan_tolak: str | None
    tgl_minta: UtcDatetime
    items: list[DetailPermintaanOut]
    semua_sudah_dialokasikan: bool = False
    pengiriman_terkait: list[PermintaanPengirimanRingkasOut] = Field(
        default_factory=list
    )


class KeputusanPermintaanIn(BaseModel):
    keputusan: Literal["disetujui", "ditolak"]
    alasan_tolak: str | None = None

    @field_validator("alasan_tolak")
    @classmethod
    def validate_alasan_tolak(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

    @model_validator(mode="after")
    def validate_keputusan(self) -> "KeputusanPermintaanIn":
        if self.keputusan == "ditolak":
            if not self.alasan_tolak:
                raise ValueError(
                    "alasan_tolak wajib diisi jika permintaan ditolak"
                )
        else:
            self.alasan_tolak = None
        return self


class PengirimanItemIn(BaseModel):
    barang_id: int = Field(gt=0)
    qty_kirim: Decimal = Field(gt=0, max_digits=12, decimal_places=2)


class PengirimanCreate(BaseModel):
    client_request_id: str
    posko_id: int = Field(gt=0)
    relawan_id: int = Field(gt=0)
    permintaan_id: int | None = Field(default=None, gt=0)
    alasan_override: str | None = None
    items: list[PengirimanItemIn] = Field(min_length=1)

    @field_validator("alasan_override")
    @classmethod
    def validate_alasan_override(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

    @field_validator("items")
    @classmethod
    def validate_unique_barang(
        cls, items: list[PengirimanItemIn]
    ) -> list[PengirimanItemIn]:
        seen: set[int] = set()
        for item in items:
            if item.barang_id in seen:
                raise ValueError(
                    f"barang_id duplikat pada items: {item.barang_id}"
                )
            seen.add(item.barang_id)
        return items


class DetailPengirimanOut(BaseModel):
    id: int
    barang_id: int
    nama_barang: str
    satuan_dasar: str
    qty_kirim: float
    qty_diterima: float | None
    kondisi: str


class PengirimanOut(BaseModel):
    id: int
    client_request_id: str
    kode_trx: str | None
    permintaan_id: int | None
    posko_id: int
    nama_posko: str
    posko_lat: float | None = None
    posko_lng: float | None = None
    admin_id: int
    relawan_id: int
    nama_relawan: str
    status: str
    is_override: bool
    alasan_override: str | None
    tgl_kirim: UtcDatetime
    tgl_tiba: UtcDatetime | None
    pin_dibuka_admin_at: UtcDatetime | None
    dilaporkan_gagal_at: UtcDatetime | None
    alasan_retur: str | None
    tgl_retur: UtcDatetime | None
    retur_oleh: int | None
    qr_used_at: UtcDatetime | None
    metode_verifikasi: str | None
    diterima_oleh: int | None
    lat_terima: float | None
    lng_terima: float | None
    catatan_selisih: str | None
    foto_bukti: str | None = None
    foto_bukti_url: str | None = None
    items: list[DetailPengirimanOut]


class KodePengirimanOut(BaseModel):
    pengiriman_id: int
    kode_trx: str | None
    qr_token: str
    pin_verifikasi: str
    qr_used_at: UtcDatetime | None


class LaporGagalIn(BaseModel):
    alasan_retur: str = Field(min_length=1)

    @field_validator("alasan_retur")
    @classmethod
    def validate_alasan_retur(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("alasan_retur wajib diisi")
        return value


class ReturPengirimanIn(BaseModel):
    alasan_retur: str = Field(min_length=1)

    @field_validator("alasan_retur")
    @classmethod
    def validate_alasan_retur(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("alasan_retur wajib diisi")
        return value


class KonfirmasiItemIn(BaseModel):
    barang_id: int = Field(gt=0)
    qty_diterima: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    kondisi: Literal["baik", "rusak_sebagian", "kurang"] = "baik"
