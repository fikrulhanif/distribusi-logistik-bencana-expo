from datetime import date
from typing import Any

from pydantic import BaseModel

from app.schemas.common import UtcDatetime


# ---------------------------------------------------------------------------
# Laporan Stok Realtime
# ---------------------------------------------------------------------------
class StokRealtimeItemOut(BaseModel):
    barang_id: int
    nama_barang: str
    kategori_id: int
    nama_kategori: str
    satuan_dasar: str
    stok_gudang: float
    stok_dalam_perjalanan: float
    total_stok: float
    min_stok_alert: float
    is_stok_menipis: bool


class StokRealtimeRingkasanOut(BaseModel):
    total_item: int
    jumlah_item_menipis: int


class StokRealtimeOut(BaseModel):
    generated_at: UtcDatetime
    ringkasan: StokRealtimeRingkasanOut
    items: list[StokRealtimeItemOut]


# ---------------------------------------------------------------------------
# Laporan Mutasi Stok
# ---------------------------------------------------------------------------
class MutasiStokOut(BaseModel):
    id: int
    barang_id: int
    nama_barang: str
    satuan_dasar: str
    tipe: str
    qty: float
    referensi_tipe: str
    referensi_id: int | None
    catatan: str | None
    user_id: int
    nama_user: str
    created_at: UtcDatetime


# ---------------------------------------------------------------------------
# Laporan Pemenuhan Posko
# ---------------------------------------------------------------------------
class PemenuhanBarangOut(BaseModel):
    barang_id: int
    nama_barang: str
    satuan_dasar: str
    total_qty_minta: float
    total_qty_diterima: float
    rasio_persen: float


class PemenuhanPoskoOut(BaseModel):
    posko_id: int
    nama_posko: str
    jumlah_permintaan: int
    rasio_pemenuhan_persen: float
    rincian_barang: list[PemenuhanBarangOut]


# ---------------------------------------------------------------------------
# Laporan Distribusi
# ---------------------------------------------------------------------------
class DistribusiRingkasanOut(BaseModel):
    total_pengiriman: int
    dalam_perjalanan: int
    terkirim_utuh: int
    terkirim_sebagian: int
    gagal_retur: int
    jumlah_dilaporkan_gagal: int


class DistribusiBarangOut(BaseModel):
    barang_id: int
    nama_barang: str
    satuan_dasar: str
    total_qty_kirim: float
    total_qty_diterima: float
    total_selisih: float
    total_qty_dalam_perjalanan: float
    total_qty_retur: float


class DistribusiItemOut(BaseModel):
    barang_id: int
    nama_barang: str
    satuan_dasar: str
    qty_kirim: float
    qty_diterima: float | None
    kondisi: str


class DistribusiPengirimanOut(BaseModel):
    id: int
    kode_trx: str | None
    posko_id: int
    nama_posko: str
    relawan_id: int
    nama_relawan: str
    status: str
    tgl_kirim: UtcDatetime
    tgl_tiba: UtcDatetime | None
    tgl_retur: UtcDatetime | None
    dilaporkan_gagal_at: UtcDatetime | None
    alasan_retur: str | None
    metode_verifikasi: str | None
    items: list[DistribusiItemOut]


class DistribusiOut(BaseModel):
    start_date: date | None
    end_date: date | None
    ringkasan: DistribusiRingkasanOut
    rincian_barang: list[DistribusiBarangOut]
    daftar_pengiriman: list[DistribusiPengirimanOut]


# ---------------------------------------------------------------------------
# Laporan Evaluasi DSS
# ---------------------------------------------------------------------------
class EvaluasiDssPoskoOut(BaseModel):
    posko_id: int
    nama_posko: str
    total_keputusan: int
    jumlah_diikuti: int
    jumlah_override: int
    persentase_override: float


class EvaluasiDssRiwayatOut(BaseModel):
    id: int
    pengiriman_id: int | None
    kode_trx: str | None
    posko_id: int
    nama_posko: str
    skor_urgensi: float
    rincian_bobot_json: dict[str, Any]
    rekomendasi_json: dict[str, Any]
    is_override: bool
    alasan_override: str | None
    created_at: UtcDatetime


class EvaluasiDssOut(BaseModel):
    total_keputusan: int
    jumlah_diikuti: int
    jumlah_override: int
    persentase_diikuti: float
    persentase_override: float
    rincian_per_posko: list[EvaluasiDssPoskoOut]
    riwayat: list[EvaluasiDssRiwayatOut]
