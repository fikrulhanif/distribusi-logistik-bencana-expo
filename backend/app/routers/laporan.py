from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import require_admin
from app.models.audit import AiAllocationLog, LogMutasiStok
from app.models.master import BarangLogistik, KategoriBarang, Posko, User
from app.models.transaksi import (
    DetailPengiriman,
    DetailPermintaanPosko,
    Pengiriman,
    PermintaanPosko,
)
from app.schemas.laporan import (
    DistribusiBarangOut,
    DistribusiItemOut,
    DistribusiOut,
    DistribusiPengirimanOut,
    DistribusiRingkasanOut,
    EvaluasiDssOut,
    EvaluasiDssPoskoOut,
    EvaluasiDssRiwayatOut,
    MutasiStokOut,
    PemenuhanBarangOut,
    PemenuhanPoskoOut,
    StokRealtimeItemOut,
    StokRealtimeOut,
    StokRealtimeRingkasanOut,
)

WIB = ZoneInfo("Asia/Jakarta")
_TWO_PLACES = Decimal("0.01")
_HUNDRED = Decimal("100")
_ZERO = Decimal("0")

_STATUS_PERMINTAAN_TERLAYANI = (
    "disetujui",
    "diproses_sebagian",
    "selesai",
)
_STATUS_PENGIRIMAN_TERKIRIM = ("terkirim_utuh", "terkirim_sebagian")

router = APIRouter(prefix="/laporan", tags=["Laporan"])


def _to_decimal(value: Decimal | int | float | str | None) -> Decimal:
    if value is None:
        return _ZERO
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def _round2(value: Decimal) -> Decimal:
    return value.quantize(_TWO_PLACES, rounding=ROUND_HALF_UP)


def _to_float(value: Decimal | int | float | None) -> float:
    return float(_to_decimal(value))


def _percentage(part: int, total: int) -> float:
    if total <= 0:
        return 0.0
    return float(_round2(Decimal(part) / Decimal(total) * _HUNDRED))


def _wib_date_bounds(
    start_date: date | None, end_date: date | None
) -> tuple[datetime | None, datetime | None]:
    """Convert inclusive WIB date range to UTC naive [start, end_exclusive)."""
    if start_date is not None and end_date is not None and start_date > end_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="start_date tidak boleh setelah end_date",
        )

    start_utc: datetime | None = None
    end_exclusive_utc: datetime | None = None

    if start_date is not None:
        start_local = datetime.combine(start_date, time.min, tzinfo=WIB)
        start_utc = (
            start_local.astimezone(timezone.utc).replace(tzinfo=None)
        )
    if end_date is not None:
        end_local = datetime.combine(
            end_date + timedelta(days=1), time.min, tzinfo=WIB
        )
        end_exclusive_utc = (
            end_local.astimezone(timezone.utc).replace(tzinfo=None)
        )
    return start_utc, end_exclusive_utc


@router.get("/stok-realtime", response_model=StokRealtimeOut)
def laporan_stok_realtime(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> StokRealtimeOut:
    rows = db.execute(
        select(BarangLogistik, KategoriBarang)
        .join(KategoriBarang, KategoriBarang.id == BarangLogistik.kategori_id)
        .where(BarangLogistik.is_active.is_(True))
        .order_by(
            KategoriBarang.nama_kategori.asc(),
            BarangLogistik.nama_barang.asc(),
            BarangLogistik.id.asc(),
        )
    ).all()

    items: list[StokRealtimeItemOut] = []
    jumlah_menipis = 0
    for barang, kategori in rows:
        stok_gudang = _to_decimal(barang.stok_gudang)
        stok_transit = _to_decimal(barang.stok_dalam_perjalanan)
        min_alert = _to_decimal(barang.min_stok_alert)
        menipis = stok_gudang <= min_alert
        if menipis:
            jumlah_menipis += 1
        items.append(
            StokRealtimeItemOut(
                barang_id=barang.id,
                nama_barang=barang.nama_barang,
                kategori_id=kategori.id,
                nama_kategori=kategori.nama_kategori,
                satuan_dasar=barang.satuan_dasar,
                stok_gudang=_to_float(stok_gudang),
                stok_dalam_perjalanan=_to_float(stok_transit),
                total_stok=_to_float(stok_gudang + stok_transit),
                min_stok_alert=_to_float(min_alert),
                is_stok_menipis=menipis,
            )
        )

    return StokRealtimeOut(
        generated_at=datetime.now(timezone.utc),
        ringkasan=StokRealtimeRingkasanOut(
            total_item=len(items),
            jumlah_item_menipis=jumlah_menipis,
        ),
        items=items,
    )


@router.get("/mutasi-stok", response_model=list[MutasiStokOut])
def laporan_mutasi_stok(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
    barang_id: Annotated[int | None, Query(gt=0)] = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> list[MutasiStokOut]:
    start_utc, end_exclusive_utc = _wib_date_bounds(start_date, end_date)

    stmt = (
        select(LogMutasiStok, BarangLogistik, User)
        .join(BarangLogistik, BarangLogistik.id == LogMutasiStok.barang_id)
        .join(User, User.id == LogMutasiStok.user_id)
    )
    if barang_id is not None:
        stmt = stmt.where(LogMutasiStok.barang_id == barang_id)
    if start_utc is not None:
        stmt = stmt.where(LogMutasiStok.created_at >= start_utc)
    if end_exclusive_utc is not None:
        stmt = stmt.where(LogMutasiStok.created_at < end_exclusive_utc)

    rows = db.execute(
        stmt.order_by(
            LogMutasiStok.created_at.desc(), LogMutasiStok.id.desc()
        )
    ).all()

    return [
        MutasiStokOut(
            id=log.id,
            barang_id=barang.id,
            nama_barang=barang.nama_barang,
            satuan_dasar=barang.satuan_dasar,
            tipe=log.tipe,
            qty=_to_float(log.qty),
            referensi_tipe=log.referensi_tipe,
            referensi_id=log.referensi_id,
            catatan=log.catatan,
            user_id=user.id,
            nama_user=user.nama,
            created_at=log.created_at,
        )
        for log, barang, user in rows
    ]


@router.get("/pemenuhan-posko", response_model=list[PemenuhanPoskoOut])
def laporan_pemenuhan_posko(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> list[PemenuhanPoskoOut]:
    poskos = list(
        db.scalars(
            select(Posko)
            .where(Posko.is_active.is_(True))
            .order_by(Posko.id.asc())
        ).all()
    )
    if not poskos:
        return []

    posko_ids = [posko.id for posko in poskos]

    minta_rows = db.execute(
        select(
            PermintaanPosko.posko_id,
            DetailPermintaanPosko.barang_id,
            BarangLogistik.nama_barang,
            BarangLogistik.satuan_dasar,
            func.sum(DetailPermintaanPosko.qty_minta),
        )
        .join(
            DetailPermintaanPosko,
            DetailPermintaanPosko.permintaan_id == PermintaanPosko.id,
        )
        .join(
            BarangLogistik,
            BarangLogistik.id == DetailPermintaanPosko.barang_id,
        )
        .where(
            PermintaanPosko.posko_id.in_(posko_ids),
            PermintaanPosko.status.in_(_STATUS_PERMINTAAN_TERLAYANI),
        )
        .group_by(
            PermintaanPosko.posko_id,
            DetailPermintaanPosko.barang_id,
            BarangLogistik.nama_barang,
            BarangLogistik.satuan_dasar,
        )
        .order_by(
            PermintaanPosko.posko_id.asc(),
            DetailPermintaanPosko.barang_id.asc(),
        )
    ).all()

    delivered_rows = db.execute(
        select(
            PermintaanPosko.posko_id,
            DetailPengiriman.barang_id,
            func.coalesce(func.sum(DetailPengiriman.qty_diterima), 0),
        )
        .join(
            Pengiriman,
            Pengiriman.permintaan_id == PermintaanPosko.id,
        )
        .join(
            DetailPengiriman,
            DetailPengiriman.pengiriman_id == Pengiriman.id,
        )
        .where(
            PermintaanPosko.posko_id.in_(posko_ids),
            PermintaanPosko.status.in_(_STATUS_PERMINTAAN_TERLAYANI),
            Pengiriman.status.in_(_STATUS_PENGIRIMAN_TERKIRIM),
            DetailPengiriman.qty_diterima.is_not(None),
        )
        .group_by(
            PermintaanPosko.posko_id,
            DetailPengiriman.barang_id,
        )
    ).all()
    delivered_map = {
        (posko_id, barang_id): _to_decimal(total)
        for posko_id, barang_id, total in delivered_rows
    }

    request_count_rows = db.execute(
        select(
            PermintaanPosko.posko_id,
            func.count(PermintaanPosko.id),
        )
        .where(
            PermintaanPosko.posko_id.in_(posko_ids),
            PermintaanPosko.status.in_(_STATUS_PERMINTAAN_TERLAYANI),
        )
        .group_by(PermintaanPosko.posko_id)
    ).all()
    request_count_map = {
        posko_id: int(count) for posko_id, count in request_count_rows
    }

    items_by_posko: dict[int, list[tuple[int, str, str, Decimal]]] = {
        posko_id: [] for posko_id in posko_ids
    }
    for posko_id, barang_id, nama_barang, satuan_dasar, total_minta in minta_rows:
        items_by_posko[posko_id].append(
            (
                barang_id,
                nama_barang,
                satuan_dasar,
                _to_decimal(total_minta),
            )
        )

    results: list[PemenuhanPoskoOut] = []
    for posko in poskos:
        rincian: list[PemenuhanBarangOut] = []
        ratios: list[Decimal] = []
        for barang_id, nama_barang, satuan_dasar, total_minta in items_by_posko[posko.id]:
            total_diterima = delivered_map.get(
                (posko.id, barang_id), _ZERO
            )
            if total_minta > 0:
                ratio = min(
                    _HUNDRED,
                    (total_diterima / total_minta) * _HUNDRED,
                )
            else:
                ratio = _ZERO
            ratio_rounded = _round2(ratio)
            ratios.append(ratio_rounded)
            rincian.append(
                PemenuhanBarangOut(
                    barang_id=barang_id,
                    nama_barang=nama_barang,
                    satuan_dasar=satuan_dasar,
                    total_qty_minta=_to_float(total_minta),
                    total_qty_diterima=_to_float(total_diterima),
                    rasio_persen=float(ratio_rounded),
                )
            )

        if ratios:
            rata_rata = _round2(
                sum(ratios, _ZERO) / Decimal(len(ratios))
            )
        else:
            rata_rata = _ZERO

        results.append(
            PemenuhanPoskoOut(
                posko_id=posko.id,
                nama_posko=posko.nama_posko,
                jumlah_permintaan=request_count_map.get(posko.id, 0),
                rasio_pemenuhan_persen=float(rata_rata),
                rincian_barang=rincian,
            )
        )

    results.sort(
        key=lambda item: (-item.rasio_pemenuhan_persen, item.posko_id)
    )
    return results


@router.get("/distribusi", response_model=DistribusiOut)
def laporan_distribusi(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
    start_date: date | None = None,
    end_date: date | None = None,
) -> DistribusiOut:
    start_utc, end_exclusive_utc = _wib_date_bounds(start_date, end_date)

    stmt = select(Pengiriman)
    if start_utc is not None:
        stmt = stmt.where(Pengiriman.tgl_kirim >= start_utc)
    if end_exclusive_utc is not None:
        stmt = stmt.where(Pengiriman.tgl_kirim < end_exclusive_utc)

    pengiriman_list = list(
        db.scalars(
            stmt.order_by(
                Pengiriman.tgl_kirim.desc(), Pengiriman.id.desc()
            )
        ).all()
    )

    ringkasan = DistribusiRingkasanOut(
        total_pengiriman=len(pengiriman_list),
        dalam_perjalanan=sum(
            1 for p in pengiriman_list if p.status == "dalam_perjalanan"
        ),
        terkirim_utuh=sum(
            1 for p in pengiriman_list if p.status == "terkirim_utuh"
        ),
        terkirim_sebagian=sum(
            1 for p in pengiriman_list if p.status == "terkirim_sebagian"
        ),
        gagal_retur=sum(
            1 for p in pengiriman_list if p.status == "gagal_retur"
        ),
        jumlah_dilaporkan_gagal=sum(
            1 for p in pengiriman_list if p.dilaporkan_gagal_at is not None
        ),
    )

    if not pengiriman_list:
        return DistribusiOut(
            start_date=start_date,
            end_date=end_date,
            ringkasan=ringkasan,
            rincian_barang=[],
            daftar_pengiriman=[],
        )

    pengiriman_ids = [p.id for p in pengiriman_list]
    posko_ids = {p.posko_id for p in pengiriman_list}
    posko_rows = db.execute(
        select(Posko.id, Posko.nama_posko).where(Posko.id.in_(posko_ids))
    ).all()
    nama_posko_map = dict(posko_rows)

    relawan_ids = {p.relawan_id for p in pengiriman_list}
    relawan_rows = db.execute(
        select(User.id, User.nama).where(User.id.in_(relawan_ids))
    ).all()
    nama_relawan_map = dict(relawan_rows)

    detail_rows = db.execute(
        select(DetailPengiriman, BarangLogistik)
        .join(
            BarangLogistik,
            BarangLogistik.id == DetailPengiriman.barang_id,
        )
        .where(DetailPengiriman.pengiriman_id.in_(pengiriman_ids))
        .order_by(
            DetailPengiriman.pengiriman_id.asc(),
            DetailPengiriman.barang_id.asc(),
        )
    ).all()

    status_by_pengiriman_id = {
        p.id: p.status for p in pengiriman_list
    }
    items_map: dict[int, list[DistribusiItemOut]] = {
        pengiriman_id: [] for pengiriman_id in pengiriman_ids
    }
    barang_agg: dict[int, dict] = {}
    for detail, barang in detail_rows:
        qty_kirim = _to_decimal(detail.qty_kirim)
        qty_diterima = (
            _to_decimal(detail.qty_diterima)
            if detail.qty_diterima is not None
            else None
        )
        items_map[detail.pengiriman_id].append(
            DistribusiItemOut(
                barang_id=barang.id,
                nama_barang=barang.nama_barang,
                satuan_dasar=barang.satuan_dasar,
                qty_kirim=_to_float(qty_kirim),
                qty_diterima=(
                    _to_float(qty_diterima)
                    if qty_diterima is not None
                    else None
                ),
                kondisi=detail.kondisi,
            )
        )
        agg = barang_agg.setdefault(
            barang.id,
            {
                "barang": barang,
                "total_kirim": _ZERO,
                "total_diterima": _ZERO,
                "total_selisih": _ZERO,
                "total_dalam_perjalanan": _ZERO,
                "total_retur": _ZERO,
            },
        )
        agg["total_kirim"] = agg["total_kirim"] + qty_kirim
        if qty_diterima is not None:
            agg["total_diterima"] = agg["total_diterima"] + qty_diterima
            agg["total_selisih"] = (
                agg["total_selisih"] + (qty_kirim - qty_diterima)
            )
        pengiriman_status = status_by_pengiriman_id.get(
            detail.pengiriman_id
        )
        if pengiriman_status == "dalam_perjalanan":
            agg["total_dalam_perjalanan"] = (
                agg["total_dalam_perjalanan"] + qty_kirim
            )
        elif pengiriman_status == "gagal_retur":
            agg["total_retur"] = agg["total_retur"] + qty_kirim

    rincian_barang = [
        DistribusiBarangOut(
            barang_id=agg["barang"].id,
            nama_barang=agg["barang"].nama_barang,
            satuan_dasar=agg["barang"].satuan_dasar,
            total_qty_kirim=_to_float(agg["total_kirim"]),
            total_qty_diterima=_to_float(agg["total_diterima"]),
            total_selisih=_to_float(agg["total_selisih"]),
            total_qty_dalam_perjalanan=_to_float(
                agg["total_dalam_perjalanan"]
            ),
            total_qty_retur=_to_float(agg["total_retur"]),
        )
        for _, agg in sorted(barang_agg.items(), key=lambda pair: pair[0])
    ]

    daftar_pengiriman = [
        DistribusiPengirimanOut(
            id=p.id,
            kode_trx=p.kode_trx,
            posko_id=p.posko_id,
            nama_posko=nama_posko_map.get(p.posko_id, ""),
            relawan_id=p.relawan_id,
            nama_relawan=nama_relawan_map.get(p.relawan_id, ""),
            status=p.status,
            tgl_kirim=p.tgl_kirim,
            tgl_tiba=p.tgl_tiba,
            tgl_retur=p.tgl_retur,
            dilaporkan_gagal_at=p.dilaporkan_gagal_at,
            alasan_retur=p.alasan_retur,
            metode_verifikasi=p.metode_verifikasi,
            items=items_map[p.id],
        )
        for p in pengiriman_list
    ]

    return DistribusiOut(
        start_date=start_date,
        end_date=end_date,
        ringkasan=ringkasan,
        rincian_barang=rincian_barang,
        daftar_pengiriman=daftar_pengiriman,
    )


@router.get("/evaluasi-dss", response_model=EvaluasiDssOut)
def laporan_evaluasi_dss(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
    start_date: date | None = None,
    end_date: date | None = None,
    limit: Annotated[int | None, Query(ge=1, le=500)] = None,
) -> EvaluasiDssOut:
    start_utc, end_exclusive_utc = _wib_date_bounds(start_date, end_date)

    stmt = (
        select(AiAllocationLog, Posko.nama_posko, Pengiriman.kode_trx)
        .join(Posko, Posko.id == AiAllocationLog.posko_id)
        .outerjoin(
            Pengiriman,
            Pengiriman.id == AiAllocationLog.pengiriman_id,
        )
    )
    if start_utc is not None:
        stmt = stmt.where(AiAllocationLog.created_at >= start_utc)
    if end_exclusive_utc is not None:
        stmt = stmt.where(AiAllocationLog.created_at < end_exclusive_utc)

    rows = db.execute(
        stmt.order_by(
            AiAllocationLog.created_at.desc(),
            AiAllocationLog.id.desc(),
        )
    ).all()

    total = len(rows)
    jumlah_override = sum(1 for row in rows if row[0].is_override)
    jumlah_diikuti = total - jumlah_override

    per_posko: dict[int, dict] = {}
    for log, nama_posko, _kode_trx in rows:
        entry = per_posko.setdefault(
            log.posko_id,
            {
                "nama_posko": nama_posko,
                "total": 0,
                "override": 0,
            },
        )
        entry["total"] += 1
        if log.is_override:
            entry["override"] += 1

    rincian_per_posko = [
        EvaluasiDssPoskoOut(
            posko_id=posko_id,
            nama_posko=entry["nama_posko"],
            total_keputusan=entry["total"],
            jumlah_diikuti=entry["total"] - entry["override"],
            jumlah_override=entry["override"],
            persentase_override=_percentage(
                entry["override"], entry["total"]
            ),
        )
        for posko_id, entry in per_posko.items()
    ]
    rincian_per_posko.sort(
        key=lambda item: (
            -item.total_keputusan,
            -item.jumlah_override,
            item.posko_id,
        )
    )

    riwayat_rows = rows[:limit] if limit is not None else rows
    riwayat = [
        EvaluasiDssRiwayatOut(
            id=log.id,
            pengiriman_id=log.pengiriman_id,
            kode_trx=kode_trx,
            posko_id=log.posko_id,
            nama_posko=nama_posko,
            skor_urgensi=_to_float(log.skor_urgensi),
            rincian_bobot_json=dict(log.rincian_bobot_json or {}),
            rekomendasi_json=dict(log.rekomendasi_json or {}),
            is_override=bool(log.is_override),
            alasan_override=log.alasan_override,
            created_at=log.created_at,
        )
        for log, nama_posko, kode_trx in riwayat_rows
    ]

    return EvaluasiDssOut(
        total_keputusan=total,
        jumlah_diikuti=jumlah_diikuti,
        jumlah_override=jumlah_override,
        persentase_diikuti=_percentage(jumlah_diikuti, total),
        persentase_override=_percentage(jumlah_override, total),
        rincian_per_posko=rincian_per_posko,
        riwayat=riwayat,
    )
