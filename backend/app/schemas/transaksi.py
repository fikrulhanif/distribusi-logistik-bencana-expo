from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, field_validator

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
