from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
import json
import threading
import uuid

from sqlalchemy import func, select

from app.core.config import settings
from app.core.security import hash_password
from app.models.audit import LogMutasiStok
from app.models.base import utcnow
from app.models.master import BarangLogistik, Posko, StokPosko, User
from app.models.transaksi import (
    DetailPengiriman,
    Pengiriman,
    PermintaanPosko,
)

API = "/api/v1"
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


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


def _create_relawan(db, email: str, nama: str = "Relawan Lain") -> User:
    user = User(
        nama=nama,
        email=email,
        password_hash=hash_password("secret"),
        role="relawan",
        is_active=True,
    )
    db.add(user)
    db.commit()
    return user


def _create_second_posko(db) -> Posko:
    posko = Posko(
        nama_posko="Posko Kedua",
        alamat="Alamat Posko Kedua",
        lat=Decimal("-0.9200000"),
        lng=Decimal("100.4200000"),
        kapasitas_jiwa=100,
        jml_pengungsi=20,
        is_active=True,
    )
    db.add(posko)
    db.commit()
    return posko


def _create_permintaan(
    client,
    headers: dict[str, str],
    *,
    posko_id: int,
    items: list[dict],
) -> dict:
    created = client.post(
        f"{API}/permintaan-posko",
        headers=headers,
        json={
            "client_request_id": str(uuid.uuid4()),
            "posko_id": posko_id,
            "items": items,
        },
    )
    assert created.status_code == 201, created.text
    body = created.json()
    approved = client.patch(
        f"{API}/permintaan-posko/{body['id']}/keputusan",
        headers=headers,
        json={"keputusan": "disetujui"},
    )
    assert approved.status_code == 200, approved.text
    return approved.json()


def _create_pengiriman(
    client,
    db,
    headers: dict[str, str],
    *,
    posko_id: int,
    relawan_id: int,
    items: list[dict],
    permintaan_id: int | None = None,
) -> tuple[dict, Pengiriman]:
    payload = {
        "client_request_id": str(uuid.uuid4()),
        "posko_id": posko_id,
        "relawan_id": relawan_id,
        "items": items,
    }
    if permintaan_id is not None:
        payload["permintaan_id"] = permintaan_id
    res = client.post(f"{API}/pengiriman", headers=headers, json=payload)
    assert res.status_code == 201, res.text
    body = res.json()
    db.expire_all()
    pengiriman = db.get(Pengiriman, body["id"])
    assert pengiriman is not None
    return body, pengiriman


def _konfirmasi(
    client,
    headers: dict[str, str],
    pengiriman_id: int,
    *,
    kode: str,
    items: list[dict],
    foto: bytes = PNG_BYTES,
    lat: str = "-0.9471000",
    lng: str = "100.4172000",
    catatan_selisih: str | None = None,
):
    data = {
        "verifikasi_kode": kode,
        "lat_terima": lat,
        "lng_terima": lng,
        "items_diterima": json.dumps(items),
    }
    if catatan_selisih is not None:
        data["catatan_selisih"] = catatan_selisih
    return client.patch(
        f"{API}/pengiriman/{pengiriman_id}/konfirmasi",
        headers=headers,
        data=data,
        files={"foto_bukti": ("bukti.png", foto, "image/png")},
    )


# ---------------------------------------------------------------------------
# GET /pengiriman, detail & kode
# ---------------------------------------------------------------------------
def test_list_detail_and_kode_rbac_and_secrets(client, db, base_data):
    posko = base_data["posko"]
    posko2 = _create_second_posko(db)
    relawan = base_data["relawan"]
    relawan2 = _create_relawan(db, "relawan2@test.id")
    _create_posko_user(db, posko.id, "posko1@test.id")
    _create_posko_user(db, posko2.id, "posko2@test.id")
    b1 = base_data["barang1"]

    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")
    relawan2_headers = _login(client, "relawan2@test.id")
    posko1_headers = _login(client, "posko1@test.id")
    posko2_headers = _login(client, "posko2@test.id")

    body, pengiriman = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        items=[{"barang_id": b1.id, "qty_kirim": 10}],
    )
    pid = body["id"]

    # List visibility: admin all, relawan own, posko own.
    admin_list = client.get(f"{API}/pengiriman", headers=admin_headers)
    assert admin_list.status_code == 200
    assert [item["id"] for item in admin_list.json()] == [pid]
    relawan_list = client.get(f"{API}/pengiriman", headers=relawan_headers)
    assert relawan_list.status_code == 200
    assert [item["id"] for item in relawan_list.json()] == [pid]
    relawan2_list = client.get(f"{API}/pengiriman", headers=relawan2_headers)
    assert relawan2_list.status_code == 200
    assert relawan2_list.json() == []
    posko1_list = client.get(f"{API}/pengiriman", headers=posko1_headers)
    assert posko1_list.status_code == 200
    assert [item["id"] for item in posko1_list.json()] == [pid]
    posko2_list = client.get(f"{API}/pengiriman", headers=posko2_headers)
    assert posko2_list.status_code == 200
    assert posko2_list.json() == []

    # Status filter & invalid status.
    filtered = client.get(
        f"{API}/pengiriman",
        headers=admin_headers,
        params={"status": "dalam_perjalanan"},
    )
    assert [item["id"] for item in filtered.json()] == [pid]
    empty_filter = client.get(
        f"{API}/pengiriman",
        headers=admin_headers,
        params={"status": "terkirim_utuh"},
    )
    assert empty_filter.json() == []
    assert (
        client.get(
            f"{API}/pengiriman",
            headers=admin_headers,
            params={"status": "unknown"},
        ).status_code
        == 422
    )

    # Secrets never exposed in list/detail.
    for item in admin_list.json():
        assert "qr_token" not in item
        assert "pin_verifikasi" not in item
        assert item["foto_bukti_url"] is None

    detail = client.get(f"{API}/pengiriman/{pid}", headers=relawan_headers)
    assert detail.status_code == 200, detail.text
    detail_body = detail.json()
    assert detail_body["id"] == pid
    assert detail_body["nama_posko"] == "Posko Test"
    assert detail_body["posko_lat"] == -0.9471
    assert detail_body["posko_lng"] == 100.4172
    assert detail_body["nama_relawan"] == "Relawan Test"
    assert detail_body["pin_dibuka_admin_at"] is None
    assert detail_body["items"][0]["qty_kirim"] == 10.0
    assert "qr_token" not in detail_body
    assert "pin_verifikasi" not in detail_body
    assert detail_body["foto_bukti_url"] is None

    # Detail ownership.
    assert (
        client.get(f"{API}/pengiriman/{pid}", headers=admin_headers).status_code
        == 200
    )
    assert (
        client.get(f"{API}/pengiriman/{pid}", headers=posko1_headers).status_code
        == 200
    )
    assert (
        client.get(f"{API}/pengiriman/{pid}", headers=posko2_headers).status_code
        == 403
    )
    assert (
        client.get(f"{API}/pengiriman/{pid}", headers=relawan2_headers).status_code
        == 403
    )
    assert (
        client.get(
            f"{API}/pengiriman/99999", headers=admin_headers
        ).status_code
        == 404
    )

    # Kode endpoint: relawan forbidden, other posko forbidden.
    assert (
        client.get(
            f"{API}/pengiriman/{pid}/kode", headers=relawan_headers
        ).status_code
        == 403
    )
    assert (
        client.get(
            f"{API}/pengiriman/{pid}/kode", headers=posko2_headers
        ).status_code
        == 403
    )
    assert (
        client.get(
            f"{API}/pengiriman/99999/kode", headers=admin_headers
        ).status_code
        == 404
    )

    # Posko owner can see code without updating pin_dibuka_admin_at.
    posko_kode = client.get(
        f"{API}/pengiriman/{pid}/kode", headers=posko1_headers
    )
    assert posko_kode.status_code == 200, posko_kode.text
    kode_body = posko_kode.json()
    assert kode_body["pengiriman_id"] == pid
    assert kode_body["kode_trx"] == body["kode_trx"]
    assert kode_body["qr_token"] == pengiriman.qr_token
    assert kode_body["pin_verifikasi"] == pengiriman.pin_verifikasi
    assert kode_body["qr_used_at"] is None
    db.expire_all()
    assert db.get(Pengiriman, pid).pin_dibuka_admin_at is None

    # Admin view records pin_dibuka_admin_at.
    admin_kode = client.get(
        f"{API}/pengiriman/{pid}/kode", headers=admin_headers
    )
    assert admin_kode.status_code == 200
    db.expire_all()
    refreshed = db.get(Pengiriman, pid)
    assert refreshed.pin_dibuka_admin_at is not None

    detail_after = client.get(f"{API}/pengiriman/{pid}", headers=admin_headers)
    assert detail_after.status_code == 200
    assert detail_after.json()["pin_dibuka_admin_at"] is not None


# ---------------------------------------------------------------------------
# POST /pengiriman/{id}/lapor-gagal
# ---------------------------------------------------------------------------
def test_lapor_gagal_relawan_owner_and_state_guard(client, db, base_data):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    relawan2 = _create_relawan(db, "relawan2@test.id")
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")
    relawan2_headers = _login(client, "relawan2@test.id")

    _, pengiriman = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        items=[{"barang_id": b1.id, "qty_kirim": 10}],
    )
    pid = pengiriman.id

    # Validation / RBAC.
    assert (
        client.post(
            f"{API}/pengiriman/{pid}/lapor-gagal",
            headers=admin_headers,
            json={"alasan_retur": "x"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"{API}/pengiriman/{pid}/lapor-gagal",
            headers=relawan2_headers,
            json={"alasan_retur": "bukan miliknya"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"{API}/pengiriman/{pid}/lapor-gagal",
            headers=relawan_headers,
            json={"alasan_retur": "   "},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"{API}/pengiriman/99999/lapor-gagal",
            headers=relawan_headers,
            json={"alasan_retur": "x"},
        ).status_code
        == 404
    )

    res = client.post(
        f"{API}/pengiriman/{pid}/lapor-gagal",
        headers=relawan_headers,
        json={"alasan_retur": "Jalan menuju posko terputus banjir"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "dalam_perjalanan"
    assert body["alasan_retur"] == "Jalan menuju posko terputus banjir"
    assert body["dilaporkan_gagal_at"] is not None
    assert body["dilaporkan_gagal_at"].endswith("+00:00")
    assert "qr_token" not in body
    assert "pin_verifikasi" not in body

    # Stock/status unchanged by lapor-gagal.
    db.expire_all()
    barang = db.get(BarangLogistik, b1.id)
    assert barang.stok_gudang == Decimal("90.00")
    assert barang.stok_dalam_perjalanan == Decimal("10.00")
    assert db.get(Pengiriman, pid).status == "dalam_perjalanan"
    assert db.scalar(select(func.count(StokPosko.id))) == 0

    # After final state, lapor-gagal is rejected with 409.
    retur = client.patch(
        f"{API}/pengiriman/{pid}/retur",
        headers=admin_headers,
        json={"alasan_retur": "Barang sudah kembali"},
    )
    assert retur.status_code == 200, retur.text
    assert (
        client.post(
            f"{API}/pengiriman/{pid}/lapor-gagal",
            headers=relawan_headers,
            json={"alasan_retur": "Terlambat lapor"},
        ).status_code
        == 409
    )


# ---------------------------------------------------------------------------
# PATCH /pengiriman/{id}/konfirmasi
# ---------------------------------------------------------------------------
def test_konfirmasi_full_qr_success_stock_ledger_and_file(
    client, db, base_data, test_upload_dir
):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    permintaan = _create_permintaan(
        client,
        admin_headers,
        posko_id=posko.id,
        items=[
            {"barang_id": b1.id, "qty_minta": 12.5},
            {"barang_id": b2.id, "qty_minta": 20},
        ],
    )
    _, pengiriman = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[
            {"barang_id": b1.id, "qty_kirim": 12.5},
            {"barang_id": b2.id, "qty_kirim": 20},
        ],
    )
    pid = pengiriman.id

    res = _konfirmasi(
        client,
        relawan_headers,
        pid,
        kode=pengiriman.qr_token,
        items=[
            {"barang_id": b1.id, "qty_diterima": 12.5, "kondisi": "baik"},
            {"barang_id": b2.id, "qty_diterima": 20, "kondisi": "baik"},
        ],
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "terkirim_utuh"
    assert body["metode_verifikasi"] == "qr"
    assert body["qr_used_at"] is not None
    assert body["qr_used_at"].endswith("+00:00")
    assert body["tgl_tiba"] is not None
    assert body["diterima_oleh"] == relawan.id
    assert body["lat_terima"] == -0.9471
    assert body["lng_terima"] == 100.4172
    assert body["catatan_selisih"] is None
    assert "qr_token" not in body
    assert "pin_verifikasi" not in body
    assert all(item["qty_diterima"] is not None for item in body["items"])
    assert body["foto_bukti"].endswith(".png")
    assert uuid.UUID(body["foto_bukti"].rsplit(".", 1)[0]).version == 4
    assert body["foto_bukti_url"].startswith(f"{API}/files/")
    assert "token=" in body["foto_bukti_url"]

    # Foto bukti stored privately and accessible via signed URL.
    files_on_disk = [p for p in test_upload_dir.iterdir() if p.is_file()]
    assert [p.name for p in files_on_disk] == [body["foto_bukti"]]
    file_res = client.get(body["foto_bukti_url"])
    assert file_res.status_code == 200
    assert file_res.headers["x-content-type-options"] == "nosniff"

    # Detail endpoint returns fresh signed URL for authorized users.
    detail = client.get(f"{API}/pengiriman/{pid}", headers=relawan_headers)
    assert detail.status_code == 200
    assert detail.json()["foto_bukti_url"].startswith(f"{API}/files/")

    db.expire_all()
    refreshed = db.get(Pengiriman, pid)
    assert refreshed.status == "terkirim_utuh"
    assert refreshed.metode_verifikasi == "qr"
    assert refreshed.qr_used_at is not None
    assert refreshed.foto_bukti == body["foto_bukti"]
    permintaan_row = db.get(PermintaanPosko, permintaan["id"])
    assert permintaan_row.status == "selesai"

    b1_db = db.get(BarangLogistik, b1.id)
    b2_db = db.get(BarangLogistik, b2.id)
    assert b1_db.stok_gudang == Decimal("87.50")
    assert b1_db.stok_dalam_perjalanan == Decimal("0.00")
    assert b2_db.stok_gudang == Decimal("180.00")
    assert b2_db.stok_dalam_perjalanan == Decimal("0.00")
    stok_b1 = db.scalar(
        select(StokPosko).where(
            StokPosko.posko_id == posko.id, StokPosko.barang_id == b1.id
        )
    )
    stok_b2 = db.scalar(
        select(StokPosko).where(
            StokPosko.posko_id == posko.id, StokPosko.barang_id == b2.id
        )
    )
    assert stok_b1.sisa_stok == Decimal("12.50")
    assert stok_b2.sisa_stok == Decimal("20.00")

    ledger = list(
        db.scalars(
            select(LogMutasiStok).order_by(LogMutasiStok.id.asc())
        ).all()
    )
    assert [row.tipe for row in ledger] == ["keluar_kirim", "keluar_kirim"]
    assert all(row.qty > 0 for row in ledger)


def test_konfirmasi_partial_pin_selisih_and_permintaan_progress(
    client, db, base_data
):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    permintaan = _create_permintaan(
        client,
        admin_headers,
        posko_id=posko.id,
        items=[{"barang_id": b1.id, "qty_minta": 20}],
    )
    _, pengiriman = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[{"barang_id": b1.id, "qty_kirim": 20}],
    )
    res = _konfirmasi(
        client,
        relawan_headers,
        pengiriman.id,
        kode=pengiriman.pin_verifikasi,
        items=[
            {
                "barang_id": b1.id,
                "qty_diterima": 15,
                "kondisi": "rusak_sebagian",
            }
        ],
        catatan_selisih="5 kg rusak",
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "terkirim_sebagian"
    assert body["metode_verifikasi"] == "pin"
    assert body["qr_used_at"] is None
    assert body["catatan_selisih"] == "5 kg rusak"
    assert body["items"][0]["qty_diterima"] == 15.0
    assert body["items"][0]["kondisi"] == "rusak_sebagian"

    db.expire_all()
    assert db.get(PermintaanPosko, permintaan["id"]).status == "diproses_sebagian"
    barang = db.get(BarangLogistik, b1.id)
    assert barang.stok_gudang == Decimal("80.00")
    assert barang.stok_dalam_perjalanan == Decimal("0.00")
    stok = db.scalar(
        select(StokPosko).where(
            StokPosko.posko_id == posko.id, StokPosko.barang_id == b1.id
        )
    )
    assert stok.sisa_stok == Decimal("15.00")
    selisih_log = db.scalar(
        select(LogMutasiStok).where(LogMutasiStok.tipe == "selisih")
    )
    assert selisih_log.qty == Decimal("5.00")
    assert selisih_log.referensi_tipe == "pengiriman"
    assert selisih_log.referensi_id == pengiriman.id
    assert selisih_log.catatan == "5 kg rusak"

    # Second partial shipment completes the request.
    _, pengiriman2 = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[{"barang_id": b1.id, "qty_kirim": 5}],
    )
    res2 = _konfirmasi(
        client,
        relawan_headers,
        pengiriman2.id,
        kode=pengiriman2.pin_verifikasi,
        items=[{"barang_id": b1.id, "qty_diterima": 5, "kondisi": "baik"}],
    )
    assert res2.status_code == 200, res2.text
    db.expire_all()
    assert db.get(PermintaanPosko, permintaan["id"]).status == "selesai"


def test_konfirmasi_validation_rbac_and_upload_errors(
    client, db, base_data, test_upload_dir, monkeypatch
):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    relawan2 = _create_relawan(db, "relawan2@test.id")
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")
    relawan2_headers = _login(client, "relawan2@test.id")

    _, pengiriman = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        items=[
            {"barang_id": b1.id, "qty_kirim": 10},
            {"barang_id": b2.id, "qty_kirim": 20},
        ],
    )
    pid = pengiriman.id
    valid_items = [
        {"barang_id": b1.id, "qty_diterima": 10, "kondisi": "baik"},
        {"barang_id": b2.id, "qty_diterima": 20, "kondisi": "baik"},
    ]

    # Non-owner / wrong role forbidden.
    assert (
        _konfirmasi(
            client,
            relawan2_headers,
            pid,
            kode=pengiriman.qr_token,
            items=valid_items,
        ).status_code
        == 403
    )
    assert (
        _konfirmasi(
            client,
            admin_headers,
            pid,
            kode=pengiriman.qr_token,
            items=valid_items,
        ).status_code
        == 403
    )

    # Wrong code -> 400 and PIN attempt persisted.
    wrong = "000000" if pengiriman.pin_verifikasi != "000000" else "111111"
    assert (
        _konfirmasi(
            client,
            relawan_headers,
            pid,
            kode=wrong,
            items=valid_items,
        ).status_code
        == 400
    )
    db.expire_all()
    assert db.get(Pengiriman, pid).pin_attempts == 1

    # Items validation.
    assert (
        _konfirmasi(
            client,
            relawan_headers,
            pid,
            kode=pengiriman.qr_token,
            items=[valid_items[0]],
        ).status_code
        == 400
    )
    assert (
        _konfirmasi(
            client,
            relawan_headers,
            pid,
            kode=pengiriman.qr_token,
            items=[
                *valid_items,
                {"barang_id": 999999, "qty_diterima": 1, "kondisi": "baik"},
            ],
        ).status_code
        == 400
    )
    assert (
        _konfirmasi(
            client,
            relawan_headers,
            pid,
            kode=pengiriman.qr_token,
            items=[
                valid_items[0],
                {"barang_id": b2.id, "qty_diterima": 21, "kondisi": "baik"},
            ],
        ).status_code
        == 400
    )
    assert (
        _konfirmasi(
            client,
            relawan_headers,
            pid,
            kode=pengiriman.qr_token,
            items=[
                {"barang_id": b1.id, "qty_diterima": -1, "kondisi": "baik"},
                valid_items[1],
            ],
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"{API}/pengiriman/{pid}/konfirmasi",
            headers=relawan_headers,
            data={
                "verifikasi_kode": pengiriman.qr_token,
                "lat_terima": "-0.9471",
                "lng_terima": "100.4172",
                "items_diterima": json.dumps(
                    [
                        valid_items[0],
                        {
                            "barang_id": b2.id,
                            "qty_diterima": 20,
                            "kondisi": "baik",
                        },
                        {
                            "barang_id": b2.id,
                            "qty_diterima": 19,
                            "kondisi": "baik",
                        },
                    ]
                ),
            },
            files={"foto_bukti": ("bukti.png", PNG_BYTES, "image/png")},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"{API}/pengiriman/{pid}/konfirmasi",
            headers=relawan_headers,
            data={
                "verifikasi_kode": pengiriman.qr_token,
                "lat_terima": "-0.9471",
                "lng_terima": "100.4172",
                "items_diterima": "bukan-json",
            },
            files={"foto_bukti": ("bukti.png", PNG_BYTES, "image/png")},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"{API}/pengiriman/{pid}/konfirmasi",
            headers=relawan_headers,
            data={
                "verifikasi_kode": pengiriman.qr_token,
                "lat_terima": "-0.9471",
                "lng_terima": "100.4172",
                "items_diterima": "[]",
            },
            files={"foto_bukti": ("bukti.png", PNG_BYTES, "image/png")},
        ).status_code
        == 422
    )

    # Invalid image bytes -> 400.
    assert (
        _konfirmasi(
            client,
            relawan_headers,
            pid,
            kode=pengiriman.qr_token,
            items=valid_items,
            foto=b"bukan gambar",
        ).status_code
        == 400
    )
    # Oversized upload -> 413.
    monkeypatch.setattr(settings, "MAX_UPLOAD_SIZE_MB", 1)
    oversized = PNG_BYTES + b"\x00" * (1024 * 1024)
    assert (
        _konfirmasi(
            client,
            relawan_headers,
            pid,
            kode=pengiriman.qr_token,
            items=valid_items,
            foto=oversized,
        ).status_code
        == 413
    )

    # No file saved and shipment remains in progress.
    assert list(test_upload_dir.iterdir()) == []
    db.expire_all()
    refreshed = db.get(Pengiriman, pid)
    assert refreshed.status == "dalam_perjalanan"
    assert db.scalar(select(func.count(DetailPengiriman.id))) == 2


def test_konfirmasi_pin_lockout_5x_and_expiry(
    client, db, base_data, test_upload_dir
):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    _, pengiriman = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        items=[{"barang_id": b1.id, "qty_kirim": 10}],
    )
    pid = pengiriman.id
    items = [{"barang_id": b1.id, "qty_diterima": 10, "kondisi": "baik"}]
    wrong = "000000" if pengiriman.pin_verifikasi != "000000" else "111111"

    for attempt in range(1, 5):
        res = _konfirmasi(
            client, relawan_headers, pid, kode=wrong, items=items
        )
        assert res.status_code == 400, (attempt, res.text)
        db.expire_all()
        row = db.get(Pengiriman, pid)
        assert row.pin_attempts == attempt
        assert row.pin_locked_until is None
        assert list(test_upload_dir.iterdir()) == []

    fifth = _konfirmasi(
        client, relawan_headers, pid, kode=wrong, items=items
    )
    assert fifth.status_code == 429, fifth.text
    db.expire_all()
    row = db.get(Pengiriman, pid)
    assert row.pin_attempts == 5
    assert row.pin_locked_until is not None
    locked_delta = row.pin_locked_until - utcnow()
    assert (
        timedelta(minutes=14)
        < locked_delta
        <= timedelta(minutes=15, seconds=1)
    )

    # Correct PIN is rejected while still locked.
    during_lock = _konfirmasi(
        client,
        relawan_headers,
        pid,
        kode=pengiriman.pin_verifikasi,
        items=items,
    )
    assert during_lock.status_code == 429
    db.expire_all()
    assert db.get(Pengiriman, pid).pin_attempts == 5

    # Simulate expiry, then correct PIN succeeds and resets counters.
    row = db.get(Pengiriman, pid)
    row.pin_locked_until = utcnow() - timedelta(minutes=1)
    db.commit()
    after_expiry = _konfirmasi(
        client,
        relawan_headers,
        pid,
        kode=pengiriman.pin_verifikasi,
        items=items,
    )
    assert after_expiry.status_code == 200, after_expiry.text
    db.expire_all()
    row = db.get(Pengiriman, pid)
    assert row.status == "terkirim_utuh"
    assert row.metode_verifikasi == "pin"
    assert row.pin_attempts == 0
    assert row.pin_locked_until is None
    assert len([p for p in test_upload_dir.iterdir() if p.is_file()]) == 1


# ---------------------------------------------------------------------------
# PATCH /pengiriman/{id}/retur
# ---------------------------------------------------------------------------
def test_retur_admin_stock_ledger_permintaan_and_rbac(client, db, base_data):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")
    _create_posko_user(db, posko.id, "posko1@test.id")
    posko_headers = _login(client, "posko1@test.id")

    permintaan = _create_permintaan(
        client,
        admin_headers,
        posko_id=posko.id,
        items=[
            {"barang_id": b1.id, "qty_minta": 20},
            {"barang_id": b2.id, "qty_minta": 50},
        ],
    )
    _, pengiriman = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[
            {"barang_id": b1.id, "qty_kirim": 20},
            {"barang_id": b2.id, "qty_kirim": 50},
        ],
    )
    pid = pengiriman.id

    # Non-admin forbidden, blank reason invalid, missing 404.
    for headers in (relawan_headers, posko_headers):
        assert (
            client.patch(
                f"{API}/pengiriman/{pid}/retur",
                headers=headers,
                json={"alasan_retur": "x"},
            ).status_code
            == 403
        )
    assert (
        client.patch(
            f"{API}/pengiriman/{pid}/retur",
            headers=admin_headers,
            json={"alasan_retur": "   "},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"{API}/pengiriman/99999/retur",
            headers=admin_headers,
            json={"alasan_retur": "x"},
        ).status_code
        == 404
    )

    res = client.patch(
        f"{API}/pengiriman/{pid}/retur",
        headers=admin_headers,
        json={"alasan_retur": "Barang sudah kembali ke gudang utama"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "gagal_retur"
    assert body["alasan_retur"] == "Barang sudah kembali ke gudang utama"
    assert body["tgl_retur"] is not None
    assert body["retur_oleh"] == base_data["admin"].id
    assert "qr_token" not in body
    assert "pin_verifikasi" not in body

    db.expire_all()
    assert db.get(PermintaanPosko, permintaan["id"]).status == "disetujui"
    b1_db = db.get(BarangLogistik, b1.id)
    b2_db = db.get(BarangLogistik, b2.id)
    assert b1_db.stok_gudang == Decimal("100.00")
    assert b1_db.stok_dalam_perjalanan == Decimal("0.00")
    assert b2_db.stok_gudang == Decimal("200.00")
    assert b2_db.stok_dalam_perjalanan == Decimal("0.00")
    assert db.scalar(select(func.count(StokPosko.id))) == 0
    retur_logs = list(
        db.scalars(
            select(LogMutasiStok)
            .where(LogMutasiStok.tipe == "retur")
            .order_by(LogMutasiStok.barang_id.asc())
        ).all()
    )
    assert len(retur_logs) == 2
    assert [row.qty for row in retur_logs] == [
        Decimal("20.00"),
        Decimal("50.00"),
    ]
    assert all(row.referensi_id == pid for row in retur_logs)
    assert all(row.user_id == base_data["admin"].id for row in retur_logs)

    # Final state rejects retur and confirmation.
    assert (
        client.patch(
            f"{API}/pengiriman/{pid}/retur",
            headers=admin_headers,
            json={"alasan_retur": "Retur kedua"},
        ).status_code
        == 409
    )
    assert (
        _konfirmasi(
            client,
            relawan_headers,
            pid,
            kode=pengiriman.pin_verifikasi,
            items=[
                {"barang_id": b1.id, "qty_diterima": 20, "kondisi": "baik"},
                {"barang_id": b2.id, "qty_diterima": 50, "kondisi": "baik"},
            ],
        ).status_code
        == 409
    )


# ---------------------------------------------------------------------------
# Race condition tests
# ---------------------------------------------------------------------------
def test_parallel_konfirmasi_only_one_succeeds(
    session_factory, base_data, test_upload_dir
):
    from fastapi.testclient import TestClient

    from app.core.database import get_db
    from app.main import app

    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1_id = base_data["barang1"].id
    barrier = threading.Barrier(2)

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as setup_client:
            admin_headers = _login(setup_client, "admin@test.id")
            relawan_headers = _login(setup_client, "relawan@test.id")
            permintaan = _create_permintaan(
                setup_client,
                admin_headers,
                posko_id=posko.id,
                items=[{"barang_id": b1_id, "qty_minta": 10}],
            )
            created = setup_client.post(
                f"{API}/pengiriman",
                headers=admin_headers,
                json={
                    "client_request_id": str(uuid.uuid4()),
                    "posko_id": posko.id,
                    "relawan_id": relawan.id,
                    "permintaan_id": permintaan["id"],
                    "items": [{"barang_id": b1_id, "qty_kirim": 10}],
                },
            )
            assert created.status_code == 201, created.text
            pid = created.json()["id"]

        setup_db = session_factory()
        try:
            qr_token = setup_db.get(Pengiriman, pid).qr_token
        finally:
            setup_db.close()

        items = [
            {"barang_id": b1_id, "qty_diterima": 7, "kondisi": "kurang"}
        ]

        def worker():
            barrier.wait(timeout=5)
            with TestClient(app) as worker_client:
                res = _konfirmasi(
                    worker_client,
                    relawan_headers,
                    pid,
                    kode=qr_token,
                    items=items,
                    catatan_selisih="3 kg kurang",
                )
            return res.status_code, res.json()

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(worker) for _ in range(2)]
            results = [f.result() for f in futures]
    finally:
        app.dependency_overrides.clear()

    statuses = sorted(code for code, _ in results)
    assert statuses == [200, 409], results

    verify = session_factory()
    try:
        pengiriman = verify.get(Pengiriman, pid)
        assert pengiriman.status == "terkirim_sebagian"
        assert verify.get(PermintaanPosko, permintaan["id"]).status == (
            "diproses_sebagian"
        )
        barang = verify.get(BarangLogistik, b1_id)
        assert barang.stok_gudang == Decimal("90.00")
        assert barang.stok_dalam_perjalanan == Decimal("0.00")
        stok = verify.scalar(
            select(StokPosko).where(
                StokPosko.posko_id == posko.id,
                StokPosko.barang_id == b1_id,
            )
        )
        assert stok.sisa_stok == Decimal("7.00")
        ledger = list(
            verify.scalars(
                select(LogMutasiStok).order_by(LogMutasiStok.id.asc())
            ).all()
        )
        assert [row.tipe for row in ledger] == ["keluar_kirim", "selisih"]
        assert ledger[1].qty == Decimal("3.00")
        files = [p.name for p in test_upload_dir.iterdir() if p.is_file()]
        assert len(files) == 1
        assert files[0] == pengiriman.foto_bukti
    finally:
        verify.close()


def test_parallel_konfirmasi_vs_retur_only_one_succeeds(
    session_factory, base_data, test_upload_dir
):
    from fastapi.testclient import TestClient

    from app.core.database import get_db
    from app.main import app

    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1_id = base_data["barang1"].id
    barrier = threading.Barrier(2)

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as setup_client:
            admin_headers = _login(setup_client, "admin@test.id")
            relawan_headers = _login(setup_client, "relawan@test.id")
            permintaan = _create_permintaan(
                setup_client,
                admin_headers,
                posko_id=posko.id,
                items=[{"barang_id": b1_id, "qty_minta": 10}],
            )
            created = setup_client.post(
                f"{API}/pengiriman",
                headers=admin_headers,
                json={
                    "client_request_id": str(uuid.uuid4()),
                    "posko_id": posko.id,
                    "relawan_id": relawan.id,
                    "permintaan_id": permintaan["id"],
                    "items": [{"barang_id": b1_id, "qty_kirim": 10}],
                },
            )
            assert created.status_code == 201, created.text
            pid = created.json()["id"]

        setup_db = session_factory()
        try:
            qr_token = setup_db.get(Pengiriman, pid).qr_token
        finally:
            setup_db.close()

        items = [
            {"barang_id": b1_id, "qty_diterima": 10, "kondisi": "baik"}
        ]

        def confirm_worker():
            barrier.wait(timeout=5)
            with TestClient(app) as worker_client:
                res = _konfirmasi(
                    worker_client,
                    relawan_headers,
                    pid,
                    kode=qr_token,
                    items=items,
                )
            return "konfirmasi", res.status_code

        def retur_worker():
            barrier.wait(timeout=5)
            with TestClient(app) as worker_client:
                res = worker_client.patch(
                    f"{API}/pengiriman/{pid}/retur",
                    headers=admin_headers,
                    json={"alasan_retur": "Barang kembali ke gudang"},
                )
            return "retur", res.status_code

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [
                executor.submit(confirm_worker),
                executor.submit(retur_worker),
            ]
            results = [f.result() for f in futures]
    finally:
        app.dependency_overrides.clear()

    statuses = sorted(code for _, code in results)
    assert statuses == [200, 409], results
    winner = next(name for name, code in results if code == 200)

    verify = session_factory()
    try:
        pengiriman = verify.get(Pengiriman, pid)
        barang = verify.get(BarangLogistik, b1_id)
        permintaan_row = verify.get(PermintaanPosko, permintaan["id"])
        assert barang.stok_dalam_perjalanan == Decimal("0.00")
        if winner == "konfirmasi":
            assert pengiriman.status == "terkirim_utuh"
            assert barang.stok_gudang == Decimal("90.00")
            assert permintaan_row.status == "selesai"
            stok = verify.scalar(
                select(StokPosko).where(
                    StokPosko.posko_id == posko.id,
                    StokPosko.barang_id == b1_id,
                )
            )
            assert stok.sisa_stok == Decimal("10.00")
            ledger_tipes = list(
                verify.scalars(
                    select(LogMutasiStok.tipe).order_by(LogMutasiStok.id.asc())
                ).all()
            )
            assert ledger_tipes == ["keluar_kirim"]
            files = [p for p in test_upload_dir.iterdir() if p.is_file()]
            assert len(files) == 1
        else:
            assert pengiriman.status == "gagal_retur"
            assert barang.stok_gudang == Decimal("100.00")
            assert permintaan_row.status == "disetujui"
            assert (
                verify.scalar(select(func.count(StokPosko.id))) == 0
            )
            ledger_tipes = list(
                verify.scalars(
                    select(LogMutasiStok.tipe).order_by(LogMutasiStok.id.asc())
                ).all()
            )
            assert ledger_tipes == ["keluar_kirim", "retur"]
            assert list(test_upload_dir.iterdir()) == []
    finally:
        verify.close()


def test_pengiriman_koordinat_posko_tersedia_saat_posko_nonaktif(
    client, db, base_data
):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    body, _ = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        items=[{"barang_id": b1.id, "qty_kirim": 5}],
    )
    pid = body["id"]

    posko.is_active = False
    db.commit()

    detail = client.get(f"{API}/pengiriman/{pid}", headers=relawan_headers)
    assert detail.status_code == 200, detail.text
    detail_body = detail.json()
    assert detail_body["posko_lat"] == -0.9471
    assert detail_body["posko_lng"] == 100.4172

    listing = client.get(f"{API}/pengiriman", headers=relawan_headers)
    assert listing.status_code == 200, listing.text
    listed = next(item for item in listing.json() if item["id"] == pid)
    assert listed["posko_lat"] == -0.9471
    assert listed["posko_lng"] == 100.4172


def test_konfirmasi_radius_gps_opsional(client, db, base_data, monkeypatch):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    body, _ = _create_pengiriman(
        client,
        db,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        items=[{"barang_id": b1.id, "qty_kirim": 10}],
    )
    pid = body["id"]

    kode_res = client.get(f"{API}/pengiriman/{pid}/kode", headers=admin_headers)
    assert kode_res.status_code == 200, kode_res.text
    pin = kode_res.json()["pin_verifikasi"]
    items = [{"barang_id": b1.id, "qty_diterima": 10, "kondisi": "baik"}]

    monkeypatch.setattr(settings, "DELIVERY_MAX_RADIUS_METERS", 100)

    outside = _konfirmasi(
        client,
        relawan_headers,
        pid,
        kode=pin,
        items=items,
        lat="-0.9500000",
        lng="100.4172000",
    )
    assert outside.status_code == 400, outside.text
    assert "meter" in outside.json()["detail"]

    db.expire_all()
    pengiriman = db.get(Pengiriman, pid)
    assert pengiriman is not None
    assert pengiriman.status == "dalam_perjalanan"

    inside = _konfirmasi(
        client,
        relawan_headers,
        pid,
        kode=pin,
        items=items,
        lat="-0.9472000",
        lng="100.4172000",
    )
    assert inside.status_code == 200, inside.text
    assert inside.json()["status"] == "terkirim_utuh"
