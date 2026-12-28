from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal
import threading

import pytest
from sqlalchemy import func, select

from app.core.security import hash_password
from app.models.master import BarangLogistik, Posko, StokPosko, User
from app.models.transaksi import (
    DetailKondisiPosko,
    DetailPengiriman,
    LogKondisiPosko,
    Pengiriman,
)
from app.services.scoring_service import (
    calculate_posko_scores,
    calculate_single_posko_score,
    classify_urgency,
    haversine_km,
)
from app.services.stock_service import set_stok_posko, tambah_stok_posko

API = "/api/v1"


def _login(client, email: str) -> dict[str, str]:
    response = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": "secret"},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _create_pengiriman(
    db,
    *,
    admin_id: int,
    relawan_id: int,
    posko_id: int,
    status: str,
    tgl_tiba: datetime | None,
    items: list[tuple[int, Decimal]],
    suffix: str,
) -> Pengiriman:
    pengiriman = Pengiriman(
        client_request_id=f"req-{suffix}",
        request_hash="0" * 64,
        kode_trx=f"TRX-{suffix}",
        posko_id=posko_id,
        admin_id=admin_id,
        relawan_id=relawan_id,
        status=status,
        qr_token=f"qr-{suffix}",
        pin_verifikasi="123456",
        tgl_kirim=datetime(2026, 12, 20, 3, 0, 0),
        tgl_tiba=tgl_tiba,
    )
    db.add(pengiriman)
    db.flush()
    for barang_id, qty_kirim in items:
        db.add(
            DetailPengiriman(
                pengiriman_id=pengiriman.id,
                barang_id=barang_id,
                qty_kirim=qty_kirim,
            )
        )
    db.commit()
    return pengiriman


def _add_posko_user(db, posko_id: int, email: str) -> User:
    user = User(
        nama=f"Koordinator {email}",
        email=email,
        password_hash=hash_password("secret"),
        role="posko",
        posko_id=posko_id,
        is_active=True,
    )
    db.add(user)
    db.commit()
    return user


# ---------------------------------------------------------------------------
# Unit tests: Haversine & classify_urgency
# ---------------------------------------------------------------------------
def test_haversine_km_accuracy_and_bounds():
    assert haversine_km(-0.9471, 100.4172, -0.9471, 100.4172) == 0.0
    # Padang pusat ke Bandara Internasional Minangkabau (~19.5 km garis lurus)
    distance = haversine_km(-0.9471, 100.4172, -0.7867, 100.2806)
    assert 20.0 <= distance <= 26.0
    # Antipodal points should not raise math domain error
    antipodal = haversine_km(0.0, 0.0, 0.0, 180.0)
    assert 20010.0 <= antipodal <= 20020.0


def test_classify_urgency_boundaries():
    assert classify_urgency(Decimal("70.00")) == "sangat_mendesak"
    assert classify_urgency(Decimal("69.99")) == "siaga"
    assert classify_urgency(Decimal("40.00")) == "siaga"
    assert classify_urgency(Decimal("39.99")) == "aman"
    assert classify_urgency(Decimal("0.00")) == "aman"
    assert classify_urgency(Decimal("100.00")) == "sangat_mendesak"


# ---------------------------------------------------------------------------
# Unit tests: SAW scoring_service
# ---------------------------------------------------------------------------
def test_scoring_empty_posko_is_zero_aman(db, base_data):
    posko = base_data["posko"]
    posko.jml_pengungsi = 0
    db.commit()

    score = calculate_single_posko_score(db, posko)
    assert score.skor_prioritas == 0.0
    assert score.status_urgensi == "aman"
    assert score.rincian_bobot["s_okupansi"] == 0.0
    assert score.rincian_bobot["s_defisit"] == 0.0
    assert score.rincian_bobot["s_jeda"] == 0.0
    assert score.rincian_bobot["hari_jeda"] is None
    assert score.has_deficit is False


def test_scoring_defisit_harian_vs_sekali_and_in_transit(db, base_data):
    posko = base_data["posko"]  # kapasitas=100, jml_pengungsi=50
    b_beras = base_data["barang1"]  # harian, 0.4000 -> target = 0.4 * 50 * 3 = 60
    b_air = base_data["barang2"]  # harian, 5.0000 -> target = 5 * 50 * 3 = 750

    b_tenda = BarangLogistik(
        kategori_id=base_data["kategori"].id,
        nama_barang="Tenda",
        satuan_dasar="unit",
        is_pokok=True,
        kebutuhan_per_orang=Decimal("0.2000"),
        jenis_kebutuhan="sekali",  # multiplier 1 -> target = 0.2 * 50 * 1 = 10
        stok_gudang=Decimal("50.00"),
        stok_dalam_perjalanan=Decimal("0.00"),
        min_stok_alert=Decimal("5.00"),
        is_active=True,
    )
    # Must be excluded from scoring: non-pokok & inactive pokok
    b_non_pokok = BarangLogistik(
        kategori_id=base_data["kategori"].id,
        nama_barang="Biskuit",
        satuan_dasar="paket",
        is_pokok=False,
        kebutuhan_per_orang=Decimal("1.0000"),
        jenis_kebutuhan="harian",
        stok_gudang=Decimal("10.00"),
        stok_dalam_perjalanan=Decimal("0.00"),
        min_stok_alert=Decimal("2.00"),
        is_active=True,
    )
    b_inactive_pokok = BarangLogistik(
        kategori_id=base_data["kategori"].id,
        nama_barang="Susu Nonaktif",
        satuan_dasar="unit",
        is_pokok=True,
        kebutuhan_per_orang=Decimal("1.0000"),
        jenis_kebutuhan="harian",
        stok_gudang=Decimal("10.00"),
        stok_dalam_perjalanan=Decimal("0.00"),
        min_stok_alert=Decimal("2.00"),
        is_active=False,
    )
    db.add_all([b_tenda, b_non_pokok, b_inactive_pokok])
    db.flush()

    # Stok posko: beras 30 (plus 15 in_transit = 45/60 -> deficit 25%),
    # air 0 (no row, no transit -> deficit 100%),
    # tenda 12 (> target 10 -> deficit clamped 0%).
    db.add_all(
        [
            StokPosko(
                posko_id=posko.id, barang_id=b_beras.id, sisa_stok=Decimal("30.00")
            ),
            StokPosko(
                posko_id=posko.id, barang_id=b_tenda.id, sisa_stok=Decimal("12.00")
            ),
        ]
    )
    db.commit()

    # In-transit shipment (counts for beras)
    _create_pengiriman(
        db,
        admin_id=base_data["admin"].id,
        relawan_id=base_data["relawan"].id,
        posko_id=posko.id,
        status="dalam_perjalanan",
        tgl_tiba=None,
        items=[(b_beras.id, Decimal("15.00"))],
        suffix="transit1",
    )
    # Retur shipment must NOT count as in-transit or last delivery
    _create_pengiriman(
        db,
        admin_id=base_data["admin"].id,
        relawan_id=base_data["relawan"].id,
        posko_id=posko.id,
        status="gagal_retur",
        tgl_tiba=datetime(2026, 12, 28, 1, 0, 0),
        items=[(b_air.id, Decimal("750.00"))],
        suffix="retur1",
    )

    # S_okupansi = 50 / 100 * 100 = 50
    # S_defisit = (25 + 100 + 0) / 3 = 41.6666...
    # S_jeda = 100 (tgl_kirim_terakhir NULL because retur is ignored)
    # Skor = round(0.30*50 + 0.40*41.6666... + 0.30*100, 2) = round(15 + 16.6666... + 30, 2) = 61.67
    score = calculate_single_posko_score(
        db, posko, now=datetime(2026, 12, 28, 8, 0, 0, tzinfo=timezone.utc)
    )
    assert score.tgl_kirim_terakhir is None
    assert score.rincian_bobot["s_okupansi"] == 50.0
    assert score.rincian_bobot["s_defisit"] == 41.67
    assert score.rincian_bobot["s_jeda"] == 100.0
    assert score.rincian_bobot["hari_jeda"] is None
    assert score.skor_prioritas == 61.67
    assert score.status_urgensi == "siaga"
    assert score.has_deficit is True


def test_scoring_jeda_wib_calendar_day_and_overflow_okupansi(db, base_data):
    posko = base_data["posko"]
    posko.kapasitas_jiwa = 100
    posko.jml_pengungsi = 150  # overflow -> S_okupansi capped at 100
    db.commit()

    # 2026-12-27 16:59:59 UTC == 2026-12-27 23:59:59 WIB (yesterday in WIB!)
    # While now = 2026-12-27 17:05:00 UTC == 2026-12-28 00:05:00 WIB -> 1 day gap.
    _create_pengiriman(
        db,
        admin_id=base_data["admin"].id,
        relawan_id=base_data["relawan"].id,
        posko_id=posko.id,
        status="terkirim_sebagian",
        tgl_tiba=datetime(2026, 12, 27, 16, 59, 59),
        items=[(base_data["barang1"].id, Decimal("10.00"))],
        suffix="wib1",
    )

    now_utc = datetime(2026, 12, 27, 17, 5, 0, tzinfo=timezone.utc)
    score = calculate_single_posko_score(db, posko, now=now_utc)
    assert score.rincian_bobot["s_okupansi"] == 100.0
    assert score.rincian_bobot["hari_jeda"] == 1
    assert score.rincian_bobot["s_jeda"] == 14.29
    # Full deficit (no stok, no transit) -> S_defisit = 100
    # Skor = round(30 + 40 + 30*(1/7), 2) = round(74.2857..., 2) = 74.29
    assert score.skor_prioritas == 74.29
    assert score.status_urgensi == "sangat_mendesak"

    # Exactly at 2026-12-27 17:00:00 UTC == 2026-12-28 00:00:00 WIB -> same WIB day (0 days).
    _create_pengiriman(
        db,
        admin_id=base_data["admin"].id,
        relawan_id=base_data["relawan"].id,
        posko_id=posko.id,
        status="terkirim_utuh",
        tgl_tiba=datetime(2026, 12, 27, 17, 0, 0),
        items=[(base_data["barang1"].id, Decimal("5.00"))],
        suffix="wib2",
    )
    score_same_day = calculate_single_posko_score(db, posko, now=now_utc)
    assert score_same_day.rincian_bobot["hari_jeda"] == 0
    assert score_same_day.rincian_bobot["s_jeda"] == 0.0
    assert score_same_day.skor_prioritas == 70.0
    assert score_same_day.status_urgensi == "sangat_mendesak"


def test_scoring_jeda_capped_at_100_and_no_pokok_items(db, base_data):
    for item in db.scalars(select(BarangLogistik)).all():
        item.is_pokok = False
    posko = base_data["posko"]
    posko.jml_pengungsi = 50
    db.commit()

    _create_pengiriman(
        db,
        admin_id=base_data["admin"].id,
        relawan_id=base_data["relawan"].id,
        posko_id=posko.id,
        status="terkirim_utuh",
        tgl_tiba=datetime(2026, 12, 1, 0, 0, 0),
        items=[(base_data["barang1"].id, Decimal("10.00"))],
        suffix="old1",
    )
    score = calculate_single_posko_score(
        db, posko, now=datetime(2026, 12, 28, 0, 0, 0, tzinfo=timezone.utc)
    )
    assert score.rincian_bobot["s_defisit"] == 0.0
    assert score.rincian_bobot["s_jeda"] == 100.0
    assert score.rincian_bobot["hari_jeda"] == 27
    # 0.30*50 + 0.40*0 + 0.30*100 = 45.00
    assert score.skor_prioritas == 45.0
    assert score.status_urgensi == "siaga"


# ---------------------------------------------------------------------------
# API tests: GET /posko, GET /posko/peta, GET /posko/{id}/stok
# ---------------------------------------------------------------------------
def test_get_posko_includes_on_read_score(client, db, base_data):
    posko = base_data["posko"]
    _add_posko_user(db, posko.id, "posko1@test.id")

    admin_headers = _login(client, "admin@test.id")
    res = client.get(f"{API}/posko", headers=admin_headers)
    assert res.status_code == 200
    data = res.json()
    assert len(data) == 1
    assert data[0]["skor_prioritas"] == 85.0  # 0.3*50 + 0.4*100 + 0.3*100
    assert data[0]["status_urgensi"] == "sangat_mendesak"
    assert data[0]["tgl_kirim_terakhir"] is None

    posko_headers = _login(client, "posko1@test.id")
    res_posko = client.get(f"{API}/posko", headers=posko_headers)
    assert res_posko.status_code == 200
    assert len(res_posko.json()) == 1
    assert res_posko.json()[0]["skor_prioritas"] == 85.0


def test_get_posko_peta_sorting_haversine_and_rbac(client, db, base_data):
    p1 = base_data["posko"]  # 50/100, never delivered -> 85.00
    p2 = Posko(
        nama_posko="Posko Kosong",
        alamat="Alamat 2",
        lat=Decimal("-0.9000000"),
        lng=Decimal("100.4000000"),
        kapasitas_jiwa=100,
        jml_pengungsi=0,
        is_active=True,
    )
    p_inactive = Posko(
        nama_posko="Posko Tutup",
        alamat="Alamat 3",
        lat=Decimal("-0.9100000"),
        lng=Decimal("100.4100000"),
        kapasitas_jiwa=100,
        jml_pengungsi=100,
        is_active=False,
    )
    db.add_all([p2, p_inactive])
    db.commit()
    _add_posko_user(db, p1.id, "posko1@test.id")

    # Relawan & Admin allowed; Posko forbidden
    posko_headers = _login(client, "posko1@test.id")
    assert client.get(f"{API}/posko/peta", headers=posko_headers).status_code == 403

    relawan_headers = _login(client, "relawan@test.id")
    res = client.get(
        f"{API}/posko/peta",
        headers=relawan_headers,
        params={"lat": -0.9471, "lng": 100.4172},
    )
    assert res.status_code == 200, res.text
    items = res.json()
    assert [item["id"] for item in items] == [p1.id, p2.id]
    assert items[0]["jarak_km"] == 0.0
    assert items[1]["jarak_km"] > 0.0
    assert items[0]["rincian_bobot"]["s_defisit"] == 100.0
    assert items[1]["status_urgensi"] == "aman"

    # Without origin lat/lng -> jarak_km is None
    res_no_origin = client.get(f"{API}/posko/peta", headers=_login(client, "admin@test.id"))
    assert res_no_origin.status_code == 200
    assert res_no_origin.json()[0]["jarak_km"] is None

    # Only one of lat/lng -> 422
    assert (
        client.get(
            f"{API}/posko/peta",
            headers=relawan_headers,
            params={"lat": -0.9471},
        ).status_code
        == 422
    )


def test_laporan_kondisi_and_get_posko_stok_flow_and_rbac(client, db, base_data):
    p1 = base_data["posko"]
    p2 = Posko(
        nama_posko="Posko Kedua",
        alamat="Alamat Kedua",
        lat=Decimal("-0.9200000"),
        lng=Decimal("100.4200000"),
        kapasitas_jiwa=100,
        jml_pengungsi=10,
        is_active=True,
    )
    db.add(p2)
    db.commit()

    _add_posko_user(db, p1.id, "posko1@test.id")
    posko1_headers = _login(client, "posko1@test.id")
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    b1 = base_data["barang1"]
    b2 = base_data["barang2"]

    payload = {
        "jml_pengungsi": 120,  # > kapasitas_jiwa (allowed)
        "catatan_kondisi": "Pengungsi bertambah malam ini",
        "sisa_stok": [
            {"barang_id": b1.id, "sisa_stok": 30},
            {"barang_id": b2.id, "sisa_stok": 100},
        ],
    }

    # Forbidden for relawan & other posko
    assert (
        client.post(
            f"{API}/posko/{p1.id}/laporan-kondisi",
            headers=relawan_headers,
            json=payload,
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"{API}/posko/{p2.id}/laporan-kondisi",
            headers=posko1_headers,
            json=payload,
        ).status_code
        == 403
    )

    # Owner posko submits report
    res = client.post(
        f"{API}/posko/{p1.id}/laporan-kondisi",
        headers=posko1_headers,
        json=payload,
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["posko_id"] == p1.id
    assert body["jml_pengungsi"] == 120
    assert len(body["sisa_stok"]) == 2
    assert body["skor_prioritas"] > 0

    # Verify DB records created & posko updated
    db.expire_all()
    p1_db = db.get(Posko, p1.id)
    assert p1_db.jml_pengungsi == 120
    assert db.scalar(select(func.count(LogKondisiPosko.id))) == 1
    assert db.scalar(select(func.count(DetailKondisiPosko.id))) == 2

    # Admin updates again (overwrites stok_posko row cleanly)
    res2 = client.post(
        f"{API}/posko/{p1.id}/laporan-kondisi",
        headers=admin_headers,
        json={
            "jml_pengungsi": 80,
            "catatan_kondisi": "Update koreksi",
            "sisa_stok": [{"barang_id": b1.id, "sisa_stok": 45.5}],
        },
    )
    assert res2.status_code == 201, res2.text
    assert db.scalar(select(func.count(LogKondisiPosko.id))) == 2
    assert db.scalar(select(func.count(StokPosko.id))) == 2

    # GET /posko/{id}/stok RBAC & values
    assert (
        client.get(f"{API}/posko/{p1.id}/stok", headers=relawan_headers).status_code
        == 403
    )
    assert (
        client.get(f"{API}/posko/{p2.id}/stok", headers=posko1_headers).status_code
        == 403
    )
    stok_res = client.get(f"{API}/posko/{p1.id}/stok", headers=posko1_headers)
    assert stok_res.status_code == 200, stok_res.text
    stok_map = {item["barang_id"]: item for item in stok_res.json()}
    assert stok_map[b1.id]["sisa_stok"] == 45.5
    assert stok_map[b1.id]["nama_barang"] == "Beras"
    assert stok_map[b2.id]["sisa_stok"] == 100.0

    # Admin sees 404 for nonexistent posko
    assert (
        client.get(f"{API}/posko/99999/stok", headers=admin_headers).status_code == 404
    )

    # Empty sisa_stok allowed
    res_empty = client.post(
        f"{API}/posko/{p1.id}/laporan-kondisi",
        headers=posko1_headers,
        json={"jml_pengungsi": 75, "sisa_stok": []},
    )
    assert res_empty.status_code == 201
    assert res_empty.json()["sisa_stok"] == []


def test_laporan_kondisi_validation_errors(client, db, base_data):
    p1 = base_data["posko"]
    b1 = base_data["barang1"]
    b_inactive = base_data["barang_inactive"]
    admin_headers = _login(client, "admin@test.id")

    # Duplicate barang_id -> 422
    assert (
        client.post(
            f"{API}/posko/{p1.id}/laporan-kondisi",
            headers=admin_headers,
            json={
                "jml_pengungsi": 50,
                "sisa_stok": [
                    {"barang_id": b1.id, "sisa_stok": 10},
                    {"barang_id": b1.id, "sisa_stok": 20},
                ],
            },
        ).status_code
        == 422
    )
    # Negative sisa_stok -> 422
    assert (
        client.post(
            f"{API}/posko/{p1.id}/laporan-kondisi",
            headers=admin_headers,
            json={
                "jml_pengungsi": 50,
                "sisa_stok": [{"barang_id": b1.id, "sisa_stok": -1}],
            },
        ).status_code
        == 422
    )
    # Inactive barang -> 400
    assert (
        client.post(
            f"{API}/posko/{p1.id}/laporan-kondisi",
            headers=admin_headers,
            json={
                "jml_pengungsi": 50,
                "sisa_stok": [{"barang_id": b_inactive.id, "sisa_stok": 5}],
            },
        ).status_code
        == 400
    )
    # Missing barang -> 404
    assert (
        client.post(
            f"{API}/posko/{p1.id}/laporan-kondisi",
            headers=admin_headers,
            json={
                "jml_pengungsi": 50,
                "sisa_stok": [{"barang_id": 99999, "sisa_stok": 5}],
            },
        ).status_code
        == 404
    )
    # Missing posko -> 404
    assert (
        client.post(
            f"{API}/posko/99999/laporan-kondisi",
            headers=admin_headers,
            json={"jml_pengungsi": 50, "sisa_stok": []},
        ).status_code
        == 404
    )
    # Inactive posko -> 400
    p1.is_active = False
    db.commit()
    assert (
        client.post(
            f"{API}/posko/{p1.id}/laporan-kondisi",
            headers=admin_headers,
            json={"jml_pengungsi": 50, "sisa_stok": []},
        ).status_code
        == 400
    )


# ---------------------------------------------------------------------------
# Atomic upsert concurrency test for stok_posko (READ COMMITTED)
# ---------------------------------------------------------------------------
def test_tambah_stok_posko_atomic_upsert_parallel(session_factory, base_data):
    posko_id = base_data["posko"].id
    barang_id = base_data["barang1"].id
    barrier = threading.Barrier(2)

    def worker(qty: Decimal) -> Decimal:
        session = session_factory()
        try:
            barrier.wait(timeout=5)
            row = tambah_stok_posko(
                session, posko_id=posko_id, barang_id=barang_id, qty=qty
            )
            session.commit()
            return Decimal(str(row.sisa_stok))
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [
            executor.submit(worker, Decimal("12.50")),
            executor.submit(worker, Decimal("7.50")),
        ]
        for future in futures:
            future.result()

    verify_session = session_factory()
    try:
        rows = list(
            verify_session.scalars(
                select(StokPosko).where(
                    StokPosko.posko_id == posko_id,
                    StokPosko.barang_id == barang_id,
                )
            ).all()
        )
        assert len(rows) == 1
        assert Decimal(str(rows[0].sisa_stok)) == Decimal("20.00")

        # Verify set_stok_posko overwrites cleanly
        updated = set_stok_posko(
            verify_session,
            posko_id=posko_id,
            barang_id=barang_id,
            sisa_stok=Decimal("5.25"),
        )
        verify_session.commit()
        assert Decimal(str(updated.sisa_stok)) == Decimal("5.25")
    finally:
        verify_session.close()
