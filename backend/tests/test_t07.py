from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import threading
import uuid

from sqlalchemy import func, select

from app.models.audit import AiAllocationLog, LogMutasiStok
from app.models.master import BarangLogistik, Posko, User
from app.models.transaksi import (
    DetailPengiriman,
    DetailPermintaanPosko,
    Pengiriman,
    PermintaanPosko,
)

API = "/api/v1"


def _login(client, email: str) -> dict[str, str]:
    response = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": "secret"},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _create_permintaan(
    client,
    headers: dict[str, str],
    *,
    posko_id: int,
    items: list[dict],
    approve: bool = True,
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
    if approve:
        approved = client.patch(
            f"{API}/permintaan-posko/{body['id']}/keputusan",
            headers=headers,
            json={"keputusan": "disetujui"},
        )
        assert approved.status_code == 200, approved.text
        body = approved.json()
    return body


def _pengiriman_payload(
    *,
    posko_id: int,
    relawan_id: int,
    items: list[dict],
    permintaan_id: int | None = None,
    client_request_id: str | None = None,
    alasan_override: str | None = None,
) -> dict:
    payload = {
        "client_request_id": client_request_id or str(uuid.uuid4()),
        "posko_id": posko_id,
        "relawan_id": relawan_id,
        "alasan_override": alasan_override,
        "items": items,
    }
    if permintaan_id is not None:
        payload["permintaan_id"] = permintaan_id
    return payload


def test_create_pengiriman_happy_path_and_stock_ledger(client, db, base_data):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]
    admin_headers = _login(client, "admin@test.id")

    permintaan = _create_permintaan(
        client,
        admin_headers,
        posko_id=posko.id,
        items=[
            {"barang_id": b1.id, "qty_minta": 30},
            {"barang_id": b2.id, "qty_minta": 50},
        ],
    )
    payload = _pengiriman_payload(
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[
            {"barang_id": b2.id, "qty_kirim": 20},
            {"barang_id": b1.id, "qty_kirim": 12.5},
        ],
    )
    res = client.post(f"{API}/pengiriman", headers=admin_headers, json=payload)
    assert res.status_code == 201, res.text
    body = res.json()

    assert body["permintaan_id"] == permintaan["id"]
    assert body["posko_id"] == posko.id
    assert body["nama_posko"] == "Posko Test"
    assert body["posko_lat"] == -0.9471
    assert body["posko_lng"] == 100.4172
    assert body["relawan_id"] == relawan.id
    assert body["admin_id"] == base_data["admin"].id
    assert body["status"] == "dalam_perjalanan"
    assert body["kode_trx"].startswith("TRX-")
    assert body["kode_trx"].endswith(f"-{body['id']:05d}")
    assert len(body["kode_trx"]) == 4 + 8 + 1 + 5
    assert body["is_override"] is False
    assert body["alasan_override"] is None
    assert body["tgl_kirim"].endswith("+00:00")
    assert [item["barang_id"] for item in body["items"]] == [b1.id, b2.id]
    assert body["items"][0]["nama_barang"] == "Beras"
    assert body["items"][0]["qty_kirim"] == 12.5
    assert body["items"][0]["qty_diterima"] is None
    # Sensitive fields must not be exposed.
    assert "qr_token" not in body
    assert "pin_verifikasi" not in body

    db.expire_all()
    db.refresh(b1)
    db.refresh(b2)
    assert b1.stok_gudang == Decimal("87.50")
    assert b1.stok_dalam_perjalanan == Decimal("12.50")
    assert b2.stok_gudang == Decimal("180.00")
    assert b2.stok_dalam_perjalanan == Decimal("20.00")

    pengiriman = db.get(Pengiriman, body["id"])
    assert pengiriman is not None
    assert len(pengiriman.qr_token) <= 64
    assert len(pengiriman.pin_verifikasi) == 6
    assert pengiriman.pin_verifikasi.isdigit()
    assert pengiriman.request_hash == db.scalar(
        select(Pengiriman.request_hash).where(Pengiriman.id == pengiriman.id)
    )

    ledger_rows = list(
        db.scalars(
            select(LogMutasiStok)
            .where(LogMutasiStok.referensi_tipe == "pengiriman")
            .order_by(LogMutasiStok.barang_id.asc())
        ).all()
    )
    assert len(ledger_rows) == 2
    assert all(row.tipe == "keluar_kirim" for row in ledger_rows)
    assert ledger_rows[0].qty == Decimal("12.50")
    assert ledger_rows[0].referensi_id == pengiriman.id

    allocation = db.scalar(
        select(AiAllocationLog).where(
            AiAllocationLog.pengiriman_id == pengiriman.id
        )
    )
    assert allocation is not None
    assert allocation.is_override is False
    assert allocation.posko_id == posko.id
    assert allocation.skor_urgensi == Decimal("85.00")
    assert allocation.rincian_bobot_json["s_defisit"] == 100.0
    assert allocation.rekomendasi_json["posko_terpilih_id"] == posko.id
    assert allocation.rekomendasi_json["peringkat"][0]["posko_id"] == posko.id
    assert allocation.rekomendasi_json["peringkat"][0]["rincian_defisit"]
    assert len(allocation.rekomendasi_json["peringkat"][0]["rincian_defisit"]) == 2


def test_create_pengiriman_idempotent_and_hash_conflict(client, db, base_data):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")

    client_request_id = str(uuid.uuid4())
    payload = _pengiriman_payload(
        posko_id=posko.id,
        relawan_id=relawan.id,
        client_request_id=client_request_id,
        items=[{"barang_id": b1.id, "qty_kirim": 5}],
    )
    first = client.post(f"{API}/pengiriman", headers=admin_headers, json=payload)
    assert first.status_code == 201, first.text

    replay = client.post(f"{API}/pengiriman", headers=admin_headers, json=payload)
    assert replay.status_code == 200, replay.text
    assert replay.json()["id"] == first.json()["id"]
    assert db.scalar(select(func.count(Pengiriman.id))) == 1
    assert db.scalar(select(func.count(DetailPengiriman.id))) == 1
    assert db.scalar(select(func.count(LogMutasiStok.id))) == 1
    assert db.scalar(select(func.count(AiAllocationLog.id))) == 1

    db.expire_all()
    b1 = db.get(BarangLogistik, base_data["barang1"].id)
    assert b1.stok_gudang == Decimal("95.00")
    assert b1.stok_dalam_perjalanan == Decimal("5.00")

    conflict = client.post(
        f"{API}/pengiriman",
        headers=admin_headers,
        json=_pengiriman_payload(
            posko_id=posko.id,
            relawan_id=relawan.id,
            client_request_id=client_request_id,
            items=[{"barang_id": b1.id, "qty_kirim": 6}],
        ),
    )
    assert conflict.status_code == 409
    assert db.scalar(select(func.count(Pengiriman.id))) == 1


def test_create_pengiriman_without_permintaan_and_override_scoring(
    client, db, base_data
):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")

    # Add a second posko with higher urgency score (more occupants).
    posko2 = Posko(
        nama_posko="Posko Mendesak",
        alamat="Alamat Posko Mendesak",
        lat=Decimal("-0.9300000"),
        lng=Decimal("100.4100000"),
        kapasitas_jiwa=100,
        jml_pengungsi=100,
        is_active=True,
    )
    db.add(posko2)
    db.commit()

    res = client.post(
        f"{API}/pengiriman",
        headers=admin_headers,
        json=_pengiriman_payload(
            posko_id=posko.id,
            relawan_id=relawan.id,
            alasan_override="Pertimbangan akses jalan",
            items=[{"barang_id": b1.id, "qty_kirim": 7}],
        ),
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["permintaan_id"] is None
    assert body["is_override"] is True
    assert body["alasan_override"] == "Pertimbangan akses jalan"
    assert body["kode_trx"] is not None

    allocation = db.scalar(
        select(AiAllocationLog).where(
            AiAllocationLog.pengiriman_id == body["id"]
        )
    )
    assert allocation.is_override is True
    assert allocation.alasan_override == "Pertimbangan akses jalan"
    assert allocation.rekomendasi_json["posko_rekomendasi_id"] == posko2.id
    assert allocation.rekomendasi_json["peringkat"][0]["posko_id"] == posko2.id

    # Selecting the top-ranked posko is not override.
    res2 = client.post(
        f"{API}/pengiriman",
        headers=admin_headers,
        json=_pengiriman_payload(
            posko_id=posko2.id,
            relawan_id=relawan.id,
            items=[{"barang_id": b1.id, "qty_kirim": 3}],
        ),
    )
    assert res2.status_code == 201, res2.text
    assert res2.json()["is_override"] is False


def test_create_pengiriman_partial_and_sisa_permintaan(client, db, base_data):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")

    permintaan = _create_permintaan(
        client,
        admin_headers,
        posko_id=posko.id,
        items=[{"barang_id": b1.id, "qty_minta": 100}],
    )

    first = client.post(
        f"{API}/pengiriman",
        headers=admin_headers,
        json=_pengiriman_payload(
            posko_id=posko.id,
            relawan_id=relawan.id,
            permintaan_id=permintaan["id"],
            items=[{"barang_id": b1.id, "qty_kirim": 60}],
        ),
    )
    assert first.status_code == 201, first.text

    over = client.post(
        f"{API}/pengiriman",
        headers=admin_headers,
        json=_pengiriman_payload(
            posko_id=posko.id,
            relawan_id=relawan.id,
            permintaan_id=permintaan["id"],
            items=[{"barang_id": b1.id, "qty_kirim": 41}],
        ),
    )
    assert over.status_code == 400

    second = client.post(
        f"{API}/pengiriman",
        headers=admin_headers,
        json=_pengiriman_payload(
            posko_id=posko.id,
            relawan_id=relawan.id,
            permintaan_id=permintaan["id"],
            items=[{"barang_id": b1.id, "qty_kirim": 40}],
        ),
    )
    assert second.status_code == 201, second.text
    assert db.scalar(select(func.count(Pengiriman.id))) == 2


def test_create_pengiriman_validation_errors(client, db, base_data):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    b_inactive = base_data["barang_inactive"]
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    payload = _pengiriman_payload(
        posko_id=posko.id,
        relawan_id=relawan.id,
        items=[{"barang_id": b1.id, "qty_kirim": 5}],
    )

    # Relawan role forbidden.
    assert (
        client.post(
            f"{API}/pengiriman", headers=relawan_headers, json=payload
        ).status_code
        == 403
    )
    # Invalid UUID.
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json={**payload, "client_request_id": "not-a-uuid"},
        ).status_code
        == 422
    )
    # Duplicate barang / non-positive qty / empty items.
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko.id,
                relawan_id=relawan.id,
                items=[
                    {"barang_id": b1.id, "qty_kirim": 5},
                    {"barang_id": b1.id, "qty_kirim": 6},
                ],
            ),
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko.id,
                relawan_id=relawan.id,
                items=[{"barang_id": b1.id, "qty_kirim": 0}],
            ),
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko.id,
                relawan_id=relawan.id,
                items=[],
            ),
        ).status_code
        == 422
    )
    # Missing posko / relawan.
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=99999,
                relawan_id=relawan.id,
                items=[{"barang_id": b1.id, "qty_kirim": 5}],
            ),
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko.id,
                relawan_id=99999,
                items=[{"barang_id": b1.id, "qty_kirim": 5}],
            ),
        ).status_code
        == 404
    )
    # Admin is not a relawan.
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko.id,
                relawan_id=base_data["admin"].id,
                items=[{"barang_id": b1.id, "qty_kirim": 5}],
            ),
        ).status_code
        == 404
    )
    # Inactive relawan.
    relawan.is_active = False
    db.commit()
    assert (
        client.post(
            f"{API}/pengiriman", headers=admin_headers, json=payload
        ).status_code
        == 400
    )
    relawan.is_active = True
    db.commit()
    # Insufficient gudang stock.
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko.id,
                relawan_id=relawan.id,
                items=[{"barang_id": b1.id, "qty_kirim": 500}],
            ),
        ).status_code
        == 400
    )
    # Inactive barang.
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko.id,
                relawan_id=relawan.id,
                items=[{"barang_id": b_inactive.id, "qty_kirim": 1}],
            ),
        ).status_code
        == 400
    )

    # Permintaan not yet approved -> 409.
    pending = _create_permintaan(
        client,
        admin_headers,
        posko_id=posko.id,
        items=[{"barang_id": b1.id, "qty_minta": 10}],
        approve=False,
    )
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko.id,
                relawan_id=relawan.id,
                permintaan_id=pending["id"],
                items=[{"barang_id": b1.id, "qty_kirim": 5}],
            ),
        ).status_code
        == 409
    )

    # Permintaan belongs to another posko -> 400.
    posko2 = Posko(
        nama_posko="Posko Lain",
        alamat="Alamat Lain",
        lat=Decimal("-0.9200000"),
        lng=Decimal("100.4300000"),
        kapasitas_jiwa=100,
        jml_pengungsi=10,
        is_active=True,
    )
    db.add(posko2)
    db.commit()
    approved = _create_permintaan(
        client,
        admin_headers,
        posko_id=posko.id,
        items=[{"barang_id": b1.id, "qty_minta": 10}],
    )
    assert (
        client.post(
            f"{API}/pengiriman",
            headers=admin_headers,
            json=_pengiriman_payload(
                posko_id=posko2.id,
                relawan_id=relawan.id,
                permintaan_id=approved["id"],
                items=[{"barang_id": b1.id, "qty_kirim": 5}],
            ),
        ).status_code
        == 400
    )

    assert db.scalar(select(func.count(Pengiriman.id))) == 0
    assert db.scalar(select(func.count(DetailPengiriman.id))) == 0
    db.expire_all()
    b1 = db.get(BarangLogistik, base_data["barang1"].id)
    assert b1.stok_gudang == Decimal("100.00")
    assert b1.stok_dalam_perjalanan == Decimal("0.00")


def test_create_pengiriman_parallel_same_permintaan_max_one_passes(
    session_factory, base_data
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
            headers = _login(setup_client, "admin@test.id")
            permintaan = _create_permintaan(
                setup_client,
                headers,
                posko_id=posko.id,
                items=[{"barang_id": b1_id, "qty_minta": 100}],
            )

            def worker():
                barrier.wait(timeout=5)
                with TestClient(app) as worker_client:
                    res = worker_client.post(
                        f"{API}/pengiriman",
                        headers=headers,
                        json=_pengiriman_payload(
                            posko_id=posko.id,
                            relawan_id=relawan.id,
                            permintaan_id=permintaan["id"],
                            items=[{"barang_id": b1_id, "qty_kirim": 100}],
                        ),
                    )
                return res.status_code, res.json()

            with ThreadPoolExecutor(max_workers=2) as executor:
                futures = [executor.submit(worker) for _ in range(2)]
                results = [f.result() for f in futures]
    finally:
        app.dependency_overrides.clear()

    statuses = sorted(code for code, _ in results)
    assert statuses == [201, 400], results
    assert sum(1 for code, _ in results if code == 201) == 1

    verify = session_factory()
    try:
        assert verify.scalar(select(func.count(Pengiriman.id))) == 1
        assert verify.scalar(select(func.count(DetailPengiriman.id))) == 1
        barang = verify.get(BarangLogistik, b1_id)
        assert barang.stok_gudang == Decimal("0.00")
        assert barang.stok_dalam_perjalanan == Decimal("100.00")
        assert verify.scalar(select(func.count(LogMutasiStok.id))) == 1
        assert verify.scalar(select(func.count(AiAllocationLog.id))) == 1
        assert verify.scalar(select(func.count(PermintaanPosko.id))) == 1
        assert verify.scalar(select(func.count(DetailPermintaanPosko.id))) == 1
    finally:
        verify.close()


def test_create_pengiriman_tied_top_score_is_not_override(client, db, base_data):
    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")

    # Identical capacity/occupancy/deficit => identical top score with base posko.
    posko2 = Posko(
        nama_posko="Posko Seri",
        alamat="Alamat Posko Seri",
        lat=Decimal("-0.9400000"),
        lng=Decimal("100.4200000"),
        kapasitas_jiwa=posko.kapasitas_jiwa,
        jml_pengungsi=posko.jml_pengungsi,
        is_active=True,
    )
    db.add(posko2)
    db.commit()

    # Save with higher id (not first by id) should still not be override.
    res = client.post(
        f"{API}/pengiriman",
        headers=admin_headers,
        json=_pengiriman_payload(
            posko_id=posko2.id,
            relawan_id=relawan.id,
            items=[{"barang_id": b1.id, "qty_kirim": 4}],
        ),
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["is_override"] is False

    allocation = db.scalar(
        select(AiAllocationLog).where(
            AiAllocationLog.pengiriman_id == body["id"]
        )
    )
    assert allocation.is_override is False
    assert set(allocation.rekomendasi_json["posko_rekomendasi_ids"]) == {
        posko.id,
        posko2.id,
    }


def test_create_pengiriman_parallel_same_client_request_id(
    session_factory, base_data
):
    from fastapi.testclient import TestClient

    from app.core.database import get_db
    from app.main import app

    posko = base_data["posko"]
    relawan = base_data["relawan"]
    b1_id = base_data["barang1"].id
    barrier = threading.Barrier(2)
    client_request_id = str(uuid.uuid4())

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as setup_client:
            headers = _login(setup_client, "admin@test.id")

            def worker():
                barrier.wait(timeout=5)
                with TestClient(app) as worker_client:
                    res = worker_client.post(
                        f"{API}/pengiriman",
                        headers=headers,
                        json=_pengiriman_payload(
                            posko_id=posko.id,
                            relawan_id=relawan.id,
                            client_request_id=client_request_id,
                            items=[{"barang_id": b1_id, "qty_kirim": 5}],
                        ),
                    )
                return res.status_code, res.json()

            with ThreadPoolExecutor(max_workers=2) as executor:
                futures = [executor.submit(worker) for _ in range(2)]
                results = [f.result() for f in futures]
    finally:
        app.dependency_overrides.clear()

    statuses = sorted(code for code, _ in results)
    assert statuses == [200, 201], results
    ids = {body["id"] for _, body in results}
    assert len(ids) == 1

    verify = session_factory()
    try:
        assert verify.scalar(select(func.count(Pengiriman.id))) == 1
        assert verify.scalar(select(func.count(DetailPengiriman.id))) == 1
        assert verify.scalar(select(func.count(LogMutasiStok.id))) == 1
        assert verify.scalar(select(func.count(AiAllocationLog.id))) == 1
        barang = verify.get(BarangLogistik, b1_id)
        assert barang.stok_gudang == Decimal("95.00")
        assert barang.stok_dalam_perjalanan == Decimal("5.00")
    finally:
        verify.close()
