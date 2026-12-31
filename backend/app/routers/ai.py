from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.security import ensure_relawan_owner, require_admin, require_roles
from app.models.audit import AiOcrResult, AiPhotoCheck
from app.models.master import BarangLogistik, Donatur, Posko, User
from app.models.transaksi import DetailPengiriman, Pengiriman
from app.schemas.ai import (
    OcrManifestOut,
    ParseRequestIn,
    ParseRequestOut,
    SummarizeNotesIn,
    SummarizeNotesOut,
    VerifyProofOut,
)
from app.services import ai_service
from app.services.ai_service import (
    AiServiceUnavailableError,
    CatalogBarang,
    CatalogDonatur,
)
from app.services.file_service import (
    UploadTooLargeError,
    UploadValidationError,
    ValidatedImage,
    read_upload_file,
)
from app.services.scoring_service import rank_posko_scores

WIB = ZoneInfo("Asia/Jakarta")

router = APIRouter(prefix="/ai", tags=["Cloud AI"])


def _fallback_response(message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "fallback", "message": message},
    )


def _validate_ai_image(upload: UploadFile) -> ValidatedImage:
    try:
        return read_upload_file(upload, max_size_mb=settings.MAX_AI_UPLOAD_SIZE_MB)
    except UploadTooLargeError as exc:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=str(exc),
        ) from exc
    except UploadValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc


def _load_active_barang(db: Session) -> list[CatalogBarang]:
    rows = db.scalars(
        select(BarangLogistik)
        .where(BarangLogistik.is_active.is_(True))
        .order_by(BarangLogistik.id.asc())
    ).all()
    return [
        CatalogBarang(
            id=row.id,
            nama_barang=row.nama_barang,
            satuan_dasar=row.satuan_dasar,
            nama_kemasan=row.nama_kemasan,
            isi_per_kemasan=(
                float(row.isi_per_kemasan)
                if row.isi_per_kemasan is not None
                else None
            ),
        )
        for row in rows
    ]


def _load_active_donatur(db: Session) -> list[CatalogDonatur]:
    rows = db.scalars(
        select(Donatur)
        .where(Donatur.is_active.is_(True))
        .order_by(Donatur.id.asc())
    ).all()
    return [
        CatalogDonatur(id=row.id, nama_donatur=row.nama_donatur)
        for row in rows
    ]


def _wib_bounds_utc_naive(
    start_date: date, end_date: date
) -> tuple[datetime, datetime]:
    start_local = datetime.combine(start_date, time.min, tzinfo=WIB)
    end_local = datetime.combine(
        end_date + timedelta(days=1), time.min, tzinfo=WIB
    )
    return (
        start_local.astimezone(timezone.utc).replace(tzinfo=None),
        end_local.astimezone(timezone.utc).replace(tzinfo=None),
    )


def _build_summary_context(
    db: Session, start_date: date, end_date: date
) -> dict:
    start_utc, end_exclusive_utc = _wib_bounds_utc_naive(start_date, end_date)

    # 1. Skor prioritas posko aktif on-read
    ranked = rank_posko_scores(db)
    posko_prioritas = [
        {
            "posko_id": posko.id,
            "nama_posko": posko.nama_posko,
            "jml_pengungsi": posko.jml_pengungsi,
            "kapasitas_jiwa": posko.kapasitas_jiwa,
            "skor_prioritas": int(round(score.skor_prioritas)),
            "status_urgensi": score.status_urgensi,
            "hari_jeda": score.rincian_bobot.get("hari_jeda"),
        }
        for posko, score in ranked
    ]
    count_mendesak = sum(
        1 for _, score in ranked if score.status_urgensi == "sangat_mendesak"
    )
    count_siaga = sum(
        1 for _, score in ranked if score.status_urgensi == "siaga"
    )
    count_aman = sum(
        1 for _, score in ranked if score.status_urgensi == "aman"
    )

    # 2. Stok gudang kritis / menipis
    critical_rows = db.scalars(
        select(BarangLogistik)
        .where(
            BarangLogistik.is_active.is_(True),
            BarangLogistik.stok_gudang <= BarangLogistik.min_stok_alert,
        )
        .order_by(BarangLogistik.stok_gudang.asc(), BarangLogistik.id.asc())
    ).all()
    stok_menipis = [
        {
            "nama_barang": barang.nama_barang,
            "stok_gudang": float(barang.stok_gudang),
            "stok_dalam_perjalanan": float(barang.stok_dalam_perjalanan),
            "min_stok_alert": float(barang.min_stok_alert),
            "satuan_dasar": barang.satuan_dasar,
        }
        for barang in critical_rows
    ]

    # 3. Rekap distribusi periode WIB
    pengiriman_rows = list(
        db.scalars(
            select(Pengiriman)
            .where(
                Pengiriman.tgl_kirim >= start_utc,
                Pengiriman.tgl_kirim < end_exclusive_utc,
            )
            .order_by(Pengiriman.tgl_kirim.desc(), Pengiriman.id.desc())
        ).all()
    )
    posko_name_map = {posko.id: posko.nama_posko for posko, _ in ranked}
    kendala_list = [
        {
            "kode_trx": p.kode_trx or f"#{p.id}",
            "nama_posko": posko_name_map.get(p.posko_id, f"Posko #{p.posko_id}"),
            "alasan_retur": p.alasan_retur or "Kendala lapangan dilaporkan",
        }
        for p in pengiriman_rows
        if p.dilaporkan_gagal_at is not None and p.status == "dalam_perjalanan"
    ]

    barang_ringkasan: list[dict] = []
    if pengiriman_rows:
        pengiriman_ids = [p.id for p in pengiriman_rows]
        agg_rows = db.execute(
            select(
                BarangLogistik.nama_barang,
                BarangLogistik.satuan_dasar,
                func.coalesce(func.sum(DetailPengiriman.qty_kirim), 0),
                func.coalesce(func.sum(DetailPengiriman.qty_diterima), 0),
            )
            .join(
                DetailPengiriman,
                DetailPengiriman.barang_id == BarangLogistik.id,
            )
            .where(DetailPengiriman.pengiriman_id.in_(pengiriman_ids))
            .group_by(
                BarangLogistik.id,
                BarangLogistik.nama_barang,
                BarangLogistik.satuan_dasar,
            )
            .order_by(BarangLogistik.id.asc())
        ).all()
        barang_ringkasan = [
            {
                "nama_barang": nama,
                "satuan_dasar": satuan,
                "total_qty_kirim": float(Decimal(str(qty_kirim))),
                "total_qty_diterima": float(Decimal(str(qty_diterima))),
            }
            for nama, satuan, qty_kirim, qty_diterima in agg_rows
        ]

    return {
        "periode_wib": {
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
        },
        "ringkasan_posko": {
            "total_posko_aktif": len(ranked),
            "sangat_mendesak": count_mendesak,
            "siaga": count_siaga,
            "aman": count_aman,
            "peringkat_posko": posko_prioritas[:10],
        },
        "stok_gudang_menipis": stok_menipis[:15],
        "distribusi_periode": {
            "total_pengiriman": len(pengiriman_rows),
            "dalam_perjalanan": sum(
                1 for p in pengiriman_rows if p.status == "dalam_perjalanan"
            ),
            "terkirim_utuh": sum(
                1 for p in pengiriman_rows if p.status == "terkirim_utuh"
            ),
            "terkirim_sebagian": sum(
                1 for p in pengiriman_rows if p.status == "terkirim_sebagian"
            ),
            "gagal_retur": sum(
                1 for p in pengiriman_rows if p.status == "gagal_retur"
            ),
            "dilaporkan_gagal_aktif": kendala_list[:10],
            "rekap_per_barang": barang_ringkasan[:15],
        },
    }


@router.post("/ocr-manifest", response_model=OcrManifestOut)
async def ocr_manifest(
    image: Annotated[UploadFile, File(...)],
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
):
    validated_image = _validate_ai_image(image)
    katalog_barang = _load_active_barang(db)
    katalog_donatur = _load_active_donatur(db)
    db.rollback()

    try:
        provider, raw_output, parsed = await ai_service.parse_ocr_manifest(
            image=validated_image,
            katalog_barang=katalog_barang,
            katalog_donatur=katalog_donatur,
        )
    except AiServiceUnavailableError as exc:
        return _fallback_response(exc.message)

    sanitized_items = ai_service.sanitize_ocr_items(parsed.items, katalog_barang)
    sanitized_donatur_id = ai_service.sanitize_donatur_id(
        parsed.donatur_id, katalog_donatur
    )
    nama_donatur = (
        parsed.nama_donatur.strip()
        if parsed.nama_donatur and parsed.nama_donatur.strip()
        else None
    )
    if sanitized_donatur_id is not None and nama_donatur is None:
        donatur_match = next(
            (d for d in katalog_donatur if d.id == sanitized_donatur_id), None
        )
        if donatur_match is not None:
            nama_donatur = donatur_match.nama_donatur
    catatan = (
        parsed.catatan.strip()
        if parsed.catatan and parsed.catatan.strip()
        else None
    )

    audit_id: int | None = None
    try:
        audit = AiOcrResult(
            tipe_input="nota_foto",
            referensi_id=None,
            provider=provider,
            raw_output=raw_output,
            parsed_items_json={
                "donatur_id": sanitized_donatur_id,
                "nama_donatur": nama_donatur,
                "catatan": catatan,
                "items": [item.model_dump() for item in sanitized_items],
            },
        )
        db.add(audit)
        db.commit()
        db.refresh(audit)
        audit_id = audit.id
    except Exception:
        db.rollback()
        raise

    return OcrManifestOut(
        provider=provider,
        audit_id=audit_id,
        donatur_id=sanitized_donatur_id,
        nama_donatur=nama_donatur,
        catatan=catatan,
        items=sanitized_items,
    )


@router.post("/parse-request", response_model=ParseRequestOut)
async def parse_request(
    payload: ParseRequestIn,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_roles("posko", "admin"))],
):
    katalog_barang = _load_active_barang(db)
    db.rollback()

    try:
        provider, raw_output, parsed = await ai_service.parse_emergency_message(
            text=payload.text,
            katalog_barang=katalog_barang,
        )
    except AiServiceUnavailableError as exc:
        return _fallback_response(exc.message)

    sanitized_items = ai_service.sanitize_request_items(
        parsed.items, katalog_barang
    )
    sanitized_tags = ai_service.sanitize_tags(parsed.tag_urgensi)
    catatan_lapangan = (
        parsed.catatan_lapangan.strip()
        if parsed.catatan_lapangan and parsed.catatan_lapangan.strip()
        else None
    )

    audit_id: int | None = None
    try:
        audit = AiOcrResult(
            tipe_input="pesan_teks",
            referensi_id=None,
            provider=provider,
            raw_output=raw_output,
            parsed_items_json={
                "items": [item.model_dump() for item in sanitized_items],
                "catatan_lapangan": catatan_lapangan,
                "tag_urgensi": sanitized_tags,
            },
        )
        db.add(audit)
        db.commit()
        db.refresh(audit)
        audit_id = audit.id
    except Exception:
        db.rollback()
        raise

    return ParseRequestOut(
        provider=provider,
        audit_id=audit_id,
        items=sanitized_items,
        catatan_lapangan=catatan_lapangan,
        tag_urgensi=sanitized_tags,
    )


@router.post("/summarize-notes", response_model=SummarizeNotesOut)
async def summarize_notes(
    payload: SummarizeNotesIn,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
):
    stats_context = _build_summary_context(
        db, payload.start_date, payload.end_date
    )
    db.rollback()

    try:
        provider, _raw_output, parsed = (
            await ai_service.generate_executive_summary(
                stats_context=stats_context
            )
        )
    except AiServiceUnavailableError as exc:
        return _fallback_response(exc.message)

    return SummarizeNotesOut(
        provider=provider,
        start_date=payload.start_date,
        end_date=payload.end_date,
        ringkasan_situasi=parsed.ringkasan_situasi,
        prioritas_utama=parsed.prioritas_utama,
        rekomendasi_aksi=parsed.rekomendasi_aksi,
    )


@router.post("/verify-proof", response_model=VerifyProofOut)
async def verify_proof(
    image: Annotated[UploadFile, File(...)],
    pengiriman_id: Annotated[int, Form(gt=0)],
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(require_roles("relawan", "admin"))],
):
    row = db.execute(
        select(Pengiriman, Posko.nama_posko)
        .join(Posko, Posko.id == Pengiriman.posko_id)
        .where(Pengiriman.id == pengiriman_id)
    ).first()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Pengiriman tidak ditemukan",
        )
    pengiriman, nama_posko = row
    ensure_relawan_owner(current_user, pengiriman.relawan_id, allow_admin=True)
    kode_trx = pengiriman.kode_trx
    validated_image = _validate_ai_image(image)
    db.rollback()

    try:
        provider, _raw_output, parsed = await ai_service.verify_delivery_proof(
            image=validated_image,
            kode_trx=kode_trx,
            nama_posko=nama_posko,
        )
    except AiServiceUnavailableError as exc:
        return _fallback_response(exc.message)

    audit_id: int | None = None
    try:
        audit = AiPhotoCheck(
            pengiriman_id=pengiriman_id,
            provider=provider,
            is_valid_proof=parsed.is_valid_proof,
            ringkasan_deteksi=parsed.ringkasan_deteksi,
            alasan=parsed.alasan,
        )
        db.add(audit)
        db.commit()
        db.refresh(audit)
        audit_id = audit.id
    except Exception:
        db.rollback()
        raise

    return VerifyProofOut(
        provider=provider,
        audit_id=audit_id,
        pengiriman_id=pengiriman_id,
        is_valid_proof=parsed.is_valid_proof,
        ringkasan_deteksi=parsed.ringkasan_deteksi,
        alasan=parsed.alasan,
    )
