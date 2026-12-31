import base64
from collections.abc import Sequence
from dataclasses import dataclass
import json
import logging
import time
from typing import Any, Literal, TypeVar

import httpx
from pydantic import BaseModel, ValidationError

from app.core.config import settings
from app.schemas.ai import (
    AiProvider,
    OcrManifestItemOut,
    ParseRequestItemOut,
    RawOcrManifestOutput,
    RawParseRequestOutput,
    RawSummarizeNotesOutput,
    RawVerifyProofOutput,
)
from app.services.file_service import ValidatedImage

logger = logging.getLogger(__name__)

TModel = TypeVar("TModel", bound=BaseModel)

GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models"
GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions"

FALLBACK_MESSAGE = (
    "Layanan AI sementara tidak tersedia. Silakan isi data secara manual."
)
_MIN_ATTEMPT_BUDGET_SECONDS = 2.0
_MAX_SINGLE_ATTEMPT_SECONDS = 12.0
_MAX_RAW_OUTPUT_CHARS = 60_000


class AiServiceUnavailableError(RuntimeError):
    """Raised when all configured Cloud AI providers fail or time out."""

    def __init__(self, message: str = FALLBACK_MESSAGE) -> None:
        super().__init__(message)
        self.message = message


class _ProviderAttemptError(Exception):
    """Recoverable error from a single provider attempt."""


@dataclass(frozen=True)
class _ProviderCandidate:
    provider: AiProvider
    api_key: str
    model: str
    label: str


@dataclass(frozen=True)
class CatalogBarang:
    id: int
    nama_barang: str
    satuan_dasar: str
    nama_kemasan: str | None = None
    isi_per_kemasan: float | None = None


@dataclass(frozen=True)
class CatalogDonatur:
    id: int
    nama_donatur: str


@dataclass(frozen=True)
class AiCallResult:
    provider: AiProvider
    raw_output: str
    parsed: BaseModel


# --- System prompts terpisah (1 method = 1 system prompt = 1 skema Pydantic) ---

OCR_MANIFEST_SYSTEM_PROMPT = """Kamu adalah asisten OCR logistik bencana untuk Admin Gudang LogiSiaga.
Tugasmu membaca foto nota/surat jalan donasi lalu mengekstrak draf JSON murni.

Aturan ketat:
1. Keluarkan HANYA objek JSON valid tanpa teks tambahan atau markdown.
2. Cocokkan barang ke katalog aktif yang diberikan. Jika ragu atau barang tidak ada di katalog, isi "barang_id": null.
3. Konversi kuantitas ke satuan dasar katalog bila informasi kemasan jelas (misal 1 Karung Beras = 25 kg -> qty: 25). Jika kemasan tidak jelas, tulis qty apa adanya sesuai nota.
4. Semua nilai "qty" wajib angka > 0. Jangan masukkan item tanpa kuantitas jelas.
5. Cocokkan donatur ke daftar donatur aktif jika namanya cocok persis atau sangat jelas sama; jika tidak, isi "donatur_id": null dan tetap isi "nama_donatur" sesuai tulisan di nota.
6. Jangan mengarang barang yang tidak terlihat pada foto.

Format JSON wajib:
{
  "donatur_id": null,
  "nama_donatur": "string atau null",
  "catatan": "ringkasan singkat nota atau null",
  "items": [
    {
      "barang_id": 1,
      "nama_barang": "string",
      "qty": 100,
      "satuan": "kg"
    }
  ]
}"""

PARSE_REQUEST_SYSTEM_PROMPT = """Kamu adalah asisten ekstraksi pesan darurat logistik bencana untuk LogiSiaga.
Tugasmu membaca pesan teks lapangan (mis. WhatsApp) dan mengubahnya menjadi draf permintaan bantuan berformat JSON murni.

Aturan ketat:
1. Keluarkan HANYA objek JSON valid tanpa teks tambahan atau markdown.
2. Cocokkan barang ke katalog aktif yang diberikan. Jika tidak yakin atau barang tidak ada di katalog, isi "barang_id": null.
3. Semua "qty" wajib angka > 0 dalam satuan dasar katalog bila kemasan jelas.
4. Rangkum kondisi akses, pengungsi, atau kendala lapangan ke dalam "catatan_lapangan".
5. Berikan 0-5 "tag_urgensi" singkat dalam Bahasa Indonesia (contoh: ["Air Bersih", "Pangan", "Kesehatan"]).
6. Jangan mengarang item yang tidak disebutkan di pesan.

Format JSON wajib:
{
  "items": [
    {
      "barang_id": 1,
      "nama_barang": "string",
      "qty": 50,
      "satuan": "kg"
    }
  ],
  "catatan_lapangan": "string atau null",
  "tag_urgensi": ["Air Bersih"]
}"""

SUMMARIZE_NOTES_SYSTEM_PROMPT = """Kamu adalah analis operasional distribusi logistik bencana LogiSiaga di Kota Padang.
Tugasmu membuat ringkasan eksekutif Bahasa Indonesia yang tegas, lugas, dan operasional berdasarkan data numerik resmi yang diberikan.

Aturan ketat:
1. Keluarkan HANYA objek JSON valid tanpa teks tambahan atau markdown.
2. Gunakan HANYA angka dan fakta dari konteks data yang diberikan. Dilarang mengarang statistik, nama posko, atau kode transaksi baru.
3. Gunakan satuan eksplisit (kg, liter, unit) dan bulatkan skor prioritas ke bilangan bulat bila menyebutkannya.
4. Prioritaskan posko dengan skor tertinggi, stok gudang menipis, serta pengiriman dengan laporan kendala/gagal.

Format JSON wajib:
{
  "ringkasan_situasi": "1 paragraf ringkas situasi lapangan dalam Bahasa Indonesia",
  "prioritas_utama": ["poin prioritas 1", "poin prioritas 2"],
  "rekomendasi_aksi": ["langkah konkret 1", "langkah konkret 2"]
}"""

VERIFY_PROOF_SYSTEM_PROMPT = """Kamu adalah pemeriksa kewajaran foto bukti serah-terima logistik bencana LogiSiaga.
Tugasmu melakukan sanity check apakah foto tampak memuat barang bantuan logistik (mis. kardus, karung beras, galon air, selimut, tenda, paket logistik) dan cukup jelas dilihat.

Aturan ketat:
1. Keluarkan HANYA objek JSON valid tanpa teks tambahan atau markdown.
2. JANGAN mencoba menghitung jumlah tumpukan barang secara presisi; fokus hanya pada kelayakan dan relevansi foto.
3. Set "is_valid_proof": false jika foto gelap total, buram parah, tidak menampilkan barang logistik, atau tidak relevan.
4. Jika "is_valid_proof": false, jelaskan singkat pada "alasan". Jika true, set "alasan": null.

Format JSON wajib:
{
  "is_valid_proof": true,
  "ringkasan_deteksi": "deskripsi singkat objek yang tampak di foto",
  "alasan": null
}"""


def _strip_code_fence(text: str) -> str:
    stripped = text.strip()
    if stripped.startswith("```"):
        lines = stripped.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        stripped = "\n".join(lines).strip()
    return stripped


def _extract_json_object(raw_text: str) -> Any:
    cleaned = _strip_code_fence(raw_text)
    if not cleaned:
        raise _ProviderAttemptError("Respons AI kosong")
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError as exc:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end != -1 and end > start:
            try:
                return json.loads(cleaned[start : end + 1])
            except json.JSONDecodeError:
                pass
        raise _ProviderAttemptError("Output AI bukan JSON valid") from exc


def _truncate_raw(raw_text: str) -> str:
    if len(raw_text) <= _MAX_RAW_OUTPUT_CHARS:
        return raw_text
    return raw_text[:_MAX_RAW_OUTPUT_CHARS]


def _build_candidates(
    *, multimodal: bool
) -> list[_ProviderCandidate]:
    candidates: list[_ProviderCandidate] = []
    gemini_key1 = settings.GEMINI_API_KEY.strip()
    gemini_key2 = settings.GEMINI_FALLBACK_API_KEY.strip()
    gemini_model = settings.GEMINI_MODEL.strip()
    gemini_fallback_model = settings.GEMINI_FALLBACK_MODEL.strip()
    groq_key = settings.GROQ_API_KEY.strip()
    groq_model = (
        settings.GROQ_VISION_MODEL.strip()
        if multimodal
        else settings.GROQ_MODEL.strip()
    )

    # Lapis 1: Gemini Key 1 + GEMINI_MODEL
    if gemini_key1 and gemini_model:
        candidates.append(
            _ProviderCandidate(
                provider="gemini",
                api_key=gemini_key1,
                model=gemini_model,
                label="gemini-key1",
            )
        )

    # Lapis 2: Gemini Key 2 + GEMINI_MODEL
    if gemini_key2 and gemini_model:
        candidates.append(
            _ProviderCandidate(
                provider="gemini",
                api_key=gemini_key2,
                model=gemini_model,
                label="gemini-key2",
            )
        )

    # Opsional: GEMINI_FALLBACK_MODEL jika diisi & berbeda dari model utama
    if (
        gemini_fallback_model
        and gemini_fallback_model != gemini_model
        and (gemini_key2 or gemini_key1)
    ):
        candidates.append(
            _ProviderCandidate(
                provider="gemini",
                api_key=gemini_key2 or gemini_key1,
                model=gemini_fallback_model,
                label="gemini-fallback-model",
            )
        )

    # Lapis 3: Groq last-resort
    if groq_key and groq_model:
        candidates.append(
            _ProviderCandidate(
                provider="groq",
                api_key=groq_key,
                model=groq_model,
                label="groq",
            )
        )

    return candidates


def _is_retryable_status(status_code: int) -> bool:
    return status_code == 429 or status_code >= 500


async def _call_gemini(
    *,
    candidate: _ProviderCandidate,
    system_prompt: str,
    user_text: str,
    image: ValidatedImage | None,
    timeout_seconds: float,
) -> str:
    url = f"{GEMINI_BASE_URL}/{candidate.model}:generateContent"
    parts: list[dict[str, Any]] = [{"text": user_text}]
    if image is not None:
        encoded = base64.b64encode(image.data).decode("ascii")
        parts.append(
            {
                "inline_data": {
                    "mime_type": image.media_type,
                    "data": encoded,
                }
            }
        )

    payload: dict[str, Any] = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
        },
    }
    headers = {
        "x-goog-api-key": candidate.api_key,
        "Content-Type": "application/json",
    }

    async with httpx.AsyncClient(timeout=timeout_seconds) as client:
        response = await client.post(url, headers=headers, json=payload)

    if response.status_code != 200:
        if _is_retryable_status(response.status_code):
            raise _ProviderAttemptError(
                f"{candidate.label} mengembalikan HTTP {response.status_code}"
            )
        raise _ProviderAttemptError(
            f"{candidate.label} gagal HTTP {response.status_code}"
        )

    try:
        data = response.json()
        candidates = data.get("candidates") or []
        content_parts = (
            candidates[0].get("content", {}).get("parts") or []
            if candidates
            else []
        )
        texts = [
            str(part["text"])
            for part in content_parts
            if isinstance(part, dict) and part.get("text")
        ]
        if not texts:
            raise _ProviderAttemptError(
                f"{candidate.label} tidak mengembalikan teks"
            )
        return "\n".join(texts)
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise _ProviderAttemptError(
            f"Format respons {candidate.label} tidak valid"
        ) from exc


async def _call_groq(
    *,
    candidate: _ProviderCandidate,
    system_prompt: str,
    user_text: str,
    image: ValidatedImage | None,
    timeout_seconds: float,
) -> str:
    if image is not None:
        encoded = base64.b64encode(image.data).decode("ascii")
        user_content: Any = [
            {"type": "text", "text": user_text},
            {
                "type": "image_url",
                "image_url": {
                    "url": f"data:{image.media_type};base64,{encoded}"
                },
            },
        ]
    else:
        user_content = user_text

    payload: dict[str, Any] = {
        "model": candidate.model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ],
        "response_format": {"type": "json_object"},
        "temperature": 0.1,
    }
    headers = {
        "Authorization": f"Bearer {candidate.api_key}",
        "Content-Type": "application/json",
    }

    async with httpx.AsyncClient(timeout=timeout_seconds) as client:
        response = await client.post(
            GROQ_CHAT_COMPLETIONS_URL, headers=headers, json=payload
        )

    if response.status_code != 200:
        raise _ProviderAttemptError(
            f"{candidate.label} gagal HTTP {response.status_code}"
        )

    try:
        data = response.json()
        choices = data.get("choices") or []
        content = choices[0]["message"]["content"] if choices else None
        if not isinstance(content, str) or not content.strip():
            raise _ProviderAttemptError(
                f"{candidate.label} tidak mengembalikan teks"
            )
        return content
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise _ProviderAttemptError(
            f"Format respons {candidate.label} tidak valid"
        ) from exc


async def _execute_with_fallback(
    *,
    system_prompt: str,
    user_text: str,
    response_model: type[TModel],
    image: ValidatedImage | None = None,
) -> tuple[AiProvider, str, TModel]:
    multimodal = image is not None
    candidates = _build_candidates(multimodal=multimodal)
    if not candidates:
        logger.warning(
            "Tidak ada provider AI aktif (multimodal=%s).", multimodal
        )
        raise AiServiceUnavailableError()

    total_budget = max(
        _MIN_ATTEMPT_BUDGET_SECONDS,
        float(settings.AI_TIMEOUT_SECONDS),
    )
    deadline = time.monotonic() + total_budget

    for candidate in candidates:
        remaining = deadline - time.monotonic()
        if remaining < _MIN_ATTEMPT_BUDGET_SECONDS:
            logger.warning(
                "Budget timeout AI habis sebelum mencoba %s.", candidate.label
            )
            break

        attempt_timeout = min(_MAX_SINGLE_ATTEMPT_SECONDS, remaining)
        try:
            if candidate.provider == "gemini":
                raw_text = await _call_gemini(
                    candidate=candidate,
                    system_prompt=system_prompt,
                    user_text=user_text,
                    image=image,
                    timeout_seconds=attempt_timeout,
                )
            else:
                raw_text = await _call_groq(
                    candidate=candidate,
                    system_prompt=system_prompt,
                    user_text=user_text,
                    image=image,
                    timeout_seconds=attempt_timeout,
                )

            json_payload = _extract_json_object(raw_text)
            validated = response_model.model_validate(json_payload)
            return candidate.provider, _truncate_raw(raw_text), validated
        except (
            _ProviderAttemptError,
            httpx.TimeoutException,
            httpx.RequestError,
            ValidationError,
        ) as exc:
            logger.warning(
                "Percobaan AI %s gagal (%s): %s",
                candidate.label,
                type(exc).__name__,
                exc,
            )
            continue

    raise AiServiceUnavailableError()


def _format_barang_catalog(katalog_barang: Sequence[CatalogBarang]) -> str:
    rows = [
        {
            "id": item.id,
            "nama_barang": item.nama_barang,
            "satuan_dasar": item.satuan_dasar,
            "nama_kemasan": item.nama_kemasan,
            "isi_per_kemasan": item.isi_per_kemasan,
        }
        for item in katalog_barang
    ]
    return json.dumps(rows, ensure_ascii=False)


def _format_donatur_catalog(katalog_donatur: Sequence[CatalogDonatur]) -> str:
    rows = [
        {"id": item.id, "nama_donatur": item.nama_donatur}
        for item in katalog_donatur
    ]
    return json.dumps(rows, ensure_ascii=False)


def sanitize_ocr_items(
    raw_items: Sequence[Any],
    katalog_barang: Sequence[CatalogBarang],
) -> list[OcrManifestItemOut]:
    barang_map = {item.id: item for item in katalog_barang}
    sanitized: list[OcrManifestItemOut] = []
    for item in raw_items:
        matched = (
            barang_map.get(item.barang_id)
            if item.barang_id is not None
            else None
        )
        if matched is not None:
            sanitized.append(
                OcrManifestItemOut(
                    barang_id=matched.id,
                    nama_barang=matched.nama_barang,
                    qty=round(float(item.qty), 2),
                    satuan=item.satuan or matched.satuan_dasar,
                    satuan_dasar=matched.satuan_dasar,
                    perlu_pilih_manual=False,
                )
            )
        else:
            sanitized.append(
                OcrManifestItemOut(
                    barang_id=None,
                    nama_barang=item.nama_barang.strip(),
                    qty=round(float(item.qty), 2),
                    satuan=item.satuan.strip() if item.satuan else None,
                    satuan_dasar=None,
                    perlu_pilih_manual=True,
                )
            )
    return sanitized


def sanitize_request_items(
    raw_items: Sequence[Any],
    katalog_barang: Sequence[CatalogBarang],
) -> list[ParseRequestItemOut]:
    barang_map = {item.id: item for item in katalog_barang}
    sanitized: list[ParseRequestItemOut] = []
    for item in raw_items:
        matched = (
            barang_map.get(item.barang_id)
            if item.barang_id is not None
            else None
        )
        if matched is not None:
            sanitized.append(
                ParseRequestItemOut(
                    barang_id=matched.id,
                    nama_barang=matched.nama_barang,
                    qty=round(float(item.qty), 2),
                    satuan=item.satuan or matched.satuan_dasar,
                    satuan_dasar=matched.satuan_dasar,
                    perlu_pilih_manual=False,
                )
            )
        else:
            sanitized.append(
                ParseRequestItemOut(
                    barang_id=None,
                    nama_barang=item.nama_barang.strip(),
                    qty=round(float(item.qty), 2),
                    satuan=item.satuan.strip() if item.satuan else None,
                    satuan_dasar=None,
                    perlu_pilih_manual=True,
                )
            )
    return sanitized


def sanitize_donatur_id(
    donatur_id: int | None,
    katalog_donatur: Sequence[CatalogDonatur],
) -> int | None:
    if donatur_id is None:
        return None
    valid_ids = {item.id for item in katalog_donatur}
    return donatur_id if donatur_id in valid_ids else None


def sanitize_tags(tags: Sequence[str]) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()
    for tag in tags:
        value = tag.strip()
        if not value:
            continue
        key = value.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(value[:50])
        if len(cleaned) >= 6:
            break
    return cleaned


def _clean_text_list(items: Sequence[str]) -> list[str]:
    return [item.strip() for item in items if item and item.strip()]


# --- Public methods (1 method = 1 system prompt = 1 skema Pydantic) ---


async def parse_ocr_manifest(
    *,
    image: ValidatedImage,
    katalog_barang: Sequence[CatalogBarang],
    katalog_donatur: Sequence[CatalogDonatur],
) -> tuple[AiProvider, str, RawOcrManifestOutput]:
    user_text = (
        "Baca foto nota/surat jalan donasi berikut dan keluarkan JSON sesuai skema.\n\n"
        f"Katalog barang aktif:\n{_format_barang_catalog(katalog_barang)}\n\n"
        f"Daftar donatur aktif:\n{_format_donatur_catalog(katalog_donatur)}"
    )
    return await _execute_with_fallback(
        system_prompt=OCR_MANIFEST_SYSTEM_PROMPT,
        user_text=user_text,
        response_model=RawOcrManifestOutput,
        image=image,
    )


async def parse_emergency_message(
    *,
    text: str,
    katalog_barang: Sequence[CatalogBarang],
) -> tuple[AiProvider, str, RawParseRequestOutput]:
    user_text = (
        "Ekstrak kebutuhan logistik, catatan lapangan, dan tag urgensi dari pesan berikut.\n\n"
        f"Katalog barang aktif:\n{_format_barang_catalog(katalog_barang)}\n\n"
        f"Pesan lapangan:\n{text}"
    )
    return await _execute_with_fallback(
        system_prompt=PARSE_REQUEST_SYSTEM_PROMPT,
        user_text=user_text,
        response_model=RawParseRequestOutput,
        image=None,
    )


async def generate_executive_summary(
    *,
    stats_context: dict[str, Any],
) -> tuple[AiProvider, str, RawSummarizeNotesOutput]:
    user_text = (
        "Buat ringkasan eksekutif operasional berdasarkan data resmi berikut:\n"
        f"{json.dumps(stats_context, ensure_ascii=False)}"
    )
    provider, raw_text, parsed = await _execute_with_fallback(
        system_prompt=SUMMARIZE_NOTES_SYSTEM_PROMPT,
        user_text=user_text,
        response_model=RawSummarizeNotesOutput,
        image=None,
    )
    cleaned = RawSummarizeNotesOutput(
        ringkasan_situasi=parsed.ringkasan_situasi.strip(),
        prioritas_utama=_clean_text_list(parsed.prioritas_utama),
        rekomendasi_aksi=_clean_text_list(parsed.rekomendasi_aksi),
    )
    return provider, raw_text, cleaned


async def verify_delivery_proof(
    *,
    image: ValidatedImage,
    kode_trx: str | None,
    nama_posko: str,
) -> tuple[AiProvider, str, RawVerifyProofOutput]:
    user_text = (
        f"Periksa kelayakan foto bukti serah-terima untuk pengiriman {kode_trx or '-'} "
        f"tujuan {nama_posko}. Fokus pada apakah foto jelas dan tampak memuat barang logistik bantuan."
    )
    provider, raw_text, parsed = await _execute_with_fallback(
        system_prompt=VERIFY_PROOF_SYSTEM_PROMPT,
        user_text=user_text,
        response_model=RawVerifyProofOutput,
        image=image,
    )
    alasan = parsed.alasan.strip() if parsed.alasan and parsed.alasan.strip() else None
    if parsed.is_valid_proof:
        alasan = None
    cleaned = RawVerifyProofOutput(
        is_valid_proof=parsed.is_valid_proof,
        ringkasan_deteksi=parsed.ringkasan_deteksi.strip(),
        alasan=alasan,
    )
    return provider, raw_text, cleaned
