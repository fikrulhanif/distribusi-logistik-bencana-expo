from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import parse_qs, urlparse
import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.core.config import settings
from app.core.rate_limit import SlidingWindowRateLimiter, public_report_rate_limiter
from app.core.security import (
    PUBLIC_FILE_SUBJECT,
    create_access_token,
    create_file_access_token,
)
from app.models.laporan_bencana import LaporanBencana
from app.models.master import Posko, User
from app.models.transaksi import Pengiriman
from app.routers.laporan_bencana import mask_phone
from app.core.security import hash_password

API = settings.API_V1_PREFIX
VALID_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


@pytest.fixture(autouse=True)
def reset_public_rate_limiter():
    public_report_rate_limiter.reset()
    yield
    public_report_rate_limiter.reset()


def _auth_headers(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user)}"}


def _create_posko_user(db, posko_id: int) -> User:
    user = User(
        nama="Petugas Posko",
        email="posko@test.id",
        password_hash=hash_password("secret"),
        role="posko",
        posko_id=posko_id,
        is_active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _form_data(
    *,
    client_request_id: str | None = None,
    jenis_bencana: str = "banjir",
    tingkat_urgensi: str = "tinggi",
    deskripsi: str = "Air setinggi 80 cm merendam pemukiman warga.",
    alamat: str = "Jl. Khatib Sulaiman No. 12, Padang",
    lat: str = "-0.912345678912",
    lng: str = "100.354321987654",
    estimasi_terdampak: str = "45",
    nama_pelapor: str = "Budi Santoso",
    no_hp_pelapor: str = "081234560002",
) -> dict[str, str]:
    return {
        "client_request_id": client_request_id or str(uuid.uuid4()),
        "jenis_bencana": jenis_bencana,
        "tingkat_urgensi": tingkat_urgensi,
        "deskripsi": deskripsi,
        "alamat": alamat,
        "lat": lat,
        "lng": lng,
        "estimasi_terdampak": estimasi_terdampak,
        "nama_pelapor": nama_pelapor,
        "no_hp_pelapor": no_hp_pelapor,
    }


def _submit_report(client, data: dict[str, str], *, foto: tuple[str, bytes, str] | None = None):
    files = {"foto_kejadian": foto} if foto is not None else None
    return client.post(
        f"{API}/public/laporan-bencana",
        data=data,
        files=files,
    )


def _create_pengiriman(
    db,
    *,
    admin: User,
    relawan: User,
    posko: Posko,
    status: str,
    tgl_kirim: datetime,
    tgl_tiba: datetime | None = None,
) -> Pengiriman:
    row = Pengiriman(
        client_request_id=str(uuid.uuid4()),
        request_hash="a" * 64,
        kode_trx=f"TRX-TEST-{uuid.uuid4().hex[:8].upper()}",
        posko_id=posko.id,
        admin_id=admin.id,
        relawan_id=relawan.id,
        status=status,
        qr_token=uuid.uuid4().hex,
        pin_verifikasi="123456",
        tgl_kirim=tgl_kirim,
        tgl_tiba=tgl_tiba,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def test_submit_public_report_without_and_with_photo(client, db):
    res1 = _submit_report(client, _form_data())
    assert res1.status_code == 201, res1.text
    b1 = res1.json()
    assert b1["kode_laporan"].startswith("BNC-")
    assert b1["kode_laporan"].endswith("-00001")
    assert b1["status"] == "menunggu"
    assert b1["foto_kejadian_url"] is None
    assert b1["created_at"].endswith("+00:00") or b1["created_at"].endswith("Z")

    # Verify 12-decimal GPS coordinates quantized cleanly to 7 decimals.
    row1 = db.scalar(
        select(LaporanBencana).where(LaporanBencana.kode_laporan == b1["kode_laporan"])
    )
    assert row1 is not None
    assert row1.lat == Decimal("-0.9123457")
    assert row1.lng == Decimal("100.3543220")

    res2 = _submit_report(
        client,
        _form_data(jenis_bencana="longsor", tingkat_urgensi="kritis"),
        foto=("kejadian.jpg", VALID_JPEG, "image/jpeg"),
    )
    assert res2.status_code == 201, res2.text
    b2 = res2.json()
    assert b2["kode_laporan"].endswith("-00002")
    assert b2["foto_kejadian_url"] is not None
    assert b2["foto_kejadian_url"].startswith(f"{API}/files/")

    file_res = client.get(b2["foto_kejadian_url"])
    assert file_res.status_code == 200
    assert file_res.headers.get("x-content-type-options") == "nosniff"
    assert file_res.content == VALID_JPEG


def test_submit_public_report_validation_errors(client, test_upload_dir):
    # Invalid magic bytes
    bad_file = _submit_report(
        client,
        _form_data(),
        foto=("fake.jpg", b"not-an-image", "image/jpeg"),
    )
    assert bad_file.status_code == 400

    # Oversized file (> 5 MB)
    big_bytes = VALID_JPEG + (b"\x00" * (settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024))
    too_big = _submit_report(
        client,
        _form_data(),
        foto=("big.jpg", big_bytes, "image/jpeg"),
    )
    assert too_big.status_code == 413

    # Phone number too short (< 8 digits)
    short_phone = _submit_report(client, _form_data(no_hp_pelapor="0812"))
    assert short_phone.status_code == 422

    # Invalid coordinates
    bad_lat = _submit_report(client, _form_data(lat="-91.0"))
    assert bad_lat.status_code == 422
    bad_lng = _submit_report(client, _form_data(lng="181.0"))
    assert bad_lng.status_code == 422

    # Reset limiter so the 6th validation request tests 422 instead of 429.
    public_report_rate_limiter.reset()

    # Negative estimasi_terdampak
    neg_est = _submit_report(client, _form_data(estimasi_terdampak="-1"))
    assert neg_est.status_code == 422

    assert list(test_upload_dir.iterdir()) == []


def test_submit_public_report_idempotency_and_orphan_cleanup(
    client, db, test_upload_dir, monkeypatch
):
    req_id = f"req-{uuid.uuid4().hex[:12]}"
    payload = _form_data(client_request_id=req_id)

    first = _submit_report(
        client,
        payload,
        foto=("bukti.jpg", VALID_JPEG, "image/jpeg"),
    )
    assert first.status_code == 201, first.text
    files_after_first = list(test_upload_dir.iterdir())
    assert len(files_after_first) == 1

    # Exact replay -> 200 OK with same kode_laporan and no new file/row.
    replay = _submit_report(
        client,
        payload,
        foto=("bukti.jpg", VALID_JPEG, "image/jpeg"),
    )
    assert replay.status_code == 200, replay.text
    assert replay.json()["kode_laporan"] == first.json()["kode_laporan"]
    assert len(list(test_upload_dir.iterdir())) == 1
    assert db.scalar(select(func.count()).select_from(LaporanBencana)) == 1

    # Same client_request_id with different payload -> 409 Conflict.
    diff_payload = {**payload, "alamat": "Alamat Berbeda Sekali"}
    conflict = _submit_report(
        client,
        diff_payload,
        foto=("bukti.jpg", VALID_JPEG, "image/jpeg"),
    )
    assert conflict.status_code == 409
    assert len(list(test_upload_dir.iterdir())) == 1

    # Simulate IntegrityError on flush/commit -> orphan photo must be deleted.
    race_req_id = f"race-{uuid.uuid4().hex[:12]}"
    from sqlalchemy.orm import Session

    original_flush = Session.flush

    def failing_flush(self, objects=None):
        raise IntegrityError("INSERT", {}, Exception("Duplicate entry"))

    monkeypatch.setattr(Session, "flush", failing_flush)
    try:
        race_res = _submit_report(
            client,
            _form_data(client_request_id=race_req_id),
            foto=("race.jpg", VALID_JPEG, "image/jpeg"),
        )
    finally:
        monkeypatch.setattr(Session, "flush", original_flush)
    assert race_res.status_code == 409
    assert len(list(test_upload_dir.iterdir())) == 1

    # Post-commit refresh failure must NOT delete committed photo file.
    post_commit_req_id = f"post-{uuid.uuid4().hex[:12]}"
    original_refresh = Session.refresh

    def failing_refresh(self, instance, *args, **kwargs):
        raise RuntimeError("Simulated connection drop after commit")

    monkeypatch.setattr(Session, "refresh", failing_refresh)
    try:
        with pytest.raises(RuntimeError, match="Simulated connection drop"):
            _submit_report(
                client,
                _form_data(client_request_id=post_commit_req_id),
                foto=("committed.jpg", VALID_JPEG, "image/jpeg"),
            )
    finally:
        monkeypatch.setattr(Session, "refresh", original_refresh)

    committed_row = db.scalar(
        select(LaporanBencana).where(
            LaporanBencana.client_request_id == post_commit_req_id
        )
    )
    assert committed_row is not None and committed_row.foto_kejadian is not None
    assert (test_upload_dir / committed_row.foto_kejadian).is_file()


def test_public_tracking_privacy_timeline_and_file_isolation(
    client, db, base_data, test_upload_dir
):
    admin = base_data["admin"]
    relawan = base_data["relawan"]
    posko = base_data["posko"]

    # No public list endpoint allowed.
    list_res = client.get(f"{API}/public/laporan-bencana")
    assert list_res.status_code in (404, 405)

    # Create internal file on disk (simulating foto_nota / foto_bukti).
    internal_filename = f"{uuid.uuid4()}.jpg"
    (test_upload_dir / internal_filename).write_bytes(VALID_JPEG)
    public_token_for_internal = create_file_access_token(
        internal_filename, subject=PUBLIC_FILE_SUBJECT
    )
    forbidden_res = client.get(
        f"{API}/files/{internal_filename}?token={public_token_for_internal}"
    )
    assert forbidden_res.status_code == 403

    # Internal user token still works on internal file.
    internal_token = create_file_access_token(internal_filename, user_id=admin.id)
    ok_internal = client.get(
        f"{API}/files/{internal_filename}?token={internal_token}"
    )
    assert ok_internal.status_code == 200

    # Safe masking across lengths.
    assert mask_phone("081234560002") == "0812••••0002"
    assert mask_phone("081234") == "08••••34"
    assert mask_phone("1234") == "••••"

    # Submit report with photo.
    create_res = _submit_report(
        client,
        _form_data(no_hp_pelapor="081234560002"),
        foto=("banjir.jpg", VALID_JPEG, "image/jpeg"),
    )
    assert create_res.status_code == 201
    kode = create_res.json()["kode_laporan"]

    # Non-existent kode -> 404.
    assert client.get(f"{API}/public/laporan-bencana/BNC-20990101-99999").status_code == 404

    # Track before linking posko.
    track_before = client.get(f"{API}/public/laporan-bencana/{kode.lower()}")
    assert track_before.status_code == 200, track_before.text
    tb = track_before.json()
    assert tb["no_hp_pelapor_masked"] == "0812••••0002"
    assert "081234560002" not in track_before.text
    assert tb["penanganan"] is None
    assert client.get(tb["foto_kejadian_url"]).status_code == 200

    # Verify duplicate foto_kejadian rows do not break files.py (.limit(1)).
    laporan = db.scalar(select(LaporanBencana).where(LaporanBencana.kode_laporan == kode))
    assert laporan is not None and laporan.foto_kejadian is not None
    dup_row = LaporanBencana(
        client_request_id=str(uuid.uuid4()),
        request_hash="b" * 64,
        kode_laporan="BNC-20270102-90001",
        jenis_bencana="banjir",
        tingkat_urgensi="sedang",
        deskripsi="Duplikat referensi foto",
        alamat="Padang",
        lat=Decimal("-0.9471000"),
        lng=Decimal("100.4172000"),
        estimasi_terdampak=5,
        nama_pelapor="Siti",
        no_hp_pelapor="081299998888",
        foto_kejadian=laporan.foto_kejadian,
        status="menunggu",
    )
    db.add(dup_row)
    db.commit()
    assert client.get(tb["foto_kejadian_url"]).status_code == 200

    # Link laporan to existing posko.
    link_res = client.patch(
        f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
        headers=_auth_headers(admin),
        json={"aksi": "tautkan_posko", "posko_id": posko.id},
    )
    assert link_res.status_code == 200, link_res.text

    # Add shipments: 1 older (ignored), 1 active, 1 delivered.
    created_utc = laporan.created_at.replace(tzinfo=timezone.utc)
    _create_pengiriman(
        db,
        admin=admin,
        relawan=relawan,
        posko=posko,
        status="terkirim_utuh",
        tgl_kirim=(created_utc - timedelta(days=1)).replace(tzinfo=None),
        tgl_tiba=(created_utc - timedelta(hours=12)).replace(tzinfo=None),
    )
    _create_pengiriman(
        db,
        admin=admin,
        relawan=relawan,
        posko=posko,
        status="dalam_perjalanan",
        tgl_kirim=(created_utc + timedelta(minutes=10)).replace(tzinfo=None),
    )
    _create_pengiriman(
        db,
        admin=admin,
        relawan=relawan,
        posko=posko,
        status="terkirim_sebagian",
        tgl_kirim=(created_utc + timedelta(minutes=20)).replace(tzinfo=None),
        tgl_tiba=(created_utc + timedelta(minutes=50)).replace(tzinfo=None),
    )

    track_after = client.get(f"{API}/public/laporan-bencana/{kode}")
    assert track_after.status_code == 200, track_after.text
    ta = track_after.json()
    text_blob = track_after.text
    assert "qr_token" not in text_blob
    assert "pin_verifikasi" not in text_blob
    assert "foto_bukti" not in text_blob
    assert relawan.nama not in text_blob
    assert "081234560002" not in text_blob

    penanganan = ta["penanganan"]
    assert penanganan is not None
    assert penanganan["nama_posko"] == posko.nama_posko
    assert penanganan["kecamatan"] is None
    assert penanganan["alamat_posko"] == posko.alamat
    assert penanganan["total_pengiriman_aktif"] == 1
    assert penanganan["total_pengiriman_tiba"] == 1
    tahap_map = {item["tahap"]: item for item in penanganan["timeline"]}
    assert tahap_map["dilaporkan"]["selesai"] is True
    assert tahap_map["diverifikasi"]["selesai"] is True
    assert tahap_map["bantuan_dikirim"]["selesai"] is True
    assert tahap_map["bantuan_tiba"]["selesai"] is True
    assert tahap_map["selesai"]["selesai"] is False


def test_admin_rbac_list_filter_and_nearest_posko(client, db, base_data):
    admin = base_data["admin"]
    relawan = base_data["relawan"]
    posko_center = base_data["posko"]
    posko_user = _create_posko_user(db, posko_center.id)

    # Create additional poskos (3 active at different distances + 1 inactive nearby).
    p_near = Posko(
        nama_posko="Posko Dekat",
        alamat="Dekat",
        lat=Decimal("-0.9472000"),
        lng=Decimal("100.4173000"),
        kapasitas_jiwa=80,
        jml_pengungsi=10,
        is_active=True,
    )
    p_mid = Posko(
        nama_posko="Posko Sedang",
        alamat="Sedang",
        lat=Decimal("-0.9550000"),
        lng=Decimal("100.4200000"),
        kapasitas_jiwa=100,
        jml_pengungsi=20,
        is_active=True,
    )
    p_far = Posko(
        nama_posko="Posko Jauh",
        alamat="Jauh",
        lat=Decimal("-0.9900000"),
        lng=Decimal("100.4500000"),
        kapasitas_jiwa=120,
        jml_pengungsi=30,
        is_active=True,
    )
    p_inactive = Posko(
        nama_posko="Posko Nonaktif",
        alamat="Nonaktif",
        lat=Decimal("-0.9471000"),
        lng=Decimal("100.4172000"),
        kapasitas_jiwa=50,
        jml_pengungsi=0,
        is_active=False,
    )
    db.add_all([p_near, p_mid, p_far, p_inactive])
    db.commit()

    # Submit 2 reports.
    r1 = _submit_report(
        client,
        _form_data(
            jenis_bencana="banjir",
            alamat="Jl. Pemuda 100%",
            nama_pelapor="Andi",
            lat="-0.9471500",
            lng="100.4172500",
        ),
        foto=("r1.jpg", VALID_JPEG, "image/jpeg"),
    )
    r2 = _submit_report(
        client,
        _form_data(
            jenis_bencana="gempa",
            alamat="Jl. Veteran",
            nama_pelapor="Rina",
        ),
    )
    assert r1.status_code == 201 and r2.status_code == 201

    # Unauthenticated / non-admin RBAC rejected.
    assert client.get(f"{API}/laporan-bencana").status_code == 401
    assert (
        client.get(f"{API}/laporan-bencana", headers=_auth_headers(relawan)).status_code
        == 403
    )
    assert (
        client.get(
            f"{API}/laporan-bencana", headers=_auth_headers(posko_user)
        ).status_code
        == 403
    )

    # Admin list default order: menunggu first, created_at DESC.
    list_res = client.get(f"{API}/laporan-bencana", headers=_auth_headers(admin))
    assert list_res.status_code == 200, list_res.text
    lb = list_res.json()
    assert lb["total"] == 2
    assert lb["jumlah_menunggu"] == 2
    assert lb["items"][0]["kode_laporan"] == r2.json()["kode_laporan"]

    # Mark r2 as ditolak -> r1 (menunggu) must move to top.
    r2_id = lb["items"][0]["id"]
    r1_id = lb["items"][1]["id"]
    assert (
        client.patch(
            f"{API}/laporan-bencana/{r2_id}/tindak-lanjut",
            headers=_auth_headers(admin),
            json={"aksi": "tolak", "alasan_tolak": "Laporan duplikat"},
        ).status_code
        == 200
    )

    list_sorted = client.get(f"{API}/laporan-bencana", headers=_auth_headers(admin)).json()
    assert list_sorted["jumlah_menunggu"] == 1
    assert list_sorted["items"][0]["id"] == r1_id
    assert list_sorted["items"][0]["status"] == "menunggu"

    # Filter status, jenis_bencana, and LIKE-escaped search.
    assert (
        client.get(
            f"{API}/laporan-bencana?status=ditolak", headers=_auth_headers(admin)
        ).json()["total"]
        == 1
    )
    assert (
        client.get(
            f"{API}/laporan-bencana?jenis_bencana=banjir",
            headers=_auth_headers(admin),
        ).json()["total"]
        == 1
    )
    assert (
        client.get(
            f"{API}/laporan-bencana?search=100%25", headers=_auth_headers(admin)
        ).json()["total"]
        == 1
    )
    assert (
        client.get(
            f"{API}/laporan-bencana?search=80%20cm", headers=_auth_headers(admin)
        ).json()["total"]
        == 2
    )

    # Admin detail shows raw phone, tokenized internal file URL, and max 3 nearest active poskos.
    detail_res = client.get(
        f"{API}/laporan-bencana/{r1_id}", headers=_auth_headers(admin)
    )
    assert detail_res.status_code == 200, detail_res.text
    d = detail_res.json()
    assert d["no_hp_pelapor"] == "081234560002"
    assert d["foto_kejadian_url"] is not None
    assert client.get(d["foto_kejadian_url"]).status_code == 200
    assert len(d["posko_terdekat"]) == 3
    names = [p["nama_posko"] for p in d["posko_terdekat"]]
    assert "Posko Nonaktif" not in names
    assert "Posko Jauh" not in names
    distances = [p["jarak_meter"] for p in d["posko_terdekat"]]
    assert distances == sorted(distances)

    # Non-admin denied on detail & tindak-lanjut.
    assert (
        client.get(
            f"{API}/laporan-bencana/{r1_id}", headers=_auth_headers(relawan)
        ).status_code
        == 403
    )
    assert (
        client.patch(
            f"{API}/laporan-bencana/{r1_id}/tindak-lanjut",
            headers=_auth_headers(posko_user),
            json={"aksi": "selesai"},
        ).status_code
        == 403
    )


def test_admin_tindak_lanjut_all_actions_and_conflicts(client, db, base_data):
    admin = base_data["admin"]
    headers = _auth_headers(admin)

    # Inactive posko cannot be linked.
    inactive_posko = Posko(
        nama_posko="Posko Tutup",
        alamat="Alamat Tutup",
        lat=Decimal("-0.9400000"),
        lng=Decimal("100.4100000"),
        kapasitas_jiwa=50,
        jml_pengungsi=0,
        is_active=False,
    )
    db.add(inactive_posko)
    db.commit()

    # Submit report with estimasi_terdampak=77.
    res = _submit_report(client, _form_data(estimasi_terdampak="77"))
    assert res.status_code == 201
    laporan = db.scalar(
        select(LaporanBencana).where(
            LaporanBencana.kode_laporan == res.json()["kode_laporan"]
        )
    )
    assert laporan is not None

    # tolak requires non-empty alasan_tolak -> 422.
    assert (
        client.patch(
            f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
            headers=headers,
            json={"aksi": "tolak", "alasan_tolak": "   "},
        ).status_code
        == 422
    )

    # selesai from menunggu -> 409.
    assert (
        client.patch(
            f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
            headers=headers,
            json={"aksi": "selesai"},
        ).status_code
        == 409
    )

    # tautkan_posko to non-existent -> 404; to inactive -> 422.
    assert (
        client.patch(
            f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
            headers=headers,
            json={"aksi": "tautkan_posko", "posko_id": 999999},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
            headers=headers,
            json={"aksi": "tautkan_posko", "posko_id": inactive_posko.id},
        ).status_code
        == 422
    )

    # buat_posko atomically creates new Posko defaulting jml_pengungsi to estimasi_terdampak (77).
    buat_res = client.patch(
        f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
        headers=headers,
        json={
            "aksi": "buat_posko",
            "posko_baru": {
                "nama_posko": "Posko Darurat Padang Utara",
                "kecamatan": "Padang Utara",
                "alamat": "Lapangan Merdeka",
                "kapasitas_jiwa": 200,
                "lat": "-0.912345678",
                "lng": "100.354321987",
                "kontak_posko": "0811111111",
            },
        },
    )
    assert buat_res.status_code == 200, buat_res.text
    bd = buat_res.json()
    assert bd["status"] == "diproses"
    assert bd["posko_id"] is not None
    assert bd["ditinjau_oleh"] == admin.id
    assert bd["ditinjau_at"] is not None
    assert bd["posko"]["nama_posko"] == "Posko Darurat Padang Utara"
    assert bd["posko"]["jml_pengungsi"] == 77
    assert bd["posko"]["kapasitas_jiwa"] == 200

    # Invalid transitions from diproses -> 409.
    assert (
        client.patch(
            f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
            headers=headers,
            json={"aksi": "tolak", "alasan_tolak": "Terlambat"},
        ).status_code
        == 409
    )
    assert (
        client.patch(
            f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
            headers=headers,
            json={"aksi": "tautkan_posko", "posko_id": base_data["posko"].id},
        ).status_code
        == 409
    )

    # selesai from diproses -> 200.
    selesai_res = client.patch(
        f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
        headers=headers,
        json={"aksi": "selesai"},
    )
    assert selesai_res.status_code == 200, selesai_res.text
    assert selesai_res.json()["status"] == "selesai"

    # selesai again -> 409.
    assert (
        client.patch(
            f"{API}/laporan-bencana/{laporan.id}/tindak-lanjut",
            headers=headers,
            json={"aksi": "selesai"},
        ).status_code
        == 409
    )


def test_public_rate_limiter_enforces_429_and_reset(client):
    for i in range(5):
        res = _submit_report(client, _form_data(deskripsi=f"Laporan ke-{i + 1}"))
        assert res.status_code == 201, res.text

    blocked = _submit_report(client, _form_data(deskripsi="Laporan ke-6"))
    assert blocked.status_code == 429
    assert int(blocked.headers.get("retry-after", "0")) >= 1

    # Reset restores quota.
    public_report_rate_limiter.reset()
    allowed_again = _submit_report(client, _form_data(deskripsi="Setelah reset"))
    assert allowed_again.status_code == 201

    # Per-IP isolation sanity check.
    rl = SlidingWindowRateLimiter(max_requests=2, window_seconds=60)
    assert rl.allow("10.0.0.1")[0] is True
    assert rl.allow("10.0.0.1")[0] is True
    assert rl.allow("10.0.0.1")[0] is False
    assert rl.allow("10.0.0.2")[0] is True
