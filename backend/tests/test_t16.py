from datetime import date, datetime, timezone
from decimal import Decimal
import json

import httpx
import pytest
from sqlalchemy import select

from app.core.config import settings
from app.core.security import create_access_token, hash_password
from app.models.audit import AiOcrResult, AiPhotoCheck
from app.models.master import User
from app.models.transaksi import DetailPengiriman, Pengiriman

MINIMAL_PNG = (
    b"\x89PNG\r\n\x1a\n"
    b"\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00"
    b"\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00"
    b"\xc9\xfe\x92\xef\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _auth_headers(user: User) -> dict[str, str]:
    token = create_access_token(user)
    return {"Authorization": f"Bearer {token}"}


def _configure_ai(monkeypatch, **overrides):
    defaults = {
        "GEMINI_API_KEY": "gem-key-1",
        "GEMINI_FALLBACK_API_KEY": "gem-key-2",
        "GEMINI_MODEL": "gemini-test-model",
        "GEMINI_FALLBACK_MODEL": "",
        "GROQ_API_KEY": "groq-key-1",
        "GROQ_MODEL": "groq-text-model",
        "GROQ_VISION_MODEL": "",
        "AI_TIMEOUT_SECONDS": 25.0,
        "MAX_AI_UPLOAD_SIZE_MB": 3,
    }
    defaults.update(overrides)
    for key, value in defaults.items():
        monkeypatch.setattr(settings, key, value)


def _make_gemini_response(payload: dict, status_code: int = 200) -> httpx.Response:
    return httpx.Response(
        status_code=status_code,
        json={
            "candidates": [
                {
                    "content": {
                        "parts": [{"text": json.dumps(payload, ensure_ascii=False)}]
                    }
                }
            ]
        },
    )


def _make_groq_response(payload: dict, status_code: int = 200) -> httpx.Response:
    return httpx.Response(
        status_code=status_code,
        json={
            "choices": [
                {
                    "message": {
                        "content": json.dumps(payload, ensure_ascii=False)
                    }
                }
            ]
        },
    )


def _install_mock_async_client(monkeypatch, handler):
    recorded: list[dict] = []

    class MockAsyncClient:
        def __init__(self, timeout=None, **kwargs):
            self.timeout = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, headers=None, json=None, **kwargs):
            call = {
                "url": url,
                "headers": dict(headers or {}),
                "json": json,
                "timeout": self.timeout,
            }
            recorded.append(call)
            return handler(call)

    monkeypatch.setattr(httpx, "AsyncClient", MockAsyncClient)
    return recorded


def _create_posko_user(db, posko_id: int) -> User:
    user = User(
        nama="Koordinator Posko",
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


def _create_pengiriman(db, base_data, relawan: User | None = None) -> Pengiriman:
    target_relawan = relawan or base_data["relawan"]
    pengiriman = Pengiriman(
        client_request_id="req-ai-proof-1",
        request_hash="a" * 64,
        kode_trx="TRX-20261231-00001",
        posko_id=base_data["posko"].id,
        admin_id=base_data["admin"].id,
        relawan_id=target_relawan.id,
        status="dalam_perjalanan",
        qr_token="qr-token-ai-test-123",
        pin_verifikasi="123456",
        tgl_kirim=datetime.now(timezone.utc).replace(tzinfo=None),
    )
    db.add(pengiriman)
    db.flush()
    db.add(
        DetailPengiriman(
            pengiriman_id=pengiriman.id,
            barang_id=base_data["barang1"].id,
            qty_kirim=Decimal("10.00"),
        )
    )
    db.commit()
    db.refresh(pengiriman)
    return pengiriman


def test_ocr_manifest_gemini_happy_path_and_sanitization(
    client, db, base_data, monkeypatch
):
    _configure_ai(monkeypatch)
    barang1 = base_data["barang1"]

    def handler(call):
        assert call["headers"]["x-goog-api-key"] == "gem-key-1"
        assert "key=" not in call["url"]
        return _make_gemini_response(
            {
                "donatur_id": 999999,
                "nama_donatur": "Donatur Luar",
                "catatan": "Nota donasi tahap 1",
                "items": [
                    {
                        "barang_id": barang1.id,
                        "nama_barang": "Beras",
                        "qty": 50,
                        "satuan": "kg",
                    },
                    {
                        "barang_id": 888888,
                        "nama_barang": "Susu Bayi",
                        "qty": 12,
                        "satuan": "kaleng",
                    },
                ],
            }
        )

    recorded = _install_mock_async_client(monkeypatch, handler)
    stok_before = float(barang1.stok_gudang)

    resp = client.post(
        "/api/v1/ai/ocr-manifest",
        headers=_auth_headers(base_data["admin"]),
        files={"image": ("nota.png", MINIMAL_PNG, "image/png")},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert len(recorded) == 1
    assert recorded[0]["timeout"] <= 12.0
    assert body["provider"] == "gemini"
    assert body["donatur_id"] is None
    assert body["nama_donatur"] == "Donatur Luar"
    assert len(body["items"]) == 2
    assert body["items"][0]["barang_id"] == barang1.id
    assert body["items"][0]["perlu_pilih_manual"] is False
    assert body["items"][1]["barang_id"] is None
    assert body["items"][1]["perlu_pilih_manual"] is True

    # Audit log tercatat di ai_ocr_results
    audit = db.scalars(select(AiOcrResult)).all()
    assert len(audit) == 1
    assert audit[0].tipe_input == "nota_foto"
    assert audit[0].provider == "gemini"
    assert audit[0].parsed_items_json["donatur_id"] is None

    # AI tidak boleh mengubah stok gudang
    db.refresh(barang1)
    assert float(barang1.stok_gudang) == stok_before


def test_parse_request_fallback_key1_to_key2(client, db, base_data, monkeypatch):
    _configure_ai(monkeypatch)
    posko_user = _create_posko_user(db, base_data["posko"].id)
    barang1 = base_data["barang1"]

    def handler(call):
        if call["headers"].get("x-goog-api-key") == "gem-key-1":
            return httpx.Response(status_code=429, json={"error": "rate limit"})
        assert call["headers"]["x-goog-api-key"] == "gem-key-2"
        return _make_gemini_response(
            {
                "items": [
                    {
                        "barang_id": barang1.id,
                        "nama_barang": "Beras",
                        "qty": 100,
                        "satuan": "kg",
                    }
                ],
                "catatan_lapangan": "Akses jalan utama tergenang",
                "tag_urgensi": ["Pangan", "pangan", "Air Bersih"],
            }
        )

    recorded = _install_mock_async_client(monkeypatch, handler)

    resp = client.post(
        "/api/v1/ai/parse-request",
        headers=_auth_headers(posko_user),
        json={"text": "Mohon kirim 100 kg beras segera, jalan tergenang."},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert len(recorded) == 2
    assert body["provider"] == "gemini"
    assert body["tag_urgensi"] == ["Pangan", "Air Bersih"]
    assert body["catatan_lapangan"] == "Akses jalan utama tergenang"

    audit = db.scalars(select(AiOcrResult)).all()
    assert len(audit) == 1
    assert audit[0].tipe_input == "pesan_teks"
    assert audit[0].provider == "gemini"


def test_parse_request_fallback_gemini_to_groq(client, db, base_data, monkeypatch):
    _configure_ai(monkeypatch)
    barang2 = base_data["barang2"]

    def handler(call):
        if "generativelanguage.googleapis.com" in call["url"]:
            if call["headers"].get("x-goog-api-key") == "gem-key-1":
                return httpx.Response(status_code=429, text="quota")
            return httpx.Response(status_code=503, text="unavailable")
        assert "api.groq.com" in call["url"]
        assert call["headers"]["Authorization"] == "Bearer groq-key-1"
        assert call["json"]["model"] == "groq-text-model"
        return _make_groq_response(
            {
                "items": [
                    {
                        "barang_id": barang2.id,
                        "nama_barang": "Air Bersih",
                        "qty": 200,
                        "satuan": "liter",
                    }
                ],
                "catatan_lapangan": "Kekurangan air bersih di posko",
                "tag_urgensi": ["Air Bersih"],
            }
        )

    recorded = _install_mock_async_client(monkeypatch, handler)

    resp = client.post(
        "/api/v1/ai/parse-request",
        headers=_auth_headers(base_data["admin"]),
        json={"text": "Butuh 200 liter air bersih segera."},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert len(recorded) == 3
    assert body["provider"] == "groq"
    assert body["items"][0]["barang_id"] == barang2.id

    audit = db.scalars(select(AiOcrResult)).all()
    assert len(audit) == 1
    assert audit[0].provider == "groq"


def test_all_providers_fail_returns_503_fallback(client, db, base_data, monkeypatch):
    _configure_ai(monkeypatch)

    def handler(call):
        if "generativelanguage.googleapis.com" in call["url"]:
            raise httpx.ReadTimeout("timeout", request=httpx.Request("POST", call["url"]))
        return httpx.Response(status_code=503, text="groq down")

    _install_mock_async_client(monkeypatch, handler)

    resp = client.post(
        "/api/v1/ai/summarize-notes",
        headers=_auth_headers(base_data["admin"]),
        json={"start_date": "2026-12-01", "end_date": "2026-12-31"},
    )
    assert resp.status_code == 503
    assert resp.json() == {
        "status": "fallback",
        "message": "Layanan AI sementara tidak tersedia. Silakan isi data secara manual.",
    }


def test_summarize_notes_uses_db_stats_without_mutating_db(
    client, db, base_data, monkeypatch
):
    _configure_ai(monkeypatch)
    _create_pengiriman(db, base_data)
    captured_prompt = {}

    def handler(call):
        captured_prompt["text"] = call["json"]["contents"][0]["parts"][0]["text"]
        return _make_gemini_response(
            {
                "ringkasan_situasi": "Situasi posko membutuhkan perhatian segera.",
                "prioritas_utama": ["Posko Test memiliki skor prioritas tinggi"],
                "rekomendasi_aksi": ["Pantau pengiriman TRX-20261231-00001"],
            }
        )

    _install_mock_async_client(monkeypatch, handler)

    today = date.today().isoformat()
    resp = client.post(
        "/api/v1/ai/summarize-notes",
        headers=_auth_headers(base_data["admin"]),
        json={"start_date": "2026-01-01", "end_date": today},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["provider"] == "gemini"
    assert "Posko Test" in captured_prompt["text"]
    assert "peringkat_posko" in captured_prompt["text"]
    assert "distribusi_periode" in captured_prompt["text"]
    assert len(db.scalars(select(AiOcrResult)).all()) == 0
    assert len(db.scalars(select(AiPhotoCheck)).all()) == 0


def test_ocr_manifest_skips_groq_when_vision_model_empty(
    client, db, base_data, monkeypatch
):
    _configure_ai(monkeypatch, GROQ_VISION_MODEL="")

    def handler(call):
        if "api.groq.com" in call["url"]:
            pytest.fail("Groq tidak boleh dipanggil untuk multimodal jika GROQ_VISION_MODEL kosong")
        return httpx.Response(status_code=429, text="quota")

    recorded = _install_mock_async_client(monkeypatch, handler)

    resp = client.post(
        "/api/v1/ai/ocr-manifest",
        headers=_auth_headers(base_data["admin"]),
        files={"image": ("nota.png", MINIMAL_PNG, "image/png")},
    )
    assert resp.status_code == 503
    assert len(recorded) == 2


def test_verify_proof_happy_path_and_ownership(client, db, base_data, monkeypatch):
    _configure_ai(monkeypatch)
    pengiriman = _create_pengiriman(db, base_data)
    other_relawan = User(
        nama="Relawan Lain",
        email="relawan2@test.id",
        password_hash=hash_password("secret"),
        role="relawan",
        is_active=True,
    )
    db.add(other_relawan)
    db.commit()
    db.refresh(other_relawan)

    def handler(call):
        return _make_gemini_response(
            {
                "is_valid_proof": True,
                "ringkasan_deteksi": "Terlihat karung beras dan kardus logistik.",
                "alasan": None,
            }
        )

    _install_mock_async_client(monkeypatch, handler)

    # Relawan lain ditolak (403)
    forbidden = client.post(
        "/api/v1/ai/verify-proof",
        headers=_auth_headers(other_relawan),
        data={"pengiriman_id": str(pengiriman.id)},
        files={"image": ("bukti.png", MINIMAL_PNG, "image/png")},
    )
    assert forbidden.status_code == 403

    # Relawan pemilik lolos & menyimpan audit ai_photo_checks
    ok = client.post(
        "/api/v1/ai/verify-proof",
        headers=_auth_headers(base_data["relawan"]),
        data={"pengiriman_id": str(pengiriman.id)},
        files={"image": ("bukti.png", MINIMAL_PNG, "image/png")},
    )
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["provider"] == "gemini"
    assert body["is_valid_proof"] is True
    assert body["pengiriman_id"] == pengiriman.id

    checks = db.scalars(select(AiPhotoCheck)).all()
    assert len(checks) == 1
    assert checks[0].pengiriman_id == pengiriman.id
    assert checks[0].provider == "gemini"
    assert checks[0].is_valid_proof is True


def test_security_upload_limits_and_rbac(client, db, base_data, monkeypatch):
    _configure_ai(monkeypatch)
    posko_user = _create_posko_user(db, base_data["posko"].id)
    pengiriman = _create_pengiriman(db, base_data)

    # Jangan pernah sampai memanggil provider AI pada error validasi klien
    def fail_if_called(call):
        pytest.fail("Provider AI tidak boleh dipanggil untuk input klien tidak valid")

    _install_mock_async_client(monkeypatch, fail_if_called)

    # > 3 MB ditolak (413)
    oversized = MINIMAL_PNG + b"\x00" * (3 * 1024 * 1024 + 10)
    resp_big = client.post(
        "/api/v1/ai/ocr-manifest",
        headers=_auth_headers(base_data["admin"]),
        files={"image": ("big.png", oversized, "image/png")},
    )
    assert resp_big.status_code == 413

    # Magic bytes palsu ditolak (400)
    resp_fake = client.post(
        "/api/v1/ai/ocr-manifest",
        headers=_auth_headers(base_data["admin"]),
        files={"image": ("fake.png", b"not-a-real-image", "image/png")},
    )
    assert resp_fake.status_code == 400

    # RBAC per endpoint (403)
    assert (
        client.post(
            "/api/v1/ai/ocr-manifest",
            headers=_auth_headers(posko_user),
            files={"image": ("nota.png", MINIMAL_PNG, "image/png")},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/ai/parse-request",
            headers=_auth_headers(base_data["relawan"]),
            json={"text": "butuh air"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/ai/summarize-notes",
            headers=_auth_headers(posko_user),
            json={"start_date": "2026-12-01", "end_date": "2026-12-31"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/ai/verify-proof",
            headers=_auth_headers(posko_user),
            data={"pengiriman_id": str(pengiriman.id)},
            files={"image": ("bukti.png", MINIMAL_PNG, "image/png")},
        ).status_code
        == 403
    )

    # Input teks kosong / rentang tanggal terbalik (422)
    assert (
        client.post(
            "/api/v1/ai/parse-request",
            headers=_auth_headers(posko_user),
            json={"text": "   "},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/ai/summarize-notes",
            headers=_auth_headers(base_data["admin"]),
            json={"start_date": "2026-12-31", "end_date": "2026-12-01"},
        ).status_code
        == 422
    )


def test_candidate_dedup_and_item_merge_skip_zero(
    client, db, base_data, monkeypatch
):
    _configure_ai(
        monkeypatch,
        GEMINI_API_KEY="same-key",
        GEMINI_FALLBACK_API_KEY="same-key",
        GROQ_API_KEY="",
    )
    barang1 = base_data["barang1"]

    def handler(call):
        return _make_gemini_response(
            {
                "donatur_id": None,
                "nama_donatur": None,
                "catatan": None,
                "items": [
                    {
                        "barang_id": barang1.id,
                        "nama_barang": "Beras",
                        "qty": 25.5,
                        "satuan": "kg",
                    },
                    {
                        "barang_id": barang1.id,
                        "nama_barang": "Beras",
                        "qty": 14.5,
                        "satuan": "kg",
                    },
                    {
                        "barang_id": barang1.id,
                        "nama_barang": "Beras Debu",
                        "qty": 0.001,
                        "satuan": "kg",
                    },
                ],
            }
        )

    recorded = _install_mock_async_client(monkeypatch, handler)
    resp = client.post(
        "/api/v1/ai/ocr-manifest",
        headers=_auth_headers(base_data["admin"]),
        files={"image": ("nota.png", MINIMAL_PNG, "image/png")},
    )
    assert resp.status_code == 200, resp.text
    assert len(recorded) == 1
    items = resp.json()["items"]
    assert len(items) == 1
    assert items[0]["barang_id"] == barang1.id
    assert items[0]["qty"] == 40.0

    # Uji deduplikasi saat provider mengembalikan 429 (hanya 1 percobaan, bukan 2)
    def rate_limited(call):
        return httpx.Response(status_code=429, text="quota")

    recorded_429 = _install_mock_async_client(monkeypatch, rate_limited)
    resp_503 = client.post(
        "/api/v1/ai/ocr-manifest",
        headers=_auth_headers(base_data["admin"]),
        files={"image": ("nota.png", MINIMAL_PNG, "image/png")},
    )
    assert resp_503.status_code == 503
    assert len(recorded_429) == 1
