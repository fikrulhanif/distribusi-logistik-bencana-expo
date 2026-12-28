from collections.abc import Iterable
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.orm import Session

from app.models.audit import LogMutasiStok
from app.models.base import utcnow
from app.models.master import BarangLogistik, StokPosko


class StockError(Exception):
    """Base domain error for stock operations."""


class InsufficientStockError(StockError):
    """Raised when a stock deduction would make stock negative."""


def _to_decimal(value: Decimal | int | float | str) -> Decimal:
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def lock_barang_rows(
    db: Session, barang_ids: Iterable[int]
) -> dict[int, BarangLogistik]:
    """Lock barang_logistik rows FOR UPDATE in ascending id order.

    Standard lock order: permintaan_posko -> pengiriman -> barang_logistik
    (id ASC). Callers must already have acquired locks for earlier tables
    if those tables are part of the transaction.
    """
    ids = sorted({int(barang_id) for barang_id in barang_ids})
    if not ids:
        return {}
    rows = db.scalars(
        select(BarangLogistik)
        .where(BarangLogistik.id.in_(ids))
        .order_by(BarangLogistik.id.asc())
        .with_for_update()
    ).all()
    return {row.id: row for row in rows}


def _record_mutation(
    db: Session,
    *,
    barang_id: int,
    tipe: str,
    qty: Decimal,
    referensi_tipe: str,
    referensi_id: int | None,
    user_id: int,
    catatan: str | None = None,
) -> LogMutasiStok:
    log = LogMutasiStok(
        barang_id=barang_id,
        tipe=tipe,
        qty=qty,
        referensi_tipe=referensi_tipe,
        referensi_id=referensi_id,
        catatan=catatan,
        user_id=user_id,
    )
    db.add(log)
    return log


def tambah_stok_masuk(
    db: Session,
    barang: BarangLogistik,
    qty: Decimal | int | float | str,
    *,
    referensi_id: int,
    user_id: int,
    catatan: str | None = None,
) -> LogMutasiStok:
    """Add donated stock to gudang and record a 'masuk' ledger row."""
    qty_dec = _to_decimal(qty)
    if qty_dec <= 0:
        raise StockError("Qty masuk harus lebih besar dari 0")
    barang.stok_gudang = _to_decimal(barang.stok_gudang) + qty_dec
    return _record_mutation(
        db,
        barang_id=barang.id,
        tipe="masuk",
        qty=qty_dec,
        referensi_tipe="transaksi_masuk",
        referensi_id=referensi_id,
        user_id=user_id,
        catatan=catatan,
    )


def sesuaikan_stok(
    db: Session,
    barang: BarangLogistik,
    delta_qty: Decimal | int | float | str,
    *,
    catatan: str,
    user_id: int,
) -> LogMutasiStok:
    """Apply an admin stock adjustment (positive or negative) + ledger."""
    delta = _to_decimal(delta_qty)
    if delta == 0:
        raise StockError("delta_qty tidak boleh 0")
    catatan_clean = (catatan or "").strip()
    if not catatan_clean:
        raise StockError("catatan wajib diisi")

    stok_baru = _to_decimal(barang.stok_gudang) + delta
    if stok_baru < 0:
        raise InsufficientStockError(
            "Stok gudang tidak mencukupi untuk penyesuaian negatif ini"
        )
    barang.stok_gudang = stok_baru
    return _record_mutation(
        db,
        barang_id=barang.id,
        tipe="penyesuaian",
        qty=delta,
        referensi_tipe="penyesuaian",
        referensi_id=None,
        user_id=user_id,
        catatan=catatan_clean,
    )


def potong_stok_pengiriman(
    db: Session,
    barang: BarangLogistik,
    qty: Decimal | int | float | str,
    *,
    pengiriman_id: int,
    user_id: int,
) -> LogMutasiStok:
    """Move qty from stok_gudang to stok_dalam_perjalanan (keluar_kirim)."""
    qty_dec = _to_decimal(qty)
    if qty_dec <= 0:
        raise StockError("Qty kirim harus lebih besar dari 0")
    if _to_decimal(barang.stok_gudang) < qty_dec:
        raise InsufficientStockError("Stok gudang tidak mencukupi")
    barang.stok_gudang = _to_decimal(barang.stok_gudang) - qty_dec
    barang.stok_dalam_perjalanan = (
        _to_decimal(barang.stok_dalam_perjalanan) + qty_dec
    )
    return _record_mutation(
        db,
        barang_id=barang.id,
        tipe="keluar_kirim",
        qty=qty_dec,
        referensi_tipe="pengiriman",
        referensi_id=pengiriman_id,
        user_id=user_id,
    )


def retur_stok_pengiriman(
    db: Session,
    barang: BarangLogistik,
    qty_kirim: Decimal | int | float | str,
    *,
    pengiriman_id: int,
    user_id: int,
) -> LogMutasiStok:
    """Return in-transit stock to gudang (retur)."""
    qty_dec = _to_decimal(qty_kirim)
    if qty_dec <= 0:
        raise StockError("Qty retur harus lebih besar dari 0")
    transit_baru = _to_decimal(barang.stok_dalam_perjalanan) - qty_dec
    if transit_baru < 0:
        raise StockError("Stok dalam perjalanan tidak konsisten")
    barang.stok_dalam_perjalanan = transit_baru
    barang.stok_gudang = _to_decimal(barang.stok_gudang) + qty_dec
    return _record_mutation(
        db,
        barang_id=barang.id,
        tipe="retur",
        qty=qty_dec,
        referensi_tipe="pengiriman",
        referensi_id=pengiriman_id,
        user_id=user_id,
    )


def tambah_stok_posko(
    db: Session,
    *,
    posko_id: int,
    barang_id: int,
    qty: Decimal | int | float | str,
) -> StokPosko:
    """Atomically increase (or create) stok_posko row using MySQL upsert.

    Avoids gap-lock/IntegrityError races under READ COMMITTED when two
    transactions touch a not-yet-existing (posko_id, barang_id) row.
    """
    qty_dec = _to_decimal(qty)
    if qty_dec < 0:
        raise StockError("Qty stok posko tidak boleh negatif")
    now = utcnow()
    stmt = mysql_insert(StokPosko).values(
        posko_id=posko_id,
        barang_id=barang_id,
        sisa_stok=qty_dec,
        updated_at=now,
    )
    stmt = stmt.on_duplicate_key_update(
        sisa_stok=StokPosko.sisa_stok + stmt.inserted.sisa_stok,
        updated_at=now,
    )
    db.execute(stmt)
    row = db.scalar(
        select(StokPosko)
        .where(StokPosko.posko_id == posko_id, StokPosko.barang_id == barang_id)
        .execution_options(populate_existing=True)
    )
    assert row is not None
    return row


def set_stok_posko(
    db: Session,
    *,
    posko_id: int,
    barang_id: int,
    sisa_stok: Decimal | int | float | str,
) -> StokPosko:
    """Atomically set (or create) stok_posko.sisa_stok using MySQL upsert."""
    qty_dec = _to_decimal(sisa_stok)
    if qty_dec < 0:
        raise StockError("sisa_stok tidak boleh negatif")
    now = utcnow()
    stmt = mysql_insert(StokPosko).values(
        posko_id=posko_id,
        barang_id=barang_id,
        sisa_stok=qty_dec,
        updated_at=now,
    )
    stmt = stmt.on_duplicate_key_update(
        sisa_stok=stmt.inserted.sisa_stok,
        updated_at=now,
    )
    db.execute(stmt)
    row = db.scalar(
        select(StokPosko)
        .where(StokPosko.posko_id == posko_id, StokPosko.barang_id == barang_id)
        .execution_options(populate_existing=True)
    )
    assert row is not None
    return row


def konfirmasi_stok_terima(
    db: Session,
    barang: BarangLogistik,
    *,
    posko_id: int,
    qty_kirim: Decimal | int | float | str,
    qty_diterima: Decimal | int | float | str,
    pengiriman_id: int,
    user_id: int,
    catatan_selisih: str | None = None,
) -> Decimal:
    """Finalize delivery stock: reduce transit, add usable qty to posko, log selisih."""
    qty_kirim_dec = _to_decimal(qty_kirim)
    qty_diterima_dec = _to_decimal(qty_diterima)
    if qty_kirim_dec <= 0:
        raise StockError("Qty kirim harus lebih besar dari 0")
    if qty_diterima_dec < 0 or qty_diterima_dec > qty_kirim_dec:
        raise StockError("qty_diterima harus di antara 0 dan qty_kirim")

    transit_baru = _to_decimal(barang.stok_dalam_perjalanan) - qty_kirim_dec
    if transit_baru < 0:
        raise StockError("Stok dalam perjalanan tidak konsisten")
    barang.stok_dalam_perjalanan = transit_baru

    if qty_diterima_dec > 0:
        tambah_stok_posko(
            db,
            posko_id=posko_id,
            barang_id=barang.id,
            qty=qty_diterima_dec,
        )

    selisih = qty_kirim_dec - qty_diterima_dec
    if selisih > 0:
        _record_mutation(
            db,
            barang_id=barang.id,
            tipe="selisih",
            qty=selisih,
            referensi_tipe="pengiriman",
            referensi_id=pengiriman_id,
            user_id=user_id,
            catatan=catatan_selisih,
        )
    return selisih
