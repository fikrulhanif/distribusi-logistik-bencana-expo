import json
import uuid

API = "/api/v1"
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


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
    headers: dict[str, str],
    *,
    posko_id: int,
    relawan_id: int,
    permintaan_id: int,
    items: list[dict],
) -> dict:
    response = client.post(
        f"{API}/pengiriman",
        headers=headers,
        json={
            "client_request_id": str(uuid.uuid4()),
            "posko_id": posko_id,
            "relawan_id": relawan_id,
            "permintaan_id": permintaan_id,
            "items": items,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def _by_barang(body: dict) -> dict[int, dict]:
    return {item["barang_id"]: item for item in body["items"]}


def test_progress_penuh_saat_semua_barang_dalam_perjalanan(
    client, db, base_data
):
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
            {"barang_id": b1.id, "qty_minta": 100},
            {"barang_id": b2.id, "qty_minta": 50},
        ],
    )
    assert permintaan["semua_sudah_dialokasikan"] is False
    assert permintaan["pengiriman_terkait"] == []
    for item in permintaan["items"]:
        assert item["qty_dalam_perjalanan"] == 0
        assert item["qty_diterima"] == 0
        assert item["qty_sisa"] == item["qty_minta"]

    pengiriman = _create_pengiriman(
        client,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[
            {"barang_id": b1.id, "qty_kirim": 100},
            {"barang_id": b2.id, "qty_kirim": 50},
        ],
    )

    detail = client.get(
        f"{API}/permintaan-posko/{permintaan['id']}", headers=admin_headers
    )
    assert detail.status_code == 200, detail.text
    body = detail.json()
    items = _by_barang(body)
    assert items[b1.id]["qty_dalam_perjalanan"] == 100
    assert items[b1.id]["qty_diterima"] == 0
    assert items[b1.id]["qty_sisa"] == 0
    assert items[b2.id]["qty_dalam_perjalanan"] == 50
    assert items[b2.id]["qty_sisa"] == 0
    assert body["semua_sudah_dialokasikan"] is True
    assert body["pengiriman_terkait"] == [
        {
            "id": pengiriman["id"],
            "kode_trx": pengiriman["kode_trx"],
            "status": "dalam_perjalanan",
        }
    ]

    daftar = client.get(f"{API}/permintaan-posko", headers=admin_headers)
    assert daftar.status_code == 200, daftar.text
    listed = next(
        row for row in daftar.json() if row["id"] == permintaan["id"]
    )
    assert listed["semua_sudah_dialokasikan"] is True
    assert _by_barang(listed)[b1.id]["qty_dalam_perjalanan"] == 100
    assert listed["pengiriman_terkait"][0]["kode_trx"] == pengiriman["kode_trx"]

    # Request lain tanpa pengiriman tetap memiliki nilai default.
    permintaan_lain = _create_permintaan(
        client,
        admin_headers,
        posko_id=posko.id,
        items=[{"barang_id": b1.id, "qty_minta": 10}],
    )
    other = next(
        row
        for row in client.get(
            f"{API}/permintaan-posko", headers=admin_headers
        ).json()
        if row["id"] == permintaan_lain["id"]
    )
    assert other["semua_sudah_dialokasikan"] is False
    assert other["pengiriman_terkait"] == []
    other_item = other["items"][0]
    assert other_item["qty_dalam_perjalanan"] == 0
    assert other_item["qty_diterima"] == 0
    assert other_item["qty_sisa"] == 10


def test_progress_parsial_saat_kirim_sebagian(client, db, base_data):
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
    _create_pengiriman(
        client,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[{"barang_id": b1.id, "qty_kirim": 60}],
    )

    body = client.get(
        f"{API}/permintaan-posko/{permintaan['id']}", headers=admin_headers
    ).json()
    item = _by_barang(body)[b1.id]
    assert item["qty_dalam_perjalanan"] == 60
    assert item["qty_diterima"] == 0
    assert item["qty_sisa"] == 40
    assert body["semua_sudah_dialokasikan"] is False
    assert len(body["pengiriman_terkait"]) == 1


def test_progress_kembali_nol_setelah_retur(client, db, base_data):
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
            {"barang_id": b2.id, "qty_minta": 20},
        ],
    )
    pengiriman = _create_pengiriman(
        client,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[
            {"barang_id": b1.id, "qty_kirim": 30},
            {"barang_id": b2.id, "qty_kirim": 20},
        ],
    )
    before = client.get(
        f"{API}/permintaan-posko/{permintaan['id']}", headers=admin_headers
    ).json()
    assert before["semua_sudah_dialokasikan"] is True

    retur = client.patch(
        f"{API}/pengiriman/{pengiriman['id']}/retur",
        headers=admin_headers,
        json={"alasan_retur": "Kendaraan rusak di jalan"},
    )
    assert retur.status_code == 200, retur.text
    assert retur.json()["status"] == "gagal_retur"

    after = client.get(
        f"{API}/permintaan-posko/{permintaan['id']}", headers=admin_headers
    ).json()
    items = _by_barang(after)
    assert items[b1.id]["qty_dalam_perjalanan"] == 0
    assert items[b1.id]["qty_diterima"] == 0
    assert items[b1.id]["qty_sisa"] == 30
    assert items[b2.id]["qty_dalam_perjalanan"] == 0
    assert items[b2.id]["qty_sisa"] == 20
    assert after["semua_sudah_dialokasikan"] is False
    assert after["pengiriman_terkait"] == [
        {
            "id": pengiriman["id"],
            "kode_trx": pengiriman["kode_trx"],
            "status": "gagal_retur",
        }
    ]


def test_progress_diterima_penuh_dan_terkirim_sebagian(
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
        items=[{"barang_id": b1.id, "qty_minta": 10}],
    )
    pengiriman = _create_pengiriman(
        client,
        admin_headers,
        posko_id=posko.id,
        relawan_id=relawan.id,
        permintaan_id=permintaan["id"],
        items=[{"barang_id": b1.id, "qty_kirim": 10}],
    )
    kode = client.get(
        f"{API}/pengiriman/{pengiriman['id']}/kode", headers=admin_headers
    )
    assert kode.status_code == 200, kode.text
    pin = kode.json()["pin_verifikasi"]

    konfirmasi = client.patch(
        f"{API}/pengiriman/{pengiriman['id']}/konfirmasi",
        headers=relawan_headers,
        data={
            "verifikasi_kode": pin,
            "lat_terima": "-0.9471000",
            "lng_terima": "100.4172000",
            "items_diterima": json.dumps(
                [{"barang_id": b1.id, "qty_diterima": 10, "kondisi": "baik"}]
            ),
        },
        files={"foto_bukti": ("bukti.png", PNG_BYTES, "image/png")},
    )
    assert konfirmasi.status_code == 200, konfirmasi.text

    body = client.get(
        f"{API}/permintaan-posko/{permintaan['id']}", headers=admin_headers
    ).json()
    item = _by_barang(body)[b1.id]
    assert item["qty_dalam_perjalanan"] == 0
    assert item["qty_diterima"] == 10
    assert item["qty_sisa"] == 0
    assert body["status"] == "selesai"
    assert body["semua_sudah_dialokasikan"] is True
    assert body["pengiriman_terkait"][0]["status"] == "terkirim_utuh"
