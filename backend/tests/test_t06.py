from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import threading
import uuid

from sqlalchemy import func, select

from app.core.security import hash_password
from app.models.master import Posko, User
from app.models.transaksi import DetailPermintaanPosko, PermintaanPosko

API = "/api/v1"


def _login(client, email: str) -> dict[str, str]:
    response = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": "secret"},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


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


def _payload(
    *,
    client_request_id: str | None = None,
    posko_id: int | None = None,
    items: list[dict] | None = None,
    catatan_lapangan: str | None = "Butuh segera",
    tag_urgensi: list[str] | None = None,
) -> dict:
    payload = {
        "client_request_id": client_request_id or str(uuid.uuid4()),
        "catatan_lapangan": catatan_lapangan,
        "tag_urgensi": tag_urgensi if tag_urgensi is not None else ["Air Bersih"],
        "items": items or [{"barang_id": 1, "qty_minta": 25}],
    }
    if posko_id is not None:
        payload["posko_id"] = posko_id
    return payload


def test_create_permintaan_posko_by_posko_and_admin(client, db, base_data):
    posko = base_data["posko"]
    posko2 = _create_second_posko(db)
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]
    _add_posko_user(db, posko.id, "posko1@test.id")

    posko_headers = _login(client, "posko1@test.id")
    admin_headers = _login(client, "admin@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    # Posko role: posko_id taken from token, payload may omit it.
    res = client.post(
        f"{API}/permintaan-posko",
        headers=posko_headers,
        json={
            "client_request_id": str(uuid.uuid4()),
            "catatan_lapangan": "  Air menipis  ",
            "tag_urgensi": [" Air Bersih ", "Medis"],
            "items": [
                {"barang_id": b2.id, "qty_minta": 100},
                {"barang_id": b1.id, "qty_minta": 25.5},
            ],
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["posko_id"] == posko.id
    assert body["nama_posko"] == "Posko Test"
    assert body["created_by"] == db.scalar(
        select(User.id).where(User.email == "posko1@test.id")
    )
    assert body["catatan_lapangan"] == "Air menipis"
    assert body["tag_urgensi"] == ["Air Bersih", "Medis"]
    assert body["status"] == "menunggu"
    assert body["diputuskan_oleh"] is None
    assert body["diputuskan_at"] is None
    assert body["alasan_tolak"] is None
    assert body["tgl_minta"].endswith("+00:00")
    assert [item["barang_id"] for item in body["items"]] == [b1.id, b2.id]
    assert body["items"][0]["nama_barang"] == "Beras"
    assert body["items"][0]["qty_minta"] == 25.5

    assert db.scalar(select(func.count(PermintaanPosko.id))) == 1
    assert db.scalar(select(func.count(DetailPermintaanPosko.id))) == 2

    # Posko cannot create a request for another posko.
    res_other = client.post(
        f"{API}/permintaan-posko",
        headers=posko_headers,
        json=_payload(
            posko_id=posko2.id,
            items=[{"barang_id": b1.id, "qty_minta": 5}],
        ),
    )
    assert res_other.status_code == 403

    # Relawan forbidden.
    assert (
        client.post(
            f"{API}/permintaan-posko",
            headers=relawan_headers,
            json=_payload(
                posko_id=posko.id,
                items=[{"barang_id": b1.id, "qty_minta": 5}],
            ),
        ).status_code
        == 403
    )

    # Admin must provide posko_id.
    res_admin_no_posko = client.post(
        f"{API}/permintaan-posko",
        headers=admin_headers,
        json=_payload(items=[{"barang_id": b1.id, "qty_minta": 5}]),
    )
    assert res_admin_no_posko.status_code == 422

    # Admin may create on behalf of any active posko.
    res_admin = client.post(
        f"{API}/permintaan-posko",
        headers=admin_headers,
        json=_payload(
            posko_id=posko2.id,
            items=[{"barang_id": b1.id, "qty_minta": 10}],
            catatan_lapangan=None,
            tag_urgensi=[],
        ),
    )
    assert res_admin.status_code == 201, res_admin.text
    admin_body = res_admin.json()
    assert admin_body["posko_id"] == posko2.id
    assert admin_body["catatan_lapangan"] is None
    assert admin_body["tag_urgensi"] is None


def test_create_permintaan_validation_errors(client, db, base_data):
    posko = base_data["posko"]
    b1 = base_data["barang1"]
    b_inactive = base_data["barang_inactive"]
    admin_headers = _login(client, "admin@test.id")

    def post(payload: dict):
        return client.post(
            f"{API}/permintaan-posko", headers=admin_headers, json=payload
        )

    # Invalid UUID.
    assert (
        post(_payload(posko_id=posko.id, client_request_id="not-a-uuid")).status_code
        == 422
    )
    # Empty items.
    assert (
        post(
            {
                "client_request_id": str(uuid.uuid4()),
                "posko_id": posko.id,
                "items": [],
            }
        ).status_code
        == 422
    )
    # Duplicate barang.
    assert (
        post(
            _payload(
                posko_id=posko.id,
                items=[
                    {"barang_id": b1.id, "qty_minta": 5},
                    {"barang_id": b1.id, "qty_minta": 6},
                ],
            )
        ).status_code
        == 422
    )
    # Non-positive qty.
    assert (
        post(
            _payload(
                posko_id=posko.id,
                items=[{"barang_id": b1.id, "qty_minta": 0}],
            )
        ).status_code
        == 422
    )
    # Blank tag.
    assert (
        post(
            _payload(
                posko_id=posko.id,
                items=[{"barang_id": b1.id, "qty_minta": 5}],
                tag_urgensi=["  "],
            )
        ).status_code
        == 422
    )
    # Missing posko.
    assert (
        post(
            _payload(
                posko_id=99999,
                items=[{"barang_id": b1.id, "qty_minta": 5}],
            )
        ).status_code
        == 404
    )
    # Inactive posko.
    posko.is_active = False
    db.commit()
    assert (
        post(
            _payload(
                posko_id=posko.id,
                items=[{"barang_id": b1.id, "qty_minta": 5}],
            )
        ).status_code
        == 400
    )
    posko.is_active = True
    db.commit()
    # Missing barang.
    assert (
        post(
            _payload(
                posko_id=posko.id,
                items=[{"barang_id": 99999, "qty_minta": 5}],
            )
        ).status_code
        == 404
    )
    # Inactive barang.
    assert (
        post(
            _payload(
                posko_id=posko.id,
                items=[{"barang_id": b_inactive.id, "qty_minta": 5}],
            )
        ).status_code
        == 400
    )
    assert db.scalar(select(func.count(PermintaanPosko.id))) == 0


def test_create_permintaan_idempotent_and_hash_conflict(client, db, base_data):
    posko = base_data["posko"]
    b1 = base_data["barang1"]
    admin_headers = _login(client, "admin@test.id")
    client_request_id = str(uuid.uuid4())
    payload = _payload(
        posko_id=posko.id,
        client_request_id=client_request_id,
        items=[{"barang_id": b1.id, "qty_minta": 12}],
    )

    first = client.post(
        f"{API}/permintaan-posko", headers=admin_headers, json=payload
    )
    assert first.status_code == 201, first.text

    replay = client.post(
        f"{API}/permintaan-posko", headers=admin_headers, json=payload
    )
    assert replay.status_code == 200, replay.text
    assert replay.json()["id"] == first.json()["id"]
    assert db.scalar(select(func.count(PermintaanPosko.id))) == 1
    assert db.scalar(select(func.count(DetailPermintaanPosko.id))) == 1

    # Same client_request_id with different payload -> 409.
    conflict = client.post(
        f"{API}/permintaan-posko",
        headers=admin_headers,
        json=_payload(
            posko_id=posko.id,
            client_request_id=client_request_id,
            items=[{"barang_id": b1.id, "qty_minta": 13}],
        ),
    )
    assert conflict.status_code == 409
    assert db.scalar(select(func.count(PermintaanPosko.id))) == 1


def test_create_permintaan_parallel_same_request_id(session_factory, base_data):
    """Simulate parallel inserts with the same (created_by, client_request_id)."""
    from fastapi.testclient import TestClient

    from app.core.database import get_db
    from app.main import app

    posko = base_data["posko"]
    b1 = base_data["barang1"]
    admin_id = base_data["admin"].id
    client_request_id = str(uuid.uuid4())
    barrier = threading.Barrier(2)

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as test_client:
            headers = _login(test_client, "admin@test.id")
            payload = _payload(
                posko_id=posko.id,
                client_request_id=client_request_id,
                items=[{"barang_id": b1.id, "qty_minta": 7}],
            )

            def worker():
                barrier.wait(timeout=5)
                with TestClient(app) as worker_client:
                    res = worker_client.post(
                        f"{API}/permintaan-posko", headers=headers, json=payload
                    )
                return res.status_code, res.json()

            with ThreadPoolExecutor(max_workers=2) as executor:
                results = [f.result() for f in [
                    executor.submit(worker), executor.submit(worker)
                ]]
    finally:
        app.dependency_overrides.clear()

    statuses = sorted(code for code, _ in results)
    assert statuses == [200, 201]
    ids = {body["id"] for _, body in results}
    assert len(ids) == 1

    verify = session_factory()
    try:
        rows = list(
            verify.scalars(
                select(PermintaanPosko).where(
                    PermintaanPosko.created_by == admin_id,
                    PermintaanPosko.client_request_id == client_request_id,
                )
            ).all()
        )
        assert len(rows) == 1
        assert verify.scalar(select(func.count(DetailPermintaanPosko.id))) == 1
    finally:
        verify.close()


def test_list_and_detail_permintaan_rbac_and_filters(client, db, base_data):
    posko1 = base_data["posko"]
    posko2 = _create_second_posko(db)
    b1 = base_data["barang1"]
    _add_posko_user(db, posko1.id, "posko1@test.id")
    _add_posko_user(db, posko2.id, "posko2@test.id")

    admin_headers = _login(client, "admin@test.id")
    posko1_headers = _login(client, "posko1@test.id")
    posko2_headers = _login(client, "posko2@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    r1 = client.post(
        f"{API}/permintaan-posko",
        headers=posko1_headers,
        json=_payload(
            items=[{"barang_id": b1.id, "qty_minta": 5}],
            catatan_lapangan="req1",
        ),
    )
    r2 = client.post(
        f"{API}/permintaan-posko",
        headers=posko2_headers,
        json=_payload(
            items=[{"barang_id": b1.id, "qty_minta": 8}],
            catatan_lapangan="req2",
        ),
    )
    assert r1.status_code == 201 and r2.status_code == 201
    id1 = r1.json()["id"]
    id2 = r2.json()["id"]

    # Approve r1 to test status filter.
    approve = client.patch(
        f"{API}/permintaan-posko/{id1}/keputusan",
        headers=admin_headers,
        json={"keputusan": "disetujui"},
    )
    assert approve.status_code == 200

    # Admin sees all.
    res_admin = client.get(f"{API}/permintaan-posko", headers=admin_headers)
    assert res_admin.status_code == 200
    admin_items = res_admin.json()
    assert {item["id"] for item in admin_items} == {id1, id2}
    assert {item["nama_posko"] for item in admin_items} == {
        "Posko Test",
        "Posko Kedua",
    }

    # Posko only sees own.
    res_posko1 = client.get(f"{API}/permintaan-posko", headers=posko1_headers)
    assert res_posko1.status_code == 200
    assert [item["id"] for item in res_posko1.json()] == [id1]

    # Status filter.
    res_pending = client.get(
        f"{API}/permintaan-posko",
        headers=admin_headers,
        params={"status": "menunggu"},
    )
    assert [item["id"] for item in res_pending.json()] == [id2]
    res_disetujui = client.get(
        f"{API}/permintaan-posko",
        headers=admin_headers,
        params={"status": "disetujui"},
    )
    assert [item["id"] for item in res_disetujui.json()] == [id1]
    assert (
        client.get(
            f"{API}/permintaan-posko",
            headers=admin_headers,
            params={"status": "unknown"},
        ).status_code
        == 422
    )

    # Relawan forbidden.
    assert (
        client.get(f"{API}/permintaan-posko", headers=relawan_headers).status_code
        == 403
    )

    # Detail: owner posko & admin allowed, other posko & relawan forbidden.
    assert (
        client.get(f"{API}/permintaan-posko/{id1}", headers=posko1_headers).status_code
        == 200
    )
    assert (
        client.get(f"{API}/permintaan-posko/{id1}", headers=posko2_headers).status_code
        == 403
    )
    assert (
        client.get(f"{API}/permintaan-posko/{id1}", headers=admin_headers).status_code
        == 200
    )
    assert (
        client.get(f"{API}/permintaan-posko/{id1}", headers=relawan_headers).status_code
        == 403
    )
    assert (
        client.get(f"{API}/permintaan-posko/99999", headers=admin_headers).status_code
        == 404
    )


def test_keputusan_permintaan_flow_and_rbac(client, db, base_data):
    posko = base_data["posko"]
    b1 = base_data["barang1"]
    _add_posko_user(db, posko.id, "posko1@test.id")
    admin_headers = _login(client, "admin@test.id")
    posko_headers = _login(client, "posko1@test.id")
    relawan_headers = _login(client, "relawan@test.id")

    created = client.post(
        f"{API}/permintaan-posko",
        headers=posko_headers,
        json=_payload(items=[{"barang_id": b1.id, "qty_minta": 5}]),
    )
    assert created.status_code == 201
    permintaan_id = created.json()["id"]

    # Non-admin forbidden.
    for headers in (posko_headers, relawan_headers):
        assert (
            client.patch(
                f"{API}/permintaan-posko/{permintaan_id}/keputusan",
                headers=headers,
                json={"keputusan": "disetujui"},
            ).status_code
            == 403
        )

    # Reject without alasan -> 422.
    res_no_reason = client.patch(
        f"{API}/permintaan-posko/{permintaan_id}/keputusan",
        headers=admin_headers,
        json={"keputusan": "ditolak", "alasan_tolak": "   "},
    )
    assert res_no_reason.status_code == 422

    # Invalid keputusan -> 422.
    assert (
        client.patch(
            f"{API}/permintaan-posko/{permintaan_id}/keputusan",
            headers=admin_headers,
            json={"keputusan": "selesai"},
        ).status_code
        == 422
    )

    # Approve.
    approved = client.patch(
        f"{API}/permintaan-posko/{permintaan_id}/keputusan",
        headers=admin_headers,
        json={"keputusan": "disetujui", "alasan_tolak": "diabaikan"},
    )
    assert approved.status_code == 200, approved.text
    body = approved.json()
    assert body["status"] == "disetujui"
    assert body["diputuskan_oleh"] == base_data["admin"].id
    assert body["diputuskan_at"].endswith("+00:00")
    assert body["alasan_tolak"] is None

    # Already decided -> 409.
    assert (
        client.patch(
            f"{API}/permintaan-posko/{permintaan_id}/keputusan",
            headers=admin_headers,
            json={"keputusan": "ditolak", "alasan_tolak": "telat"},
        ).status_code
        == 409
    )

    # Second request: reject with alasan.
    created2 = client.post(
        f"{API}/permintaan-posko",
        headers=posko_headers,
        json=_payload(items=[{"barang_id": b1.id, "qty_minta": 6}]),
    )
    permintaan2_id = created2.json()["id"]
    rejected = client.patch(
        f"{API}/permintaan-posko/{permintaan2_id}/keputusan",
        headers=admin_headers,
        json={"keputusan": "ditolak", "alasan_tolak": "Stok gudang kosong"},
    )
    assert rejected.status_code == 200, rejected.text
    rejected_body = rejected.json()
    assert rejected_body["status"] == "ditolak"
    assert rejected_body["alasan_tolak"] == "Stok gudang kosong"
    assert rejected_body["diputuskan_oleh"] == base_data["admin"].id

    # Missing request -> 404.
    assert (
        client.patch(
            f"{API}/permintaan-posko/99999/keputusan",
            headers=admin_headers,
            json={"keputusan": "disetujui"},
        ).status_code
        == 404
    )
