from datetime import datetime
from decimal import Decimal
import uuid

from sqlalchemy import select

from app.core.security import hash_password
from app.models.audit import AiAllocationLog, LogMutasiStok
from app.models.master import BarangLogistik, Posko, User
from app.models.transaksi import (
    DetailPengiriman,
    DetailPermintaanPosko,
    Pengiriman,
    PermintaanPosko,
)

API = "/api/v1"
ENDPOINTS = (
    "/laporan/stok-realtime",
    "/laporan/mutasi-stok",
    "/laporan/pemenuhan-posko",
    "/laporan/distribusi",
    "/laporan/evaluasi-dss",
)


def _login(client, email: str) -> dict[str, str]:
    response = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": "secret"},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _create_posko_user(db, posko_id: int, email: str) -> User:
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


def _create_posko(db, nama: str, *, is_active: bool = True) -> Posko:
    posko = Posko(
        nama_posko=nama,
        alamat=f"Alamat {nama}",
        lat=Decimal("-0.9400000"),
        lng=Decimal("100.4200000"),
        kapasitas_jiwa=100,
        jml_pengungsi=20,
        is_active=is_active,
    )
    db.add(posko)
    db.commit()
    return posko


def _create_pengiriman_row(
    db,
    *,
    admin_id: int,
    relawan_id: int,
    posko_id: int,
    status: str,
    tgl_kirim: datetime,
    kode_trx: str | None = None,
    tgl_tiba: datetime | None = None,
    tgl_retur: datetime | None = None,
    dilaporkan_gagal_at: datetime | None = None,
    alasan_retur: str | None = None,
    described_items: list[tuple[int, Decimal, Decimal | None, str]],
) -> Pengiriman:
    suffix = uuid.uuid4().hex[:12]
    pengiriman = Pengiriman(
        client_request_id=str(uuid.uuid4()),
        request_hash="a" * 64,
        kode_trx=kode_trx,
        posko_id=posko_id,
        admin_id=admin_id,
        relawan_id=relawan_id,
        status=status,
        qr_token=f"qr-{suffix}",
        pin_verifikasi="123456",
        tgl_kirim=tgl_kirim,
        tgl_tiba=tgl_tiba,
        tgl_retur=tgl_retur,
        dilaporkan_gagal_at=dilaporkan_gagal_at,
        alasan_retur=alasan_retur,
    )
    db.add(pengiriman)
    db.flush()
    for barang_id, qty_kirim, qty_diterima, kondisi in described_items:
        db.add(
            DetailPengiriman(
                pengiriman_id=pengiriman.id,
                barang_id=barang_id,
                qty_kirim=qty_kirim,
                qty_diterima=qty_diterima,
                kondisi=kondisi,
            )
        )
    db.commit()
    return pengiriman


def _create_permintaan_row(
    db,
    *,
    admin_id: int,
    posko_id: int,
    status: str,
    items: list[tuple[int, Decimal]],
) -> PermintaanPosko:
    permintaan = PermintaanPosko(
        client_request_id=str(uuid.uuid4()),
        request_hash="b" * 64,
        posko_id=posko_id,
        created_by=admin_id,
        status=status,
    )
    db.add(permintaan)
    db.flush()
    for barang_id, qty_minta in items:
        db.add(
            DetailPermintaanPosko(
                permintaan_id=permintaan.id,
                barang_id=barang_id,
                qty_minta=qty_minta,
            )
        )
    db.commit()
    return permintaan


# ---------------------------------------------------------------------------
# RBAC
# ---------------------------------------------------------------------------
def test_all_laporan_endpoints_admin_only(client, db, base_data):
    _create_posko_user(db, base_data["posko"].id, "posko@test.id")
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")
    posko_headers = _login(client, "posko@test.id")

    for endpoint in ENDPOINTS:
        assert client.get(f"{API}{endpoint}").status_code == 401
        assert (
            client.get(f"{API}{endpoint}", headers=relawan_headers).status_code
            == 403
        )
        assert (
            client.get(f"{API}{endpoint}", headers=posko_headers).status_code
            == 403
        )
        assert (
            client.get(f"{API}{endpoint}", headers=admin_headers).status_code
            == 200
        )


# ---------------------------------------------------------------------------
# Stok realtime
# ---------------------------------------------------------------------------
def test_laporan_stok_realtime_summary_and_low_stock(client, db, base_data):
    b1 = base_data["barang1"]
    kategori = base_data["kategori"]
    low_barang = BarangLogistik(
        kategori_id=kategori.id,
        nama_barang="Gula",
        satuan_dasar="kg",
        is_pokok=False,
        stok_gudang=Decimal("5.00"),
        stok_dalam_perjalanan=Decimal("3.00"),
        min_stok_alert=Decimal("10.00"),
        is_active=True,
    )
    db.add(low_barang)
    db.commit()

    headers = _login(client, "admin@test.id")
    response = client.get(
        f"{API}/laporan/stok-realtime", headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["generated_at"].endswith("+00:00")
    # base_data has 2 active items + Gula; inactive item must be excluded.
    assert body["ringkasan"] == {
        "total_item": 3,
        "jumlah_item_menipis": 1,
    }
    items_by_id = {item["barang_id"]: item for item in body["items"]}
    assert base_data["barang_inactive"].id not in items_by_id

    low_item = items_by_id[low_barang.id]
    assert low_item["nama_barang"] == "Gula"
    assert low_item["stok_gudang"] == 5.0
    assert low_item["stok_dalam_perjalanan"] == 3.0
    assert low_item["total_stok"] == 8.0
    assert low_item["min_stok_alert"] == 10.0
    assert low_item["is_stok_menipis"] is True

    b1_item = items_by_id[b1.id]
    assert b1_item["stok_gudang"] == 100.0
    assert b1_item["is_stok_menipis"] is False


# ---------------------------------------------------------------------------
# Mutasi stok
# ---------------------------------------------------------------------------
def test_laporan_mutasi_stok_filters_and_wib_day_boundaries(
    client, db, base_data
):
    admin = base_data["admin"]
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]

    # 2026-12-28 16:59:59 UTC == 2026-12-28 23:59:59 WIB
    log_28 = LogMutasiStok(
        barang_id=b1.id,
        tipe="masuk",
        qty=Decimal("5.00"),
        referensi_tipe="transaksi_masuk",
        referensi_id=1,
        catatan="akhir hari 28 WIB",
        user_id=admin.id,
        created_at=datetime(2026, 12, 28, 16, 59, 59),
    )
    # 2026-12-28 17:00:00 UTC == 2026-12-29 00:00:00 WIB
    log_29_awal = LogMutasiStok(
        barang_id=b2.id,
        tipe="masuk",
        qty=Decimal("7.00"),
        referensi_tipe="transaksi_masuk",
        referensi_id=2,
        catatan="awal hari 29 WIB",
        user_id=admin.id,
        created_at=datetime(2026, 12, 28, 17, 0, 0),
    )
    log_29_pagi = LogMutasiStok(
        barang_id=b2.id,
        tipe="penyesuaian",
        qty=Decimal("-2.00"),
        referensi_tipe="penyesuaian",
        referensi_id=None,
        catatan="koreksi",
        user_id=admin.id,
        created_at=datetime(2026, 12, 29, 2, 0, 0),
    )
    db.add_all([log_28, log_29_awal, log_29_pagi])
    db.commit()

    headers = _login(client, "admin@test.id")

    day_28 = client.get(
        f"{API}/laporan/mutasi-stok",
        headers=headers,
        params={"start_date": "2026-12-28", "end_date": "2026-12-28"},
    )
    assert day_28.status_code == 200, day_28.text
    body_28 = day_28.json()
    assert [item["id"] for item in body_28] == [log_28.id]
    assert body_28[0]["nama_barang"] == "Beras"
    assert body_28[0]["nama_user"] == "Admin Test"
    assert body_28[0]["qty"] == 5.0
    assert body_28[0]["created_at"].endswith("+00:00")

    day_29_b2 = client.get(
        f"{API}/laporan/mutasi-stok",
        headers=headers,
        params={
            "barang_id": b2.id,
            "start_date": "2026-12-29",
            "end_date": "2026-12-29",
        },
    )
    assert day_29_b2.status_code == 200, day_29_b2.text
    assert [item["id"] for item in day_29_b2.json()] == [
        log_29_pagi.id,
        log_29_awal.id,
    ]
    assert day_29_b2.json()[0]["qty"] == -2.0
    assert day_29_b2.json()[0]["tipe"] == "penyesuaian"

    invalid_range = client.get(
        f"{API}/laporan/mutasi-stok",
        headers=headers,
        params={"start_date": "2026-12-30", "end_date": "2026-12-29"},
    )
    assert invalid_range.status_code == 422


# ---------------------------------------------------------------------------
# Pemenuhan posko
# ---------------------------------------------------------------------------
def test_laporan_pemenuhan_posko_caps_per_item_and_averages(
    client, db, base_data
):
    admin = base_data["admin"]
    relawan = base_data["relawan"]
    posko1 = base_data["posko"]
    posko2 = _create_posko(db, "Posko Tanpa Permintaan")
    posko_inactive = _create_posko(db, "Posko Nonaktif", is_active=False)
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]
    b3 = BarangLogistik(
        kategori_id=base_data["kategori"].id,
        nama_barang="Tenda",
        satuan_dasar="unit",
        is_pokok=True,
        kebutuhan_per_orang=Decimal("0.2000"),
        jenis_kebutuhan="sekali",
        stok_gudang=Decimal("50.00"),
        stok_dalam_perjalanan=Decimal("0.00"),
        min_stok_alert=Decimal("5.00"),
        is_active=True,
    )
    db.add(b3)
    db.commit()

    permintaan = _create_permintaan_row(
        db,
        admin_id=admin.id,
        posko_id=posko1.id,
        status="selesai",
        items=[
            (b1.id, Decimal("10.00")),
            (b2.id, Decimal("100.00")),
            (b3.id, Decimal("10.00")),
        ],
    )
    # Rejected request must not become part of the fulfillment denominator.
    _create_permintaan_row(
        db,
        admin_id=admin.id,
        posko_id=posko1.id,
        status="ditolak",
        items=[(b2.id, Decimal("999.00"))],
    )
    _create_pengiriman_row(
        db,
        admin_id=admin.id,
        relawan_id=relawan.id,
        posko_id=posko1.id,
        status="terkirim_sebagian",
        tgl_kirim=datetime(2026, 12, 28, 3, 0, 0),
        tgl_tiba=datetime(2026, 12, 28, 5, 0, 0),
        described_items=[
            (b1.id, Decimal("10.00"), Decimal("10.00"), "baik"),
            (b2.id, Decimal("30.00"), Decimal("25.00"), "kurang"),
            # Delivered exceeds requested -> ratio must be capped at 100%.
            (b3.id, Decimal("20.00"), Decimal("20.00"), "baik"),
        ],
    )
    # Link delivery to the request.
    pengiriman = db.scalars(
        select(Pengiriman).order_by(Pengiriman.id.desc())
    ).first()
    assert pengiriman is not None
    pengiriman.permintaan_id = permintaan.id
    db.commit()

    # Inactive posko must be excluded even if it has requests.
    _create_permintaan_row(
        db,
        admin_id=admin.id,
        posko_id=posko_inactive.id,
        status="disetujui",
        items=[(b1.id, Decimal("5.00"))],
    )

    headers = _login(client, "admin@test.id")
    response = client.get(
        f"{API}/laporan/pemenuhan-posko", headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert {item["posko_id"] for item in body} == {posko1.id, posko2.id}

    by_posko = {item["posko_id"]: item for item in body}
    p1 = by_posko[posko1.id]
    assert p1["jumlah_permintaan"] == 1
    # Per item ratios: Beras 100, Air 25, Tenda capped 100 -> average 75.0
    assert p1["rasio_pemenuhan_persen"] == 75.0
    assert body[0]["posko_id"] == posko1.id
    rincian = {item["barang_id"]: item for item in p1["rincian_barang"]}
    assert rincian[b1.id]["rasio_persen"] == 100.0
    assert rincian[b2.id]["rasio_persen"] == 25.0
    assert rincian[b2.id]["total_qty_minta"] == 100.0
    assert rincian[b2.id]["total_qty_diterima"] == 25.0
    assert rincian[b3.id]["rasio_persen"] == 100.0

    p2 = by_posko[posko2.id]
    assert p2["jumlah_permintaan"] == 0
    assert p2["rasio_pemenuhan_persen"] == 0.0
    assert p2["rincian_barang"] == []


# ---------------------------------------------------------------------------
# Distribusi
# ---------------------------------------------------------------------------
def test_laporan_distribusi_period_wib_and_summary(client, db, base_data):
    admin = base_data["admin"]
    relawan = base_data["relawan"]
    posko = base_data["posko"]
    b1 = base_data["barang1"]

    kirim_28 = _create_pengiriman_row(
        db,
        admin_id=admin.id,
        relawan_id=relawan.id,
        posko_id=posko.id,
        status="terkirim_utuh",
        tgl_kirim=datetime(2026, 12, 28, 16, 59, 59),
        tgl_tiba=datetime(2026, 12, 28, 17, 30, 0),
        kode_trx="TRX-20261228-00001",
        described_items=[
            (b1.id, Decimal("10.00"), Decimal("10.00"), "baik")
        ],
    )
    kirim_29_jalan = _create_pengiriman_row(
        db,
        admin_id=admin.id,
        relawan_id=relawan.id,
        posko_id=posko.id,
        status="dalam_perjalanan",
        tgl_kirim=datetime(2026, 12, 28, 17, 0, 0),
        kode_trx="TRX-20261229-00002",
        dilaporkan_gagal_at=datetime(2026, 12, 29, 1, 0, 0),
        alasan_retur="Jalan terputus banjir",
        described_items=[(b1.id, Decimal("20.00"), None, "baik")],
    )
    kirim_29_retur = _create_pengiriman_row(
        db,
        admin_id=admin.id,
        relawan_id=relawan.id,
        posko_id=posko.id,
        status="gagal_retur",
        tgl_kirim=datetime(2026, 12, 29, 2, 0, 0),
        tgl_retur=datetime(2026, 12, 29, 4, 0, 0),
        kode_trx="TRX-20261229-00003",
        described_items=[(b1.id, Decimal("5.00"), None, "baik")],
    )

    headers = _login(client, "admin@test.id")

    day_28 = client.get(
        f"{API}/laporan/distribusi",
        headers=headers,
        params={"start_date": "2026-12-28", "end_date": "2026-12-28"},
    )
    assert day_28.status_code == 200, day_28.text
    body_28 = day_28.json()
    assert body_28["start_date"] == "2026-12-28"
    assert body_28["end_date"] == "2026-12-28"
    assert body_28["ringkasan"] == {
        "total_pengiriman": 1,
        "dalam_perjalanan": 0,
        "terkirim_utuh": 1,
        "terkirim_sebagian": 0,
        "gagal_retur": 0,
        "jumlah_dilaporkan_gagal": 0,
    }
    assert [item["id"] for item in body_28["daftar_pengiriman"]] == [
        kirim_28.id
    ]
    assert body_28["daftar_pengiriman"][0]["nama_posko"] == "Posko Test"
    assert body_28["daftar_pengiriman"][0]["nama_relawan"] == "Relawan Test"
    assert body_28["rincian_barang"] == [
        {
            "barang_id": b1.id,
            "nama_barang": "Beras",
            "satuan_dasar": "kg",
            "total_qty_kirim": 10.0,
            "total_qty_diterima": 10.0,
            "total_selisih": 0.0,
            "total_qty_dalam_perjalanan": 0.0,
            "total_qty_retur": 0.0,
        }
    ]

    day_29 = client.get(
        f"{API}/laporan/distribusi",
        headers=headers,
        params={"start_date": "2026-12-29", "end_date": "2026-12-29"},
    )
    assert day_29.status_code == 200, day_29.text
    body_29 = day_29.json()
    assert body_29["ringkasan"] == {
        "total_pengiriman": 2,
        "dalam_perjalanan": 1,
        "terkirim_utuh": 0,
        "terkirim_sebagian": 0,
        "gagal_retur": 1,
        "jumlah_dilaporkan_gagal": 1,
    }
    assert [item["id"] for item in body_29["daftar_pengiriman"]] == [
        kirim_29_retur.id,
        kirim_29_jalan.id,
    ]
    assert body_29["daftar_pengiriman"][1]["dilaporkan_gagal_at"] is not None
    assert (
        body_29["daftar_pengiriman"][1]["alasan_retur"]
        == "Jalan terputus banjir"
    )
    assert body_29["daftar_pengiriman"][0]["items"][0]["qty_diterima"] is None
    assert body_29["rincian_barang"] == [
        {
            "barang_id": b1.id,
            "nama_barang": "Beras",
            "satuan_dasar": "kg",
            "total_qty_kirim": 25.0,
            "total_qty_diterima": 0.0,
            "total_selisih": 0.0,
            "total_qty_dalam_perjalanan": 20.0,
            "total_qty_retur": 5.0,
        }
    ]

    all_period = client.get(f"{API}/laporan/distribusi", headers=headers)
    assert all_period.status_code == 200
    assert all_period.json()["ringkasan"]["total_pengiriman"] == 3

    invalid_range = client.get(
        f"{API}/laporan/distribusi",
        headers=headers,
        params={"start_date": "2026-12-30", "end_date": "2026-12-29"},
    )
    assert invalid_range.status_code == 422


# ---------------------------------------------------------------------------
# Evaluasi DSS
# ---------------------------------------------------------------------------
def test_laporan_evaluasi_dss_statistics(client, db, base_data):
    admin = base_data["admin"]
    relawan = base_data["relawan"]
    posko1 = base_data["posko"]
    posko2 = _create_posko(db, "Posko Kedua")

    pengiriman = _create_pengiriman_row(
        db,
        admin_id=admin.id,
        relawan_id=relawan.id,
        posko_id=posko1.id,
        status="dalam_perjalanan",
        tgl_kirim=datetime(2026, 12, 29, 1, 0, 0),
        kode_trx="TRX-20261229-00010",
        described_items=[(base_data["barang1"].id, Decimal("10.00"), None, "baik")],
    )

    logs = [
        AiAllocationLog(
            posko_id=posko1.id,
            pengiriman_id=pengiriman.id,
            skor_urgensi=Decimal("50.00"),
            rincian_bobot_json={"s_okupansi": 50.0},
            rekomendasi_json={"peringkat": []},
            is_override=False,
            alasan_override=None,
            # 2026-12-28 16:59:59 UTC == 2026-12-28 23:59:59 WIB
            created_at=datetime(2026, 12, 28, 16, 59, 59),
        ),
        AiAllocationLog(
            posko_id=posko1.id,
            pengiriman_id=None,
            skor_urgensi=Decimal("80.00"),
            rincian_bobot_json={"s_okupansi": 80.0},
            rekomendasi_json={"peringkat": []},
            is_override=True,
            alasan_override="Posko lebih dekat",
            created_at=datetime(2026, 12, 29, 2, 0, 0),
        ),
        AiAllocationLog(
            posko_id=posko2.id,
            pengiriman_id=None,
            skor_urgensi=Decimal("70.00"),
            rincian_bobot_json={"s_okupansi": 70.0},
            rekomendasi_json={"peringkat": []},
            is_override=True,
            alasan_override="Permintaan mendesak",
            created_at=datetime(2026, 12, 29, 3, 0, 0),
        ),
        AiAllocationLog(
            posko_id=posko2.id,
            pengiriman_id=None,
            skor_urgensi=Decimal("60.00"),
            rincian_bobot_json={"s_okupansi": 60.0},
            rekomendasi_json={"peringkat": []},
            is_override=False,
            alasan_override=None,
            created_at=datetime(2026, 12, 29, 4, 0, 0),
        ),
    ]
    db.add_all(logs)
    db.commit()

    headers = _login(client, "admin@test.id")
    response = client.get(
        f"{API}/laporan/evaluasi-dss", headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["total_keputusan"] == 4
    assert body["jumlah_diikuti"] == 2
    assert body["jumlah_override"] == 2
    assert body["persentase_diikuti"] == 50.0
    assert body["persentase_override"] == 50.0

    by_posko = {item["posko_id"]: item for item in body["rincian_per_posko"]}
    assert by_posko[posko1.id]["total_keputusan"] == 2
    assert by_posko[posko1.id]["jumlah_diikuti"] == 1
    assert by_posko[posko1.id]["jumlah_override"] == 1
    assert by_posko[posko1.id]["persentase_override"] == 50.0
    assert by_posko[posko2.id]["total_keputusan"] == 2
    assert by_posko[posko2.id]["persentase_override"] == 50.0

    assert len(body["riwayat"]) == 4
    assert body["riwayat"][0]["created_at"].endswith("+00:00")
    linked = next(
        item for item in body["riwayat"] if item["pengiriman_id"] == pengiriman.id
    )
    assert linked["kode_trx"] == "TRX-20261229-00010"
    assert linked["nama_posko"] == "Posko Test"
    assert linked["skor_urgensi"] == 50.0
    assert linked["rincian_bobot_json"] == {"s_okupansi": 50.0}

    day_28 = client.get(
        f"{API}/laporan/evaluasi-dss",
        headers=headers,
        params={"start_date": "2026-12-28", "end_date": "2026-12-28"},
    )
    assert day_28.status_code == 200, day_28.text
    body_28 = day_28.json()
    assert body_28["total_keputusan"] == 1
    assert body_28["jumlah_diikuti"] == 1
    assert body_28["jumlah_override"] == 0
    assert body_28["persentase_diikuti"] == 100.0
    assert len(body_28["riwayat"]) == 1
    assert body_28["riwayat"][0]["kode_trx"] == "TRX-20261229-00010"

    day_29 = client.get(
        f"{API}/laporan/evaluasi-dss",
        headers=headers,
        params={"start_date": "2026-12-29", "end_date": "2026-12-29"},
    )
    assert day_29.status_code == 200, day_29.text
    body_29 = day_29.json()
    assert body_29["total_keputusan"] == 3
    assert body_29["jumlah_diikuti"] == 1
    assert body_29["jumlah_override"] == 2
    assert body_29["persentase_diikuti"] == 33.33
    assert body_29["persentase_override"] == 66.67

    limited = client.get(
        f"{API}/laporan/evaluasi-dss",
        headers=headers,
        params={"limit": 2},
    )
    assert limited.status_code == 200, limited.text
    limited_body = limited.json()
    # Limit only trims riwayat; aggregate statistics still use all rows.
    assert limited_body["total_keputusan"] == 4
    assert len(limited_body["riwayat"]) == 2

    invalid_limit = client.get(
        f"{API}/laporan/evaluasi-dss",
        headers=headers,
        params={"limit": 0},
    )
    assert invalid_limit.status_code == 422

    invalid_range = client.get(
        f"{API}/laporan/evaluasi-dss",
        headers=headers,
        params={"start_date": "2026-12-30", "end_date": "2026-12-29"},
    )
    assert invalid_range.status_code == 422
