from datetime import date, datetime
from decimal import Decimal

from app.models.master import Donatur
from app.models.transaksi import DetailTransaksiMasuk, TransaksiMasuk

API = "/api/v1"


def _login(client, email: str) -> dict[str, str]:
    response = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": "secret"},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _create_history(db, base_data):
    admin = base_data["admin"]
    donatur1 = base_data["donatur"]
    donatur2 = Donatur(
        nama_donatur="Donatur Kedua",
        tipe="instansi",
        kontak="0813",
        is_active=True,
    )
    db.add(donatur2)
    db.flush()

    trx_28_wib = TransaksiMasuk(
        client_request_id="imp04-0001",
        request_hash="a" * 64,
        donatur_id=donatur1.id,
        admin_id=admin.id,
        tgl_masuk=datetime(2026, 12, 28, 16, 59, 59),
        foto_nota="nota-28.png",
        catatan="akhir hari 28 WIB",
    )
    trx_29_wib = TransaksiMasuk(
        client_request_id="imp04-0002",
        request_hash="b" * 64,
        donatur_id=donatur2.id,
        admin_id=admin.id,
        tgl_masuk=datetime(2026, 12, 28, 17, 0, 0),
        catatan="awal hari 29 WIB",
    )
    trx_29_pagi_wib = TransaksiMasuk(
        client_request_id="imp04-0003",
        request_hash="c" * 64,
        donatur_id=donatur1.id,
        admin_id=admin.id,
        tgl_masuk=datetime(2026, 12, 29, 3, 0, 0),
        catatan="pagi hari 29 WIB",
    )
    db.add_all([trx_28_wib, trx_29_wib, trx_29_pagi_wib])
    db.flush()

    db.add_all(
        [
            DetailTransaksiMasuk(
                transaksi_masuk_id=trx_29_wib.id,
                barang_id=base_data["barang1"].id,
                qty=Decimal("25.00"),
                tgl_kedaluwarsa=date(2027, 6, 1),
            ),
            DetailTransaksiMasuk(
                transaksi_masuk_id=trx_29_wib.id,
                barang_id=base_data["barang2"].id,
                qty=Decimal("40.00"),
            ),
            DetailTransaksiMasuk(
                transaksi_masuk_id=trx_28_wib.id,
                barang_id=base_data["barang1"].id,
                qty=Decimal("10.00"),
            ),
        ]
    )
    db.commit()
    return donatur1, donatur2, trx_28_wib, trx_29_wib, trx_29_pagi_wib


def test_riwayat_donasi_admin_only(client, base_data):
    relawan_headers = _login(client, "relawan@test.id")

    forbidden = client.get(f"{API}/donasi-masuk", headers=relawan_headers)
    assert forbidden.status_code == 403

    anonymous = client.get(f"{API}/donasi-masuk")
    assert anonymous.status_code == 401


def test_riwayat_donasi_orders_filters_and_includes_items_and_file_url(
    client, db, base_data
):
    donatur1, donatur2, trx_28, trx_29, trx_29_pagi = _create_history(
        db, base_data
    )
    headers = _login(client, "admin@test.id")

    response = client.get(f"{API}/donasi-masuk", headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert [item["id"] for item in body] == [
        trx_29_pagi.id,
        trx_29.id,
        trx_28.id,
    ]
    assert body[0]["foto_nota_url"] is None
    assert body[2]["foto_nota"] == "nota-28.png"
    assert body[2]["foto_nota_url"].startswith(f"{API}/files/")
    assert "token=" in body[2]["foto_nota_url"]

    trx_29_body = next(item for item in body if item["id"] == trx_29.id)
    assert trx_29_body["donatur_id"] == donatur2.id
    assert trx_29_body["catatan"] == "awal hari 29 WIB"
    assert [
        (item["barang_id"], item["qty"]) for item in trx_29_body["items"]
    ] == [(base_data["barang1"].id, 25.0), (base_data["barang2"].id, 40.0)]
    assert trx_29_body["items"][0]["tgl_kedaluwarsa"] == "2027-06-01"

    by_donatur = client.get(
        f"{API}/donasi-masuk",
        headers=headers,
        params={"donatur_id": donatur1.id},
    )
    assert by_donatur.status_code == 200, by_donatur.text
    assert [item["id"] for item in by_donatur.json()] == [
        trx_29_pagi.id,
        trx_28.id,
    ]

    day_28 = client.get(
        f"{API}/donasi-masuk",
        headers=headers,
        params={"start_date": "2026-12-28", "end_date": "2026-12-28"},
    )
    assert day_28.status_code == 200, day_28.text
    assert [item["id"] for item in day_28.json()] == [trx_28.id]

    day_29 = client.get(
        f"{API}/donasi-masuk",
        headers=headers,
        params={"start_date": "2026-12-29", "end_date": "2026-12-29"},
    )
    assert day_29.status_code == 200, day_29.text
    assert [item["id"] for item in day_29.json()] == [
        trx_29_pagi.id,
        trx_29.id,
    ]

    invalid_range = client.get(
        f"{API}/donasi-masuk",
        headers=headers,
        params={"start_date": "2026-12-30", "end_date": "2026-12-29"},
    )
    assert invalid_range.status_code == 422
