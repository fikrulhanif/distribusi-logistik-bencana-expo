import json
import uuid
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.core.config import settings
from app.core.idempotency import canonical_json_hash
from app.models.audit import LogMutasiStok
from app.models.master import BarangLogistik, StokPosko
from app.models.transaksi import DetailTransaksiMasuk, TransaksiMasuk
from app.services.file_service import (
    UploadTooLargeError,
    UploadValidationError,
    delete_upload,
    save_validated_image,
    validate_image_bytes,
)
from app.services.stock_service import (
    InsufficientStockError,
    StockError,
    konfirmasi_stok_terima,
    lock_barang_rows,
    potong_stok_pengiriman,
    retur_stok_pengiriman,
    sesuaikan_stok,
    tambah_stok_masuk,
)

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00" * 32
WEBP_BYTES = (
    b"RIFF" + (8).to_bytes(4, "little") + b"WEBP" + b"\x00" * 16
)
API = "/api/v1"


def _login(client, email: str) -> dict[str, str]:
    response = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": "secret"},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _donasi_form(
    base_data,
    *,
    client_request_id: str,
    items: list[dict],
    catatan: str | None = "Donasi uji",
) -> dict[str, str]:
    form = {
        "client_request_id": client_request_id,
        "donatur_id": str(base_data["donatur"].id),
        "items": json.dumps(items),
    }
    if catatan is not None:
        form["catatan"] = catatan
    return form


# ---------------------------------------------------------------------------
# Upload & idempotency helper unit tests
# ---------------------------------------------------------------------------
def test_validate_image_bytes_accepts_valid_formats():
    for data, extension, media_type in (
        (PNG_BYTES, "png", "image/png"),
        (JPEG_BYTES, "jpg", "image/jpeg"),
        (WEBP_BYTES, "webp", "image/webp"),
    ):
        result = validate_image_bytes(data, max_size_mb=5)
        assert result.extension == extension
        assert result.media_type == media_type
        assert len(result.sha256) == 64


def test_validate_image_bytes_rejects_invalid_and_oversized():
    with pytest.raises(UploadValidationError):
        validate_image_bytes(b"bukan gambar", max_size_mb=5)
    with pytest.raises(UploadValidationError):
        validate_image_bytes(b"", max_size_mb=5)
    oversized = PNG_BYTES + b"\x00" * (1024 * 1024)
    with pytest.raises(UploadTooLargeError):
        validate_image_bytes(oversized, max_size_mb=1)


def test_save_and_delete_validated_image_uses_uuid_v4(test_upload_dir):
    image = validate_image_bytes(PNG_BYTES, max_size_mb=5)
    filename = save_validated_image(image)
    name, extension = filename.rsplit(".", 1)
    assert extension == "png"
    assert uuid.UUID(name).version == 4
    path = test_upload_dir / filename
    assert path.read_bytes() == PNG_BYTES
    delete_upload(filename)
    assert not path.exists()


def test_canonical_json_hash_is_deterministic():
    first = canonical_json_hash({"b": 1, "a": {"y": 2, "x": 1}})
    second = canonical_json_hash({"a": {"x": 1, "y": 2}, "b": 1})
    assert first == second
    assert len(first) == 64
    assert canonical_json_hash({"a": 1}) != canonical_json_hash({"a": 2})


# ---------------------------------------------------------------------------
# POST /stok/penyesuaian
# ---------------------------------------------------------------------------
def test_penyesuaian_stok_success_and_ledger(client, db, base_data):
    headers = _login(client, "admin@test.id")
    b1 = base_data["barang1"]

    response = client.post(
        f"{API}/stok/penyesuaian",
        headers=headers,
        json={
            "barang_id": b1.id,
            "delta_qty": -25,
            "catatan": "Koreksi salah input nota #12",
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["barang_id"] == b1.id
    assert body["stok_gudang"] == 75.0
    assert body["delta_qty"] == -25.0
    assert body["catatan"] == "Koreksi salah input nota #12"
    assert body["log_mutasi_id"] > 0

    db.expire_all()
    barang = db.get(BarangLogistik, b1.id)
    assert barang.stok_gudang == Decimal("75.00")
    log = db.get(LogMutasiStok, body["log_mutasi_id"])
    assert log.tipe == "penyesuaian"
    assert log.qty == Decimal("-25.00")
    assert log.referensi_tipe == "penyesuaian"
    assert log.referensi_id is None
    assert log.user_id == base_data["admin"].id
    assert log.catatan == "Koreksi salah input nota #12"

    response = client.post(
        f"{API}/stok/penyesuaian",
        headers=headers,
        json={"barang_id": b1.id, "delta_qty": 10, "catatan": "Tambah stok"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["stok_gudang"] == 85.0


def test_penyesuaian_stok_rejects_negative_stock_and_invalid_payload(
    client, db, base_data
):
    headers = _login(client, "admin@test.id")
    b1 = base_data["barang1"]

    response = client.post(
        f"{API}/stok/penyesuaian",
        headers=headers,
        json={"barang_id": b1.id, "delta_qty": -500, "catatan": "Koreksi"},
    )
    assert response.status_code == 400
    db.expire_all()
    assert db.get(BarangLogistik, b1.id).stok_gudang == Decimal("100.00")
    assert db.scalar(select(func.count()).select_from(LogMutasiStok)) == 0

    for payload in (
        {"barang_id": b1.id, "delta_qty": 0, "catatan": "Nol"},
        {"barang_id": b1.id, "delta_qty": 5, "catatan": "   "},
        {"barang_id": b1.id, "delta_qty": 5},
    ):
        response = client.post(
            f"{API}/stok/penyesuaian", headers=headers, json=payload
        )
        assert response.status_code == 422, response.text

    response = client.post(
        f"{API}/stok/penyesuaian",
        headers=headers,
        json={
            "barang_id": base_data["barang_inactive"].id,
            "delta_qty": 5,
            "catatan": "Nonaktif",
        },
    )
    assert response.status_code == 400

    response = client.post(
        f"{API}/stok/penyesuaian",
        headers=headers,
        json={"barang_id": 999999, "delta_qty": 5, "catatan": "Hilang"},
    )
    assert response.status_code == 404


def test_penyesuaian_stok_admin_only(client, base_data):
    headers = _login(client, "relawan@test.id")
    response = client.post(
        f"{API}/stok/penyesuaian",
        headers=headers,
        json={
            "barang_id": base_data["barang1"].id,
            "delta_qty": 5,
            "catatan": "Bukan admin",
        },
    )
    assert response.status_code == 403


# ---------------------------------------------------------------------------
# POST /donasi-masuk
# ---------------------------------------------------------------------------
def test_donasi_masuk_multipart_creates_stock_details_ledger_and_file(
    client, db, base_data, test_upload_dir
):
    headers = _login(client, "admin@test.id")
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]
    request_id = str(uuid.uuid4())
    form = _donasi_form(
        base_data,
        client_request_id=request_id,
        items=[
            {"barang_id": b2.id, "qty": 40},
            {
                "barang_id": b1.id,
                "qty": 25,
                "tgl_kedaluwarsa": "2027-06-01",
            },
        ],
    )

    response = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=form,
        files={"foto_nota": ("nota.png", PNG_BYTES, "image/png")},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["id"] > 0
    assert body["client_request_id"] == request_id
    assert body["donatur_id"] == base_data["donatur"].id
    assert body["admin_id"] == base_data["admin"].id
    assert body["catatan"] == "Donasi uji"
    assert body["foto_nota"].endswith(".png")
    assert uuid.UUID(body["foto_nota"].rsplit(".", 1)[0]).version == 4
    assert body["foto_nota_url"].startswith(f"{API}/files/")
    assert "token=" in body["foto_nota_url"]
    assert [(item["barang_id"], item["qty"]) for item in body["items"]] == [
        (b1.id, 25.0),
        (b2.id, 40.0),
    ]
    assert body["items"][0]["tgl_kedaluwarsa"] == "2027-06-01"

    # File stored privately with UUID name and accessible via signed URL.
    saved_files = [p for p in test_upload_dir.iterdir() if p.is_file()]
    assert len(saved_files) == 1
    assert saved_files[0].name == body["foto_nota"]
    file_response = client.get(body["foto_nota_url"])
    assert file_response.status_code == 200
    assert file_response.headers["x-content-type-options"] == "nosniff"

    db.expire_all()
    assert db.get(BarangLogistik, b1.id).stok_gudang == Decimal("125.00")
    assert db.get(BarangLogistik, b2.id).stok_gudang == Decimal("240.00")

    details = db.scalars(
        select(DetailTransaksiMasuk)
        .where(DetailTransaksiMasuk.transaksi_masuk_id == body["id"])
        .order_by(DetailTransaksiMasuk.barang_id.asc())
    ).all()
    assert len(details) == 2
    assert details[0].qty == Decimal("25.00")
    assert details[0].tgl_kedaluwarsa.isoformat() == "2027-06-01"

    logs = db.scalars(
        select(LogMutasiStok)
        .where(LogMutasiStok.referensi_tipe == "transaksi_masuk")
        .order_by(LogMutasiStok.barang_id.asc())
    ).all()
    assert len(logs) == 2
    assert {log.tipe for log in logs} == {"masuk"}
    assert {log.referensi_id for log in logs} == {body["id"]}
    assert [log.qty for log in logs] == [Decimal("25.00"), Decimal("40.00")]
    assert all(log.user_id == base_data["admin"].id for log in logs)

    # Idempotent replay: same payload -> 200, old data, no duplicate stock/file/log.
    replay = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=form,
        files={"foto_nota": ("nota.png", PNG_BYTES, "image/png")},
    )
    assert replay.status_code == 200, replay.text
    assert replay.json()["id"] == body["id"]
    assert replay.json()["foto_nota"] == body["foto_nota"]
    assert len([p for p in test_upload_dir.iterdir() if p.is_file()]) == 1
    db.expire_all()
    assert db.get(BarangLogistik, b1.id).stok_gudang == Decimal("125.00")
    assert db.scalar(select(func.count()).select_from(TransaksiMasuk)) == 1
    assert (
        db.scalar(select(func.count()).select_from(DetailTransaksiMasuk)) == 2
    )
    assert db.scalar(select(func.count()).select_from(LogMutasiStok)) == 2


def test_donasi_masuk_without_photo(client, db, base_data):
    headers = _login(client, "admin@test.id")
    b1 = base_data["barang1"]
    response = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=_donasi_form(
            base_data,
            client_request_id=str(uuid.uuid4()),
            items=[{"barang_id": b1.id, "qty": 5}],
            catatan=None,
        ),
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["foto_nota"] is None
    assert body["foto_nota_url"] is None
    assert body["catatan"] is None
    db.expire_all()
    assert db.get(BarangLogistik, b1.id).stok_gudang == Decimal("105.00")


def test_donasi_masuk_idempotency_conflict_returns_409(client, db, base_data):
    headers = _login(client, "admin@test.id")
    b1 = base_data["barang1"]
    request_id = str(uuid.uuid4())
    first = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=_donasi_form(
            base_data,
            client_request_id=request_id,
            items=[{"barang_id": b1.id, "qty": 5}],
        ),
    )
    assert first.status_code == 201, first.text

    conflict = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=_donasi_form(
            base_data,
            client_request_id=request_id,
            items=[{"barang_id": b1.id, "qty": 6}],
        ),
    )
    assert conflict.status_code == 409, conflict.text
    db.expire_all()
    assert db.get(BarangLogistik, b1.id).stok_gudang == Decimal("105.00")
    assert db.scalar(select(func.count()).select_from(TransaksiMasuk)) == 1
    assert db.scalar(select(func.count()).select_from(LogMutasiStok)) == 1


def test_donasi_masuk_integrity_error_race_cleans_file(
    client, db, base_data, test_upload_dir, monkeypatch
):
    import app.routers.transaksi as transaksi_router

    headers = _login(client, "admin@test.id")
    b1 = base_data["barang1"]
    request_id = str(uuid.uuid4())
    form = _donasi_form(
        base_data,
        client_request_id=request_id,
        items=[{"barang_id": b1.id, "qty": 5}],
    )

    first = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=form,
        files={"foto_nota": ("nota.png", PNG_BYTES, "image/png")},
    )
    assert first.status_code == 201, first.text
    old_filename = first.json()["foto_nota"]

    real_find = transaksi_router._find_existing_donasi
    calls = {"count": 0}

    def fake_find(db_arg, admin_id, client_request_id):
        calls["count"] += 1
        if calls["count"] == 1:
            return None
        return real_find(db_arg, admin_id, client_request_id)

    monkeypatch.setattr(transaksi_router, "_find_existing_donasi", fake_find)

    # Simulasi race: pre-check tidak menemukan existing, insert kena
    # IntegrityError -> rollback, file baru dihapus, data lama dikembalikan.
    calls["count"] = 0
    replay = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=form,
        files={"foto_nota": ("nota.png", PNG_BYTES, "image/png")},
    )
    assert replay.status_code == 200, replay.text
    assert replay.json()["id"] == first.json()["id"]
    assert replay.json()["foto_nota"] == old_filename
    assert calls["count"] >= 2
    files_on_disk = [p.name for p in test_upload_dir.iterdir() if p.is_file()]
    assert files_on_disk == [old_filename]

    # Race dengan payload berbeda -> 409 dan file baru tetap dibersihkan.
    calls["count"] = 0
    conflict_form = _donasi_form(
        base_data,
        client_request_id=request_id,
        items=[{"barang_id": b1.id, "qty": 6}],
    )
    conflict = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=conflict_form,
        files={"foto_nota": ("nota.png", PNG_BYTES, "image/png")},
    )
    assert conflict.status_code == 409, conflict.text
    files_on_disk = [p.name for p in test_upload_dir.iterdir() if p.is_file()]
    assert files_on_disk == [old_filename]

    db.expire_all()
    assert db.get(BarangLogistik, b1.id).stok_gudang == Decimal("105.00")
    assert db.scalar(select(func.count()).select_from(TransaksiMasuk)) == 1
    assert db.scalar(select(func.count()).select_from(LogMutasiStok)) == 1


def test_donasi_masuk_validation_errors(
    client, db, base_data, test_upload_dir, monkeypatch
):
    headers = _login(client, "admin@test.id")
    b1 = base_data["barang1"]
    valid_items = [{"barang_id": b1.id, "qty": 5}]

    cases = [
        (
            {
                "client_request_id": "bukan-uuid",
                "donatur_id": str(base_data["donatur"].id),
                "items": json.dumps(valid_items),
            },
            None,
            422,
        ),
        (
            {
                "client_request_id": str(uuid.uuid4()),
                "donatur_id": str(base_data["donatur"].id),
                "items": "bukan-json",
            },
            None,
            422,
        ),
        (
            {
                "client_request_id": str(uuid.uuid4()),
                "donatur_id": str(base_data["donatur"].id),
                "items": json.dumps([]),
            },
            None,
            422,
        ),
        (
            {
                "client_request_id": str(uuid.uuid4()),
                "donatur_id": str(base_data["donatur"].id),
                "items": json.dumps(
                    [
                        {"barang_id": b1.id, "qty": 5},
                        {"barang_id": b1.id, "qty": 3},
                    ]
                ),
            },
            None,
            422,
        ),
        (
            {
                "client_request_id": str(uuid.uuid4()),
                "donatur_id": str(base_data["donatur"].id),
                "items": json.dumps([{"barang_id": b1.id, "qty": 0}]),
            },
            None,
            422,
        ),
        (
            _donasi_form(
                base_data,
                client_request_id=str(uuid.uuid4()),
                items=valid_items,
            ),
            {"foto_nota": ("nota.png", b"bukan gambar", "image/png")},
            None,
        ),
        (
            {
                "client_request_id": str(uuid.uuid4()),
                "donatur_id": str(base_data["donatur_inactive"].id),
                "items": json.dumps(valid_items),
            },
            None,
            400,
        ),
        (
            {
                "client_request_id": str(uuid.uuid4()),
                "donatur_id": str(base_data["donatur"].id),
                "items": json.dumps(
                    [{"barang_id": base_data["barang_inactive"].id, "qty": 5}]
                ),
            },
            None,
            400,
        ),
        (
            {
                "client_request_id": str(uuid.uuid4()),
                "donatur_id": str(base_data["donatur"].id),
                "items": json.dumps([{"barang_id": 999999, "qty": 5}]),
            },
            None,
            404,
        ),
    ]

    for form, files, expected_status in cases:
        response = client.post(
            f"{API}/donasi-masuk",
            headers=headers,
            data=form,
            files=files,
        )
        if expected_status is None:
            assert response.status_code == 400, response.text
        else:
            assert response.status_code == expected_status, response.text

    # Non-admin rejected.
    response = client.post(
        f"{API}/donasi-masuk",
        headers=_login(client, "relawan@test.id"),
        data=_donasi_form(
            base_data,
            client_request_id=str(uuid.uuid4()),
            items=valid_items,
        ),
    )
    assert response.status_code == 403

    # Oversized upload rejected (limit patched to 1 MB for test speed).
    monkeypatch.setattr(settings, "MAX_UPLOAD_SIZE_MB", 1)
    oversized = PNG_BYTES + b"\x00" * (1024 * 1024)
    response = client.post(
        f"{API}/donasi-masuk",
        headers=headers,
        data=_donasi_form(
            base_data,
            client_request_id=str(uuid.uuid4()),
            items=valid_items,
        ),
        files={"foto_nota": ("besar.png", oversized, "image/png")},
    )
    assert response.status_code == 413, response.text

    db.expire_all()
    assert db.get(BarangLogistik, b1.id).stok_gudang == Decimal("100.00")
    assert db.scalar(select(func.count()).select_from(TransaksiMasuk)) == 0
    assert db.scalar(select(func.count()).select_from(LogMutasiStok)) == 0
    assert list(test_upload_dir.iterdir()) == []


# ---------------------------------------------------------------------------
# stock_service unit tests
# ---------------------------------------------------------------------------
def test_stock_service_locks_in_id_order_and_handles_all_movements(db, base_data):
    b1 = base_data["barang1"]
    b2 = base_data["barang2"]
    admin_id = base_data["admin"].id
    posko_id = base_data["posko"].id

    locked = lock_barang_rows(db, [b2.id, b1.id, 999999])
    assert list(locked.keys()) == sorted([b1.id, b2.id])

    masuk_log = tambah_stok_masuk(
        db, b1, Decimal("25.00"), referensi_id=1, user_id=admin_id
    )
    db.flush()
    assert b1.stok_gudang == Decimal("125.00")
    assert masuk_log.tipe == "masuk"
    assert masuk_log.qty == Decimal("25.00")
    assert masuk_log.referensi_tipe == "transaksi_masuk"
    assert masuk_log.referensi_id == 1

    kirim_log = potong_stok_pengiriman(
        db, b1, Decimal("30.00"), pengiriman_id=77, user_id=admin_id
    )
    db.flush()
    assert b1.stok_gudang == Decimal("95.00")
    assert b1.stok_dalam_perjalanan == Decimal("30.00")
    assert kirim_log.tipe == "keluar_kirim"
    assert kirim_log.referensi_tipe == "pengiriman"
    assert kirim_log.referensi_id == 77

    retur_log = retur_stok_pengiriman(
        db, b1, Decimal("10.00"), pengiriman_id=78, user_id=admin_id
    )
    db.flush()
    assert b1.stok_gudang == Decimal("105.00")
    assert b1.stok_dalam_perjalanan == Decimal("20.00")
    assert retur_log.tipe == "retur"
    assert retur_log.qty == Decimal("10.00")

    selisih = konfirmasi_stok_terima(
        db,
        b1,
        posko_id=posko_id,
        qty_kirim=Decimal("20.00"),
        qty_diterima=Decimal("15.00"),
        pengiriman_id=79,
        user_id=admin_id,
        catatan_selisih="5 kg rusak",
    )
    db.flush()
    assert selisih == Decimal("5.00")
    assert b1.stok_gudang == Decimal("105.00")
    assert b1.stok_dalam_perjalanan == Decimal("0.00")
    stok_posko = db.scalar(
        select(StokPosko).where(
            StokPosko.posko_id == posko_id,
            StokPosko.barang_id == b1.id,
        )
    )
    assert stok_posko.sisa_stok == Decimal("15.00")
    selisih_log = db.scalar(
        select(LogMutasiStok).where(LogMutasiStok.tipe == "selisih")
    )
    assert selisih_log.qty == Decimal("5.00")
    assert selisih_log.referensi_id == 79
    assert selisih_log.catatan == "5 kg rusak"


def test_stock_service_rejects_invalid_operations(db, base_data):
    b1 = base_data["barang1"]
    admin_id = base_data["admin"].id

    with pytest.raises(InsufficientStockError):
        sesuaikan_stok(db, b1, Decimal("-101"), catatan="x", user_id=admin_id)
    with pytest.raises(StockError):
        sesuaikan_stok(db, b1, Decimal("0"), catatan="x", user_id=admin_id)
    with pytest.raises(StockError):
        sesuaikan_stok(db, b1, Decimal("5"), catatan="  ", user_id=admin_id)
    with pytest.raises(InsufficientStockError):
        potong_stok_pengiriman(
            db, b1, Decimal("1000"), pengiriman_id=1, user_id=admin_id
        )
    with pytest.raises(StockError):
        konfirmasi_stok_terima(
            db,
            b1,
            posko_id=base_data["posko"].id,
            qty_kirim=Decimal("10"),
            qty_diterima=Decimal("11"),
            pengiriman_id=1,
            user_id=admin_id,
        )
    assert b1.stok_gudang == Decimal("100.00")
