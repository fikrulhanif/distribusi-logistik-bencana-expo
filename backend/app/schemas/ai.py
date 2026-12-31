from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

AiProvider = Literal["gemini", "groq"]


# --- Internal raw schemas (validasi output JSON dari LLM) ---


class RawOcrManifestItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    barang_id: int | None = None
    nama_barang: str = Field(min_length=1, max_length=200)
    qty: float = Field(gt=0)
    satuan: str | None = Field(default=None, max_length=50)


class RawOcrManifestOutput(BaseModel):
    model_config = ConfigDict(extra="ignore")

    donatur_id: int | None = None
    nama_donatur: str | None = Field(default=None, max_length=200)
    catatan: str | None = Field(default=None, max_length=1000)
    items: list[RawOcrManifestItem] = Field(default_factory=list)


class RawParseRequestItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    barang_id: int | None = None
    nama_barang: str = Field(min_length=1, max_length=200)
    qty: float = Field(gt=0)
    satuan: str | None = Field(default=None, max_length=50)


class RawParseRequestOutput(BaseModel):
    model_config = ConfigDict(extra="ignore")

    items: list[RawParseRequestItem] = Field(default_factory=list)
    catatan_lapangan: str | None = Field(default=None, max_length=2000)
    tag_urgensi: list[str] = Field(default_factory=list)


class RawSummarizeNotesOutput(BaseModel):
    model_config = ConfigDict(extra="ignore")

    ringkasan_situasi: str = Field(min_length=1, max_length=3000)
    prioritas_utama: list[str] = Field(default_factory=list)
    rekomendasi_aksi: list[str] = Field(default_factory=list)


class RawVerifyProofOutput(BaseModel):
    model_config = ConfigDict(extra="ignore")

    is_valid_proof: bool
    ringkasan_deteksi: str = Field(min_length=1, max_length=1000)
    alasan: str | None = Field(default=None, max_length=1000)


# --- Public API request schemas ---


class ParseRequestIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)

    @model_validator(mode="after")
    def strip_and_validate_text(self) -> "ParseRequestIn":
        cleaned = self.text.strip()
        if not cleaned:
            raise ValueError("Teks pesan tidak boleh kosong")
        self.text = cleaned
        return self


class SummarizeNotesIn(BaseModel):
    start_date: date
    end_date: date

    @model_validator(mode="after")
    def validate_range(self) -> "SummarizeNotesIn":
        if self.start_date > self.end_date:
            raise ValueError("start_date tidak boleh setelah end_date")
        return self


# --- Public API response schemas ---


class AiFallbackOut(BaseModel):
    status: Literal["fallback"] = "fallback"
    message: str


class OcrManifestItemOut(BaseModel):
    barang_id: int | None = None
    nama_barang: str
    qty: float
    satuan: str | None = None
    satuan_dasar: str | None = None
    perlu_pilih_manual: bool = False


class OcrManifestOut(BaseModel):
    provider: AiProvider
    audit_id: int | None = None
    donatur_id: int | None = None
    nama_donatur: str | None = None
    catatan: str | None = None
    items: list[OcrManifestItemOut]


class ParseRequestItemOut(BaseModel):
    barang_id: int | None = None
    nama_barang: str
    qty: float
    satuan: str | None = None
    satuan_dasar: str | None = None
    perlu_pilih_manual: bool = False


class ParseRequestOut(BaseModel):
    provider: AiProvider
    audit_id: int | None = None
    items: list[ParseRequestItemOut]
    catatan_lapangan: str | None = None
    tag_urgensi: list[str]


class SummarizeNotesOut(BaseModel):
    provider: AiProvider
    start_date: date
    end_date: date
    ringkasan_situasi: str
    prioritas_utama: list[str]
    rekomendasi_aksi: list[str]


class VerifyProofOut(BaseModel):
    provider: AiProvider
    audit_id: int | None = None
    pengiriman_id: int
    is_valid_proof: bool
    ringkasan_deteksi: str
    alasan: str | None = None
