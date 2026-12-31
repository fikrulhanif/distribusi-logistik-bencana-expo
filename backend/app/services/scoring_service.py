from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
import math
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.master import BarangLogistik, Posko, StokPosko
from app.models.transaksi import DetailPengiriman, Pengiriman
from app.schemas.common import ensure_utc

BOBOT_OKUPANSI = Decimal("0.30")
BOBOT_DEFISIT = Decimal("0.40")
BOBOT_JEDA = Decimal("0.30")
TARGET_BUFFER_HARI = Decimal("3")
MAX_HARI_JEDA = Decimal("7")
EARTH_RADIUS_KM = 6371.0
EARTH_RADIUS_METERS = 6371000.0
WIB = ZoneInfo("Asia/Jakarta")

_TWO_PLACES = Decimal("0.01")
_HUNDRED = Decimal("100")
_ZERO = Decimal("0")
_ONE = Decimal("1")
_DELIVERED_STATUSES = ("terkirim_utuh", "terkirim_sebagian")


@dataclass(frozen=True)
class PoskoScoreResult:
    posko_id: int
    skor_prioritas: float
    status_urgensi: str
    tgl_kirim_terakhir: datetime | None
    rincian_bobot: dict[str, float | int | None]
    jarak_km: float | None = None
    has_deficit: bool = False
    rincian_defisit: list[dict[str, float | int | str | None]] = field(
        default_factory=list
    )


def _round2(value: Decimal) -> Decimal:
    return value.quantize(_TWO_PLACES, rounding=ROUND_HALF_UP)


def _to_decimal(value: Decimal | int | float | str) -> Decimal:
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def classify_urgency(skor_prioritas: Decimal | float) -> str:
    """Map rounded priority score (0.00-100.00) to urgency status."""
    score = _round2(_to_decimal(skor_prioritas))
    if score >= Decimal("70.00"):
        return "sangat_mendesak"
    if score >= Decimal("40.00"):
        return "siaga"
    return "aman"


def haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance between two coordinates in meters."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)

    a = (
        math.sin(d_phi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    )
    a = min(1.0, max(0.0, a))
    c = 2 * math.asin(math.sqrt(a))
    return EARTH_RADIUS_METERS * c


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance between two coordinates in km (rounded to 2 decimals)."""
    return round(haversine_meters(lat1, lng1, lat2, lng2) / 1000, 2)


def _compute_s_okupansi(jml_pengungsi: int, kapasitas_jiwa: int) -> Decimal:
    if jml_pengungsi <= 0 or kapasitas_jiwa <= 0:
        return _ZERO
    ratio = (Decimal(jml_pengungsi) / Decimal(kapasitas_jiwa)) * _HUNDRED
    return min(_HUNDRED, ratio)


def _compute_s_jeda(
    jml_pengungsi: int,
    tgl_kirim_terakhir: datetime | None,
    now_utc: datetime,
) -> tuple[Decimal, int | None]:
    if jml_pengungsi <= 0:
        return _ZERO, None
    if tgl_kirim_terakhir is None:
        return _HUNDRED, None

    today_wib = now_utc.astimezone(WIB).date()
    last_wib = ensure_utc(tgl_kirim_terakhir).astimezone(WIB).date()
    hari_jeda = max(0, (today_wib - last_wib).days)
    score = min(_HUNDRED, (Decimal(hari_jeda) / MAX_HARI_JEDA) * _HUNDRED)
    return score, hari_jeda


def _compute_s_defisit(
    jml_pengungsi: int,
    pokok_items: Sequence[BarangLogistik],
    stok_by_barang: dict[int, Decimal],
    transit_by_barang: dict[int, Decimal],
) -> tuple[Decimal, bool, list[dict[str, float | int | str | None]]]:
    if jml_pengungsi <= 0 or not pokok_items:
        return _ZERO, False, []

    pengungsi = Decimal(jml_pengungsi)
    deficits: list[Decimal] = []
    rincian: list[dict[str, float | int | str | None]] = []
    has_deficit = False

    for barang in pokok_items:
        multiplier = (
            TARGET_BUFFER_HARI if barang.jenis_kebutuhan == "harian" else _ONE
        )
        target = _to_decimal(barang.kebutuhan_per_orang) * pengungsi * multiplier
        if target <= 0:
            continue
        tersedia = stok_by_barang.get(barang.id, _ZERO) + transit_by_barang.get(
            barang.id, _ZERO
        )
        deficit_ratio = max(_ZERO, _ONE - (tersedia / target))
        if deficit_ratio > 0:
            has_deficit = True
        persen_defisit = deficit_ratio * _HUNDRED
        deficits.append(persen_defisit)
        rincian.append(
            {
                "barang_id": barang.id,
                "nama_barang": barang.nama_barang,
                "satuan_dasar": barang.satuan_dasar,
                "jenis_kebutuhan": barang.jenis_kebutuhan,
                "target": float(_round2(target)),
                "tersedia": float(_round2(tersedia)),
                "defisit_persen": float(_round2(persen_defisit)),
            }
        )

    if not deficits:
        return _ZERO, False, rincian
    return (
        sum(deficits, _ZERO) / Decimal(len(deficits)),
        has_deficit,
        rincian,
    )


def calculate_posko_scores(
    db: Session,
    poskos: Sequence[Posko],
    *,
    origin_lat: float | None = None,
    origin_lng: float | None = None,
    now: datetime | None = None,
) -> dict[int, PoskoScoreResult]:
    """Compute SAW priority scores on-read for a batch of poskos (max 4 SQL queries)."""
    if not poskos:
        return {}

    now_utc = ensure_utc(now) if now is not None else datetime.now(timezone.utc)
    posko_ids = [posko.id for posko in poskos]
    has_origin = origin_lat is not None and origin_lng is not None

    # 1. Qualifying staple items (active, is_pokok, kebutuhan_per_orang > 0).
    pokok_items = list(
        db.scalars(
            select(BarangLogistik)
            .where(
                BarangLogistik.is_active.is_(True),
                BarangLogistik.is_pokok.is_(True),
                BarangLogistik.kebutuhan_per_orang.is_not(None),
                BarangLogistik.kebutuhan_per_orang > 0,
                BarangLogistik.jenis_kebutuhan.is_not(None),
            )
            .order_by(BarangLogistik.id.asc())
        ).all()
    )
    pokok_ids = [item.id for item in pokok_items]

    # 2. Current reported stock per (posko_id, barang_id).
    stok_map: dict[int, dict[int, Decimal]] = {}
    if pokok_ids:
        stok_rows = db.execute(
            select(
                StokPosko.posko_id,
                StokPosko.barang_id,
                StokPosko.sisa_stok,
            ).where(
                StokPosko.posko_id.in_(posko_ids),
                StokPosko.barang_id.in_(pokok_ids),
            )
        ).all()
        for posko_id, barang_id, sisa_stok in stok_rows:
            stok_map.setdefault(posko_id, {})[barang_id] = _to_decimal(sisa_stok)

    # 3. In-transit qty_kirim per (posko_id, barang_id) for status='dalam_perjalanan'.
    transit_map: dict[int, dict[int, Decimal]] = {}
    if pokok_ids:
        transit_rows = db.execute(
            select(
                Pengiriman.posko_id,
                DetailPengiriman.barang_id,
                func.coalesce(func.sum(DetailPengiriman.qty_kirim), 0),
            )
            .join(
                DetailPengiriman,
                DetailPengiriman.pengiriman_id == Pengiriman.id,
            )
            .where(
                Pengiriman.posko_id.in_(posko_ids),
                Pengiriman.status == "dalam_perjalanan",
                DetailPengiriman.barang_id.in_(pokok_ids),
            )
            .group_by(Pengiriman.posko_id, DetailPengiriman.barang_id)
        ).all()
        for posko_id, barang_id, total_transit in transit_rows:
            transit_map.setdefault(posko_id, {})[barang_id] = _to_decimal(
                total_transit
            )

    # 4. Last successful delivery timestamp per posko_id (retur ignored).
    last_delivery_rows = db.execute(
        select(
            Pengiriman.posko_id,
            func.max(Pengiriman.tgl_tiba),
        )
        .where(
            Pengiriman.posko_id.in_(posko_ids),
            Pengiriman.status.in_(_DELIVERED_STATUSES),
            Pengiriman.tgl_tiba.is_not(None),
        )
        .group_by(Pengiriman.posko_id)
    ).all()
    last_delivery_map: dict[int, datetime] = {
        posko_id: ensure_utc(tgl_tiba)
        for posko_id, tgl_tiba in last_delivery_rows
        if tgl_tiba is not None
    }

    results: dict[int, PoskoScoreResult] = {}
    for posko in poskos:
        s_okupansi = _compute_s_okupansi(
            posko.jml_pengungsi, posko.kapasitas_jiwa
        )
        s_defisit, has_deficit, rincian_defisit = _compute_s_defisit(
            posko.jml_pengungsi,
            pokok_items,
            stok_map.get(posko.id, {}),
            transit_map.get(posko.id, {}),
        )
        tgl_terakhir = last_delivery_map.get(posko.id)
        s_jeda, hari_jeda = _compute_s_jeda(
            posko.jml_pengungsi, tgl_terakhir, now_utc
        )

        kontribusi_okupansi = BOBOT_OKUPANSI * s_okupansi
        kontribusi_defisit = BOBOT_DEFISIT * s_defisit
        kontribusi_jeda = BOBOT_JEDA * s_jeda
        skor_dec = _round2(
            kontribusi_okupansi + kontribusi_defisit + kontribusi_jeda
        )
        status_urgensi = classify_urgency(skor_dec)

        jarak_km = (
            haversine_km(
                origin_lat,
                origin_lng,
                float(posko.lat),
                float(posko.lng),
            )
            if has_origin
            else None
        )

        results[posko.id] = PoskoScoreResult(
            posko_id=posko.id,
            skor_prioritas=float(skor_dec),
            status_urgensi=status_urgensi,
            tgl_kirim_terakhir=tgl_terakhir,
            jarak_km=jarak_km,
            has_deficit=has_deficit,
            rincian_defisit=rincian_defisit,
            rincian_bobot={
                "s_okupansi": float(_round2(s_okupansi)),
                "s_defisit": float(_round2(s_defisit)),
                "s_jeda": float(_round2(s_jeda)),
                "bobot_okupansi": float(BOBOT_OKUPANSI),
                "bobot_defisit": float(BOBOT_DEFISIT),
                "bobot_jeda": float(BOBOT_JEDA),
                "kontribusi_okupansi": float(_round2(kontribusi_okupansi)),
                "kontribusi_defisit": float(_round2(kontribusi_defisit)),
                "kontribusi_jeda": float(_round2(kontribusi_jeda)),
                "hari_jeda": hari_jeda,
            },
        )

    return results


def calculate_single_posko_score(
    db: Session,
    posko: Posko,
    *,
    origin_lat: float | None = None,
    origin_lng: float | None = None,
    now: datetime | None = None,
) -> PoskoScoreResult:
    """Compute SAW priority score on-read for a single posko."""
    return calculate_posko_scores(
        db,
        [posko],
        origin_lat=origin_lat,
        origin_lng=origin_lng,
        now=now,
    )[posko.id]


def rank_posko_scores(
    db: Session,
    poskos: Sequence[Posko] | None = None,
    *,
    origin_lat: float | None = None,
    origin_lng: float | None = None,
    now: datetime | None = None,
) -> list[tuple[Posko, PoskoScoreResult]]:
    """Return active poskos (or provided list) sorted by skor_prioritas DESC."""
    if poskos is None:
        posko_list = list(
            db.scalars(
                select(Posko)
                .where(Posko.is_active.is_(True))
                .order_by(Posko.id.asc())
            ).all()
        )
    else:
        posko_list = list(poskos)

    scores = calculate_posko_scores(
        db,
        posko_list,
        origin_lat=origin_lat,
        origin_lng=origin_lng,
        now=now,
    )
    paired = [(posko, scores[posko.id]) for posko in posko_list]
    paired.sort(
        key=lambda item: (
            -item[1].skor_prioritas,
            item[1].jarak_km if item[1].jarak_km is not None else float("inf"),
            item[0].id,
        )
    )
    return paired
