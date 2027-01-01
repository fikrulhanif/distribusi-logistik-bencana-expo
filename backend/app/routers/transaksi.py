from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import secrets
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import case, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.idempotency import canonical_json_hash
from app.core.security import (
    build_file_url,
    ensure_posko_access,
    get_current_user,
    require_admin,
    require_roles,
)
from app.models.audit import AiAllocationLog
from app.models.base import utcnow
from app.models.master import BarangLogistik, Donatur, Posko, User
from app.models.transaksi import (
    DetailKondisiPosko,
    DetailPengiriman,
    DetailPermintaanPosko,
    DetailTransaksiMasuk,
    LogKondisiPosko,
    Pengiriman,
    PermintaanPosko,
    TransaksiMasuk,
)
from app.schemas.transaksi import (
    DetailKondisiOut,
    DetailPengirimanOut,
    DetailPermintaanOut,
    DonasiItemIn,
    DonasiItemOut,
    DonasiMasukOut,
    KeputusanPermintaanIn,
    KodePengirimanOut,
    KonfirmasiItemIn,
    LaporanKondisiIn,
    LaporanKondisiOut,
    LaporGagalIn,
    PenyesuaianStokIn,
    PenyesuaianStokOut,
    PengirimanCreate,
    PengirimanItemIn,
    PengirimanOut,
    PermintaanItemIn,
    PermintaanPengirimanRingkasOut,
    PermintaanPoskoCreate,
    PermintaanPoskoOut,
    ReturPengirimanIn,
)
from app.services.file_service import (
    UploadTooLargeError,
    UploadValidationError,
    ValidatedImage,
    delete_upload,
    read_upload_file,
    save_validated_image,
)
from app.services.scoring_service import (
    calculate_single_posko_score,
    haversine_meters,
    rank_posko_scores,
)
from app.services.stock_service import (
    InsufficientStockError,
    StockError,
    konfirmasi_stok_terima,
    lock_barang_rows,
    potong_stok_pengiriman,
    retur_stok_pengiriman,
    sesuaikan_stok,
    set_stok_posko,
    tambah_stok_masuk,
)

WIB = ZoneInfo("Asia/Jakarta")

router = APIRouter()

_DONASI_ITEMS_ADAPTER = TypeAdapter(list[DonasiItemIn])
_KONFIRMASI_ITEMS_ADAPTER = TypeAdapter(list[KonfirmasiItemIn])


def _parse_client_request_id(value: str) -> str:
    try:
        return str(UUID(value.strip()))
    except (ValueError, AttributeError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="client_request_id harus UUID yang valid",
        )


def _parse_items(raw_items: str) -> list[DonasiItemIn]:
    try:
        items = _DONASI_ITEMS_ADAPTER.validate_json(raw_items)
    except ValidationError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Format items tidak valid",
        )
    if not items:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="items minimal berisi 1 barang",
        )
    seen: set[int] = set()
    for item in items:
        if item.barang_id in seen:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"barang_id duplikat pada items: {item.barang_id}",
            )
        seen.add(item.barang_id)
    return sorted(items, key=lambda item: item.barang_id)


def _validate_foto_nota(foto_nota: UploadFile | None) -> ValidatedImage | None:
    if foto_nota is None:
        return None
    try:
        return read_upload_file(
            foto_nota, max_size_mb=settings.MAX_UPLOAD_SIZE_MB
        )
    except UploadTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc))
    except UploadValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


def _validate_foto_bukti(foto_bukti: UploadFile) -> ValidatedImage:
    try:
        return read_upload_file(
            foto_bukti, max_size_mb=settings.MAX_UPLOAD_SIZE_MB
        )
    except UploadTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc))
    except UploadValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


def _parse_items_diterima(raw_items: str) -> list[KonfirmasiItemIn]:
    try:
        items = _KONFIRMASI_ITEMS_ADAPTER.validate_json(raw_items)
    except ValidationError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Format items_diterima tidak valid",
        )
    if not items:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="items_diterima minimal berisi 1 barang",
        )
    seen: set[int] = set()
    for item in items:
        if item.barang_id in seen:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    "barang_id duplikat pada items_diterima: "
                    f"{item.barang_id}"
                ),
            )
        seen.add(item.barang_id)
    return sorted(items, key=lambda item: item.barang_id)


def _build_donasi_request_hash(
    *,
    donatur_id: int,
    catatan: str | None,
    items: list[DonasiItemIn],
    foto_sha256: str | None,
) -> str:
    canonical_items = [
        {
            "barang_id": item.barang_id,
            "qty": format(item.qty.quantize(Decimal("0.01")), "f"),
            "tgl_kedaluwarsa": (
                item.tgl_kedaluwarsa.isoformat()
                if item.tgl_kedaluwarsa is not None
                else None
            ),
        }
        for item in sorted(items, key=lambda item: item.barang_id)
    ]
    return canonical_json_hash(
        {
            "donatur_id": donatur_id,
            "catatan": catatan,
            "items": canonical_items,
            "foto_sha256": foto_sha256,
        }
    )


def _find_existing_donasi(
    db: Session, admin_id: int, client_request_id: str
) -> TransaksiMasuk | None:
    return db.scalar(
        select(TransaksiMasuk).where(
            TransaksiMasuk.admin_id == admin_id,
            TransaksiMasuk.client_request_id == client_request_id,
        )
    )


def _build_donasi_out(
    db: Session, trx: TransaksiMasuk, admin_id: int
) -> DonasiMasukOut:
    details = db.scalars(
        select(DetailTransaksiMasuk)
        .where(DetailTransaksiMasuk.transaksi_masuk_id == trx.id)
        .order_by(DetailTransaksiMasuk.id.asc())
    ).all()
    foto_url = (
        build_file_url(trx.foto_nota, user_id=admin_id)
        if trx.foto_nota
        else None
    )
    return DonasiMasukOut(
        id=trx.id,
        client_request_id=trx.client_request_id,
        donatur_id=trx.donatur_id,
        admin_id=trx.admin_id,
        tgl_masuk=trx.tgl_masuk,
        foto_nota=trx.foto_nota,
        foto_nota_url=foto_url,
        catatan=trx.catatan,
        items=[DonasiItemOut.model_validate(detail) for detail in details],
    )


def _reuse_existing_donasi(
    *,
    db: Session,
    existing: TransaksiMasuk,
    request_hash: str,
    response: Response,
    admin_id: int,
) -> DonasiMasukOut:
    if existing.request_hash != request_hash:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="client_request_id sudah dipakai dengan payload berbeda",
        )
    response.status_code = status.HTTP_200_OK
    return _build_donasi_out(db, existing, admin_id)


def _wib_date_bounds(
    start_date: date | None, end_date: date | None
) -> tuple[datetime | None, datetime | None]:
    """Convert inclusive WIB date range to UTC naive [start, end_exclusive)."""
    if start_date is not None and end_date is not None and start_date > end_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="start_date tidak boleh setelah end_date",
        )

    start_utc: datetime | None = None
    end_exclusive_utc: datetime | None = None

    if start_date is not None:
        start_local = datetime.combine(start_date, time.min, tzinfo=WIB)
        start_utc = start_local.astimezone(timezone.utc).replace(tzinfo=None)
    if end_date is not None:
        end_local = datetime.combine(
            end_date + timedelta(days=1), time.min, tzinfo=WIB
        )
        end_exclusive_utc = (
            end_local.astimezone(timezone.utc).replace(tzinfo=None)
        )
    return start_utc, end_exclusive_utc


def _build_donasi_list_out(
    db: Session, rows: list[TransaksiMasuk], admin_id: int
) -> list[DonasiMasukOut]:
    if not rows:
        return []

    trx_ids = [trx.id for trx in rows]
    details = db.scalars(
        select(DetailTransaksiMasuk)
        .where(DetailTransaksiMasuk.transaksi_masuk_id.in_(trx_ids))
        .order_by(
            DetailTransaksiMasuk.transaksi_masuk_id.asc(),
            DetailTransaksiMasuk.id.asc(),
        )
    ).all()
    detail_map: dict[int, list[DonasiItemOut]] = {
        trx_id: [] for trx_id in trx_ids
    }
    for detail in details:
        detail_map[detail.transaksi_masuk_id].append(
            DonasiItemOut.model_validate(detail)
        )

    return [
        DonasiMasukOut(
            id=trx.id,
            client_request_id=trx.client_request_id,
            donatur_id=trx.donatur_id,
            admin_id=trx.admin_id,
            tgl_masuk=trx.tgl_masuk,
            foto_nota=trx.foto_nota,
            foto_nota_url=(
                build_file_url(trx.foto_nota, user_id=admin_id)
                if trx.foto_nota
                else None
            ),
            catatan=trx.catatan,
            items=detail_map.get(trx.id, []),
        )
        for trx in rows
    ]


@router.get(
    "/donasi-masuk",
    response_model=list[DonasiMasukOut],
    tags=["Transaksi"],
)
def list_donasi_masuk(
    db: Annotated[Session, Depends(get_db)],
    current_admin: Annotated[User, Depends(require_admin)],
    donatur_id: Annotated[int | None, Query(gt=0)] = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> list[DonasiMasukOut]:
    start_utc, end_exclusive_utc = _wib_date_bounds(start_date, end_date)

    stmt = select(TransaksiMasuk)
    if donatur_id is not None:
        stmt = stmt.where(TransaksiMasuk.donatur_id == donatur_id)
    if start_utc is not None:
        stmt = stmt.where(TransaksiMasuk.tgl_masuk >= start_utc)
    if end_exclusive_utc is not None:
        stmt = stmt.where(TransaksiMasuk.tgl_masuk < end_exclusive_utc)

    rows = list(
        db.scalars(
            stmt.order_by(
                TransaksiMasuk.tgl_masuk.desc(),
                TransaksiMasuk.id.desc(),
            )
        ).all()
    )
    return _build_donasi_list_out(db, rows, current_admin.id)


@router.post(
    "/donasi-masuk",
    response_model=DonasiMasukOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Transaksi"],
)
def create_donasi_masuk(
    response: Response,
    client_request_id: Annotated[str, Form()],
    donatur_id: Annotated[int, Form()],
    items: Annotated[str, Form()],
    db: Annotated[Session, Depends(get_db)],
    current_admin: Annotated[User, Depends(require_admin)],
    catatan: Annotated[str | None, Form()] = None,
    foto_nota: Annotated[UploadFile | None, File()] = None,
) -> DonasiMasukOut:
    admin_id = current_admin.id
    client_request_id_clean = _parse_client_request_id(client_request_id)
    parsed_items = _parse_items(items)
    validated_foto = _validate_foto_nota(foto_nota)

    catatan_clean = catatan.strip() if catatan is not None else None
    if catatan_clean == "":
        catatan_clean = None

    request_hash = _build_donasi_request_hash(
        donatur_id=donatur_id,
        catatan=catatan_clean,
        items=parsed_items,
        foto_sha256=validated_foto.sha256 if validated_foto else None,
    )

    existing = _find_existing_donasi(db, admin_id, client_request_id_clean)
    if existing is not None:
        return _reuse_existing_donasi(
            db=db,
            existing=existing,
            request_hash=request_hash,
            response=response,
            admin_id=admin_id,
        )

    donatur = db.get(Donatur, donatur_id)
    if donatur is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Donatur tidak ditemukan",
        )
    if not donatur.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Donatur tidak aktif",
        )

    saved_filename: str | None = None
    try:
        barang_map = lock_barang_rows(
            db, [item.barang_id for item in parsed_items]
        )
        for item in parsed_items:
            barang = barang_map.get(item.barang_id)
            if barang is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Barang {item.barang_id} tidak ditemukan",
                )
            if not barang.is_active:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Barang {item.barang_id} tidak aktif",
                )

        if validated_foto is not None:
            saved_filename = save_validated_image(validated_foto)

        trx = TransaksiMasuk(
            client_request_id=client_request_id_clean,
            request_hash=request_hash,
            donatur_id=donatur_id,
            admin_id=admin_id,
            foto_nota=saved_filename,
            catatan=catatan_clean,
        )
        db.add(trx)
        db.flush()

        for item in parsed_items:
            db.add(
                DetailTransaksiMasuk(
                    transaksi_masuk_id=trx.id,
                    barang_id=item.barang_id,
                    qty=item.qty,
                    tgl_kedaluwarsa=item.tgl_kedaluwarsa,
                )
            )
            tambah_stok_masuk(
                db,
                barang_map[item.barang_id],
                item.qty,
                referensi_id=trx.id,
                user_id=admin_id,
            )

        db.commit()
        # Commit berhasil: file sudah menjadi milik record DB, jangan dihapus
        # jika terjadi error saat refresh/serialisasi response.
        saved_filename = None
        db.refresh(trx)
        return _build_donasi_out(db, trx, admin_id)
    except IntegrityError:
        db.rollback()
        delete_upload(saved_filename)
        existing = _find_existing_donasi(db, admin_id, client_request_id_clean)
        if existing is not None:
            return _reuse_existing_donasi(
                db=db,
                existing=existing,
                request_hash=request_hash,
                response=response,
                admin_id=admin_id,
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Konflik data saat menyimpan donasi",
        )
    except HTTPException:
        db.rollback()
        delete_upload(saved_filename)
        raise
    except Exception:
        db.rollback()
        delete_upload(saved_filename)
        raise


@router.post(
    "/stok/penyesuaian",
    response_model=PenyesuaianStokOut,
    tags=["Transaksi"],
)
def penyesuaian_stok(
    payload: PenyesuaianStokIn,
    db: Annotated[Session, Depends(get_db)],
    current_admin: Annotated[User, Depends(require_admin)],
) -> PenyesuaianStokOut:
    admin_id = current_admin.id
    barang_map = lock_barang_rows(db, [payload.barang_id])
    try:
        barang = barang_map.get(payload.barang_id)
        if barang is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Barang tidak ditemukan",
            )
        if not barang.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Barang tidak aktif",
            )

        log = sesuaikan_stok(
            db,
            barang,
            payload.delta_qty,
            catatan=payload.catatan,
            user_id=admin_id,
        )
        db.commit()
        db.refresh(barang)
        db.refresh(log)
        return PenyesuaianStokOut(
            barang_id=barang.id,
            stok_gudang=float(barang.stok_gudang),
            stok_dalam_perjalanan=float(barang.stok_dalam_perjalanan),
            delta_qty=float(log.qty),
            catatan=log.catatan or payload.catatan,
            log_mutasi_id=log.id,
            created_at=log.created_at,
        )
    except HTTPException:
        db.rollback()
        raise
    except InsufficientStockError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except StockError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except Exception:
        db.rollback()
        raise


@router.post(
    "/posko/{posko_id}/laporan-kondisi",
    response_model=LaporanKondisiOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Transaksi"],
)
def create_laporan_kondisi(
    posko_id: int,
    payload: LaporanKondisiIn,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> LaporanKondisiOut:
    ensure_posko_access(current_user, posko_id)

    sorted_items = sorted(payload.sisa_stok, key=lambda item: item.barang_id)
    barang_ids = [item.barang_id for item in sorted_items]

    try:
        posko = db.scalar(
            select(Posko).where(Posko.id == posko_id).with_for_update()
        )
        if posko is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posko tidak ditemukan",
            )
        if not posko.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Posko tidak aktif",
            )

        if barang_ids:
            barang_rows = db.scalars(
                select(BarangLogistik)
                .where(BarangLogistik.id.in_(barang_ids))
                .order_by(BarangLogistik.id.asc())
            ).all()
            barang_map = {row.id: row for row in barang_rows}
            for item in sorted_items:
                barang = barang_map.get(item.barang_id)
                if barang is None:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail=f"Barang {item.barang_id} tidak ditemukan",
                    )
                if not barang.is_active:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"Barang {item.barang_id} tidak aktif",
                    )

        log = LogKondisiPosko(
            posko_id=posko.id,
            user_id=current_user.id,
            jml_pengungsi=payload.jml_pengungsi,
            catatan_kondisi=payload.catatan_kondisi,
        )
        db.add(log)
        db.flush()

        posko.jml_pengungsi = payload.jml_pengungsi

        details: list[DetailKondisiPosko] = []
        for item in sorted_items:
            detail = DetailKondisiPosko(
                log_kondisi_id=log.id,
                barang_id=item.barang_id,
                sisa_stok=item.sisa_stok,
            )
            db.add(detail)
            details.append(detail)
            set_stok_posko(
                db,
                posko_id=posko.id,
                barang_id=item.barang_id,
                sisa_stok=item.sisa_stok,
            )

        db.commit()
        db.refresh(log)
        db.refresh(posko)
        for detail in details:
            db.refresh(detail)

        score = calculate_single_posko_score(db, posko)
        return LaporanKondisiOut(
            id=log.id,
            posko_id=log.posko_id,
            user_id=log.user_id,
            jml_pengungsi=log.jml_pengungsi,
            catatan_kondisi=log.catatan_kondisi,
            tgl_lapor=log.tgl_lapor,
            sisa_stok=[DetailKondisiOut.model_validate(d) for d in details],
            skor_prioritas=score.skor_prioritas,
            status_urgensi=score.status_urgensi,
        )
    except HTTPException:
        db.rollback()
        raise
    except StockError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except Exception:
        db.rollback()
        raise


# ---------------------------------------------------------------------------
# Permintaan Posko
# ---------------------------------------------------------------------------
def _build_permintaan_request_hash(
    *,
    posko_id: int,
    catatan_lapangan: str | None,
    tag_urgensi: list[str] | None,
    items: list[PermintaanItemIn],
) -> str:
    canonical_items = [
        {
            "barang_id": item.barang_id,
            "qty_minta": format(item.qty_minta.quantize(Decimal("0.01")), "f"),
        }
        for item in sorted(items, key=lambda item: item.barang_id)
    ]
    return canonical_json_hash(
        {
            "posko_id": posko_id,
            "catatan_lapangan": catatan_lapangan,
            "tag_urgensi": tag_urgensi,
            "items": canonical_items,
        }
    )


def _find_existing_permintaan(
    db: Session, created_by: int, client_request_id: str
) -> PermintaanPosko | None:
    return db.scalar(
        select(PermintaanPosko).where(
            PermintaanPosko.created_by == created_by,
            PermintaanPosko.client_request_id == client_request_id,
        )
    )


def _load_permintaan_progress(
    db: Session, permintaan_ids: list[int]
) -> dict[tuple[int, int], tuple[Decimal, Decimal]]:
    if not permintaan_ids:
        return {}

    rows = db.execute(
        select(
            Pengiriman.permintaan_id,
            DetailPengiriman.barang_id,
            func.coalesce(
                func.sum(
                    case(
                        (
                            Pengiriman.status == "dalam_perjalanan",
                            DetailPengiriman.qty_kirim,
                        ),
                        else_=0,
                    )
                ),
                0,
            ),
            func.coalesce(
                func.sum(
                    case(
                        (
                            Pengiriman.status.in_(
                                ("terkirim_utuh", "terkirim_sebagian")
                            ),
                            func.coalesce(DetailPengiriman.qty_diterima, 0),
                        ),
                        else_=0,
                    )
                ),
                0,
            ),
        )
        .join(
            Pengiriman,
            Pengiriman.id == DetailPengiriman.pengiriman_id,
        )
        .where(Pengiriman.permintaan_id.in_(permintaan_ids))
        .group_by(Pengiriman.permintaan_id, DetailPengiriman.barang_id)
    ).all()
    return {
        (permintaan_id, barang_id): (
            Decimal(str(qty_dalam_perjalanan)),
            Decimal(str(qty_diterima)),
        )
        for permintaan_id, barang_id, qty_dalam_perjalanan, qty_diterima in rows
    }


def _load_pengiriman_terkait(
    db: Session, permintaan_ids: list[int]
) -> dict[int, list[PermintaanPengirimanRingkasOut]]:
    grouped: dict[int, list[PermintaanPengirimanRingkasOut]] = {
        permintaan_id: [] for permintaan_id in permintaan_ids
    }
    if not permintaan_ids:
        return grouped

    rows = db.execute(
        select(
            Pengiriman.id,
            Pengiriman.permintaan_id,
            Pengiriman.kode_trx,
            Pengiriman.status,
        )
        .where(Pengiriman.permintaan_id.in_(permintaan_ids))
        .order_by(Pengiriman.id.desc())
    ).all()
    for pengiriman_id, permintaan_id, kode_trx, status_value in rows:
        grouped[permintaan_id].append(
            PermintaanPengirimanRingkasOut(
                id=pengiriman_id,
                kode_trx=kode_trx,
                status=status_value,
            )
        )
    return grouped


def _load_permintaan_items(
    db: Session, permintaan_ids: list[int]
) -> dict[int, list[DetailPermintaanOut]]:
    grouped: dict[int, list[DetailPermintaanOut]] = {
        permintaan_id: [] for permintaan_id in permintaan_ids
    }
    if not permintaan_ids:
        return grouped

    progress = _load_permintaan_progress(db, permintaan_ids)
    detail_rows = db.execute(
        select(DetailPermintaanPosko, BarangLogistik)
        .join(
            BarangLogistik,
            BarangLogistik.id == DetailPermintaanPosko.barang_id,
        )
        .where(DetailPermintaanPosko.permintaan_id.in_(permintaan_ids))
        .order_by(
            DetailPermintaanPosko.permintaan_id.asc(),
            DetailPermintaanPosko.barang_id.asc(),
        )
    ).all()
    for detail, barang in detail_rows:
        qty_minta = Decimal(str(detail.qty_minta))
        qty_dalam_perjalanan, qty_diterima = progress.get(
            (detail.permintaan_id, detail.barang_id),
            (Decimal("0"), Decimal("0")),
        )
        qty_sisa = qty_minta - qty_dalam_perjalanan - qty_diterima
        if qty_sisa < Decimal("0"):
            qty_sisa = Decimal("0")
        grouped[detail.permintaan_id].append(
            DetailPermintaanOut(
                id=detail.id,
                barang_id=detail.barang_id,
                nama_barang=barang.nama_barang,
                satuan_dasar=barang.satuan_dasar,
                qty_minta=float(detail.qty_minta),
                qty_dalam_perjalanan=qty_dalam_perjalanan,
                qty_diterima=qty_diterima,
                qty_sisa=qty_sisa,
            )
        )
    return grouped


def _to_permintaan_out(
    permintaan: PermintaanPosko,
    *,
    nama_posko: str,
    items: list[DetailPermintaanOut],
    pengiriman_terkait: list[PermintaanPengirimanRingkasOut],
) -> PermintaanPoskoOut:
    semua_sudah_dialokasikan = bool(items) and all(
        item.qty_sisa <= Decimal("0") for item in items
    )
    return PermintaanPoskoOut(
        id=permintaan.id,
        client_request_id=permintaan.client_request_id,
        posko_id=permintaan.posko_id,
        nama_posko=nama_posko,
        created_by=permintaan.created_by,
        catatan_lapangan=permintaan.catatan_lapangan,
        tag_urgensi=permintaan.tag_urgensi,
        status=permintaan.status,
        diputuskan_oleh=permintaan.diputuskan_oleh,
        diputuskan_at=permintaan.diputuskan_at,
        alasan_tolak=permintaan.alasan_tolak,
        tgl_minta=permintaan.tgl_minta,
        items=items,
        semua_sudah_dialokasikan=semua_sudah_dialokasikan,
        pengiriman_terkait=pengiriman_terkait,
    )


def _build_permintaan_out(
    db: Session, permintaan: PermintaanPosko
) -> PermintaanPoskoOut:
    return _build_permintaan_list_out(db, [permintaan])[0]


def _build_permintaan_list_out(
    db: Session, permintaan_list: list[PermintaanPosko]
) -> list[PermintaanPoskoOut]:
    if not permintaan_list:
        return []

    permintaan_ids = [permintaan.id for permintaan in permintaan_list]
    posko_ids = {permintaan.posko_id for permintaan in permintaan_list}
    posko_rows = db.execute(
        select(Posko.id, Posko.nama_posko).where(Posko.id.in_(posko_ids))
    ).all()
    nama_posko_map = {posko_id: nama for posko_id, nama in posko_rows}
    items_map = _load_permintaan_items(db, permintaan_ids)
    pengiriman_map = _load_pengiriman_terkait(db, permintaan_ids)

    return [
        _to_permintaan_out(
            permintaan,
            nama_posko=nama_posko_map.get(permintaan.posko_id, ""),
            items=items_map[permintaan.id],
            pengiriman_terkait=pengiriman_map.get(permintaan.id, []),
        )
        for permintaan in permintaan_list
    ]


def _reuse_existing_permintaan(
    *,
    db: Session,
    existing: PermintaanPosko,
    request_hash: str,
    response: Response,
) -> PermintaanPoskoOut:
    if existing.request_hash != request_hash:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="client_request_id sudah dipakai dengan payload berbeda",
        )
    response.status_code = status.HTTP_200_OK
    return _build_permintaan_out(db, existing)


@router.get(
    "/permintaan-posko",
    response_model=list[PermintaanPoskoOut],
    tags=["Transaksi"],
)
def list_permintaan_posko(
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(require_roles("admin", "posko"))],
    status_filter: Literal[
        "menunggu", "disetujui", "diproses_sebagian", "selesai", "ditolak"
    ]
    | None = Query(default=None, alias="status"),
) -> list[PermintaanPoskoOut]:
    stmt = select(PermintaanPosko)

    if current_user.role == "posko":
        if current_user.posko_id is None:
            return []
        stmt = stmt.where(PermintaanPosko.posko_id == current_user.posko_id)

    if status_filter is not None:
        stmt = stmt.where(PermintaanPosko.status == status_filter)

    stmt = stmt.order_by(
        PermintaanPosko.tgl_minta.desc(), PermintaanPosko.id.desc()
    )
    rows = list(db.scalars(stmt).all())
    return _build_permintaan_list_out(db, rows)


@router.get(
    "/permintaan-posko/{permintaan_id}",
    response_model=PermintaanPoskoOut,
    tags=["Transaksi"],
)
def get_permintaan_posko(
    permintaan_id: int,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(require_roles("admin", "posko"))],
) -> PermintaanPoskoOut:
    permintaan = db.get(PermintaanPosko, permintaan_id)
    if permintaan is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Permintaan posko tidak ditemukan",
        )
    ensure_posko_access(current_user, permintaan.posko_id)
    return _build_permintaan_out(db, permintaan)


@router.post(
    "/permintaan-posko",
    response_model=PermintaanPoskoOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Transaksi"],
)
def create_permintaan_posko(
    response: Response,
    payload: PermintaanPoskoCreate,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(require_roles("admin", "posko"))],
) -> PermintaanPoskoOut:
    created_by = current_user.id
    client_request_id_clean = _parse_client_request_id(payload.client_request_id)

    if current_user.role == "posko":
        if current_user.posko_id is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Akun posko tidak terhubung ke posko mana pun",
            )
        if (
            payload.posko_id is not None
            and payload.posko_id != current_user.posko_id
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Anda tidak memiliki akses ke posko ini",
            )
        effective_posko_id = current_user.posko_id
    else:
        if payload.posko_id is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="posko_id wajib diisi untuk role admin",
            )
        effective_posko_id = payload.posko_id

    sorted_items = sorted(payload.items, key=lambda item: item.barang_id)
    request_hash = _build_permintaan_request_hash(
        posko_id=effective_posko_id,
        catatan_lapangan=payload.catatan_lapangan,
        tag_urgensi=payload.tag_urgensi,
        items=sorted_items,
    )

    existing = _find_existing_permintaan(db, created_by, client_request_id_clean)
    if existing is not None:
        return _reuse_existing_permintaan(
            db=db,
            existing=existing,
            request_hash=request_hash,
            response=response,
        )

    try:
        posko = db.get(Posko, effective_posko_id)
        if posko is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posko tidak ditemukan",
            )
        if not posko.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Posko tidak aktif",
            )

        barang_ids = [item.barang_id for item in sorted_items]
        barang_rows = db.scalars(
            select(BarangLogistik)
            .where(BarangLogistik.id.in_(barang_ids))
            .order_by(BarangLogistik.id.asc())
        ).all()
        barang_map = {row.id: row for row in barang_rows}
        for item in sorted_items:
            barang = barang_map.get(item.barang_id)
            if barang is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Barang {item.barang_id} tidak ditemukan",
                )
            if not barang.is_active:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Barang {item.barang_id} tidak aktif",
                )

        permintaan = PermintaanPosko(
            client_request_id=client_request_id_clean,
            request_hash=request_hash,
            posko_id=effective_posko_id,
            created_by=created_by,
            catatan_lapangan=payload.catatan_lapangan,
            tag_urgensi=payload.tag_urgensi,
            status="menunggu",
        )
        db.add(permintaan)
        db.flush()

        for item in sorted_items:
            db.add(
                DetailPermintaanPosko(
                    permintaan_id=permintaan.id,
                    barang_id=item.barang_id,
                    qty_minta=item.qty_minta,
                )
            )

        db.commit()
        db.refresh(permintaan)
        return _build_permintaan_out(db, permintaan)
    except IntegrityError:
        db.rollback()
        existing = _find_existing_permintaan(
            db, created_by, client_request_id_clean
        )
        if existing is not None:
            return _reuse_existing_permintaan(
                db=db,
                existing=existing,
                request_hash=request_hash,
                response=response,
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Konflik data saat menyimpan permintaan",
        )
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise


@router.patch(
    "/permintaan-posko/{permintaan_id}/keputusan",
    response_model=PermintaanPoskoOut,
    tags=["Transaksi"],
)
def decide_permintaan_posko(
    permintaan_id: int,
    payload: KeputusanPermintaanIn,
    db: Annotated[Session, Depends(get_db)],
    current_admin: Annotated[User, Depends(require_admin)],
) -> PermintaanPoskoOut:
    try:
        permintaan = db.scalar(
            select(PermintaanPosko)
            .where(PermintaanPosko.id == permintaan_id)
            .with_for_update()
        )
        if permintaan is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Permintaan posko tidak ditemukan",
            )
        if permintaan.status != "menunggu":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Permintaan sudah diputuskan",
            )

        permintaan.status = payload.keputusan
        permintaan.diputuskan_oleh = current_admin.id
        permintaan.diputuskan_at = utcnow()
        permintaan.alasan_tolak = (
            payload.alasan_tolak if payload.keputusan == "ditolak" else None
        )

        db.commit()
        db.refresh(permintaan)
        return _build_permintaan_out(db, permintaan)
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise


# ---------------------------------------------------------------------------
# Pengiriman
# ---------------------------------------------------------------------------
def _build_pengiriman_request_hash(
    *,
    posko_id: int,
    relawan_id: int,
    permintaan_id: int | None,
    alasan_override: str | None,
    items: list[PengirimanItemIn],
) -> str:
    canonical_items = [
        {
            "barang_id": item.barang_id,
            "qty_kirim": format(item.qty_kirim.quantize(Decimal("0.01")), "f"),
        }
        for item in sorted(items, key=lambda item: item.barang_id)
    ]
    return canonical_json_hash(
        {
            "posko_id": posko_id,
            "relawan_id": relawan_id,
            "permintaan_id": permintaan_id,
            "alasan_override": alasan_override,
            "items": canonical_items,
        }
    )


def _find_existing_pengiriman(
    db: Session, admin_id: int, client_request_id: str
) -> Pengiriman | None:
    return db.scalar(
        select(Pengiriman).where(
            Pengiriman.admin_id == admin_id,
            Pengiriman.client_request_id == client_request_id,
        )
    )


def _build_pengiriman_list_out(
    db: Session,
    pengiriman_list: list[Pengiriman],
    *,
    include_foto_url: bool = False,
    file_url_user_id: int | None = None,
) -> list[PengirimanOut]:
    if not pengiriman_list:
        return []

    pengiriman_ids = [pengiriman.id for pengiriman in pengiriman_list]
    posko_ids = {pengiriman.posko_id for pengiriman in pengiriman_list}
    posko_rows = db.execute(
        select(Posko.id, Posko.nama_posko, Posko.lat, Posko.lng).where(
            Posko.id.in_(posko_ids)
        )
    ).all()
    posko_map = {
        posko_id: (nama_posko, lat, lng)
        for posko_id, nama_posko, lat, lng in posko_rows
    }

    relawan_ids = {pengiriman.relawan_id for pengiriman in pengiriman_list}
    relawan_rows = db.execute(
        select(User.id, User.nama).where(User.id.in_(relawan_ids))
    ).all()
    nama_relawan_map = {
        relawan_id: nama for relawan_id, nama in relawan_rows
    }

    item_rows = db.execute(
        select(DetailPengiriman, BarangLogistik)
        .join(BarangLogistik, BarangLogistik.id == DetailPengiriman.barang_id)
        .where(DetailPengiriman.pengiriman_id.in_(pengiriman_ids))
        .order_by(
            DetailPengiriman.pengiriman_id.asc(),
            DetailPengiriman.barang_id.asc(),
        )
    ).all()
    items_map: dict[int, list[DetailPengirimanOut]] = {
        pengiriman_id: [] for pengiriman_id in pengiriman_ids
    }
    for detail, barang in item_rows:
        items_map[detail.pengiriman_id].append(
            DetailPengirimanOut(
                id=detail.id,
                barang_id=detail.barang_id,
                nama_barang=barang.nama_barang,
                satuan_dasar=barang.satuan_dasar,
                qty_kirim=float(detail.qty_kirim),
                qty_diterima=(
                    float(detail.qty_diterima)
                    if detail.qty_diterima is not None
                    else None
                ),
                kondisi=detail.kondisi,
            )
        )

    allocation_rows = db.scalars(
        select(AiAllocationLog)
        .where(AiAllocationLog.pengiriman_id.in_(pengiriman_ids))
        .order_by(AiAllocationLog.id.asc())
    ).all()
    allocation_map = {
        allocation.pengiriman_id: allocation for allocation in allocation_rows
    }

    result: list[PengirimanOut] = []
    for pengiriman in pengiriman_list:
        allocation = allocation_map.get(pengiriman.id)
        posko_data = posko_map.get(pengiriman.posko_id)
        nama_posko = posko_data[0] if posko_data else ""
        posko_lat = (
            float(posko_data[1])
            if posko_data and posko_data[1] is not None
            else None
        )
        posko_lng = (
            float(posko_data[2])
            if posko_data and posko_data[2] is not None
            else None
        )
        foto_bukti_url = (
            build_file_url(pengiriman.foto_bukti, user_id=file_url_user_id)
            if include_foto_url and pengiriman.foto_bukti
            else None
        )
        result.append(
            PengirimanOut(
                id=pengiriman.id,
                client_request_id=pengiriman.client_request_id,
                kode_trx=pengiriman.kode_trx,
                permintaan_id=pengiriman.permintaan_id,
                posko_id=pengiriman.posko_id,
                nama_posko=nama_posko,
                posko_lat=posko_lat,
                posko_lng=posko_lng,
                admin_id=pengiriman.admin_id,
                relawan_id=pengiriman.relawan_id,
                nama_relawan=nama_relawan_map.get(
                    pengiriman.relawan_id, ""
                ),
                status=pengiriman.status,
                is_override=(
                    bool(allocation.is_override) if allocation else False
                ),
                alasan_override=(
                    allocation.alasan_override if allocation else None
                ),
                tgl_kirim=pengiriman.tgl_kirim,
                tgl_tiba=pengiriman.tgl_tiba,
                pin_dibuka_admin_at=pengiriman.pin_dibuka_admin_at,
                dilaporkan_gagal_at=pengiriman.dilaporkan_gagal_at,
                alasan_retur=pengiriman.alasan_retur,
                tgl_retur=pengiriman.tgl_retur,
                retur_oleh=pengiriman.retur_oleh,
                qr_used_at=pengiriman.qr_used_at,
                metode_verifikasi=pengiriman.metode_verifikasi,
                diterima_oleh=pengiriman.diterima_oleh,
                lat_terima=(
                    float(pengiriman.lat_terima)
                    if pengiriman.lat_terima is not None
                    else None
                ),
                lng_terima=(
                    float(pengiriman.lng_terima)
                    if pengiriman.lng_terima is not None
                    else None
                ),
                catatan_selisih=pengiriman.catatan_selisih,
                foto_bukti=pengiriman.foto_bukti,
                foto_bukti_url=foto_bukti_url,
                items=items_map[pengiriman.id],
            )
        )
    return result


def _build_pengiriman_out(
    db: Session,
    pengiriman: Pengiriman,
    *,
    include_foto_url: bool = False,
    file_url_user_id: int | None = None,
) -> PengirimanOut:
    return _build_pengiriman_list_out(
        db,
        [pengiriman],
        include_foto_url=include_foto_url,
        file_url_user_id=file_url_user_id,
    )[0]


def _reuse_existing_pengiriman(
    *,
    db: Session,
    existing: Pengiriman,
    request_hash: str,
    response: Response,
) -> PengirimanOut:
    if existing.request_hash != request_hash:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="client_request_id sudah dipakai dengan payload berbeda",
        )
    response.status_code = status.HTTP_200_OK
    return _build_pengiriman_out(db, existing)


def _load_sisa_permintaan(
    db: Session, permintaan_id: int, barang_ids: list[int]
) -> dict[int, Decimal]:
    if not barang_ids:
        return {}
    detail_rows = db.execute(
        select(
            DetailPermintaanPosko.barang_id, DetailPermintaanPosko.qty_minta
        ).where(DetailPermintaanPosko.permintaan_id == permintaan_id)
    ).all()
    qty_minta_map = {
        barang_id: Decimal(str(qty_minta))
        for barang_id, qty_minta in detail_rows
    }

    delivered_rows = db.execute(
        select(
            DetailPengiriman.barang_id,
            func.coalesce(func.sum(DetailPengiriman.qty_diterima), 0),
        )
        .join(Pengiriman, Pengiriman.id == DetailPengiriman.pengiriman_id)
        .where(
            Pengiriman.permintaan_id == permintaan_id,
            Pengiriman.status.in_(("terkirim_utuh", "terkirim_sebagian")),
            DetailPengiriman.barang_id.in_(barang_ids),
        )
        .group_by(DetailPengiriman.barang_id)
    ).all()
    delivered_map = {
        barang_id: Decimal(str(total))
        for barang_id, total in delivered_rows
    }

    transit_rows = db.execute(
        select(
            DetailPengiriman.barang_id,
            func.coalesce(func.sum(DetailPengiriman.qty_kirim), 0),
        )
        .join(Pengiriman, Pengiriman.id == DetailPengiriman.pengiriman_id)
        .where(
            Pengiriman.permintaan_id == permintaan_id,
            Pengiriman.status == "dalam_perjalanan",
            DetailPengiriman.barang_id.in_(barang_ids),
        )
        .group_by(DetailPengiriman.barang_id)
    ).all()
    transit_map = {
        barang_id: Decimal(str(total))
        for barang_id, total in transit_rows
    }

    return {
        barang_id: qty_minta_map.get(barang_id, Decimal("0"))
        - delivered_map.get(barang_id, Decimal("0"))
        - transit_map.get(barang_id, Decimal("0"))
        for barang_id in barang_ids
    }


def _build_allocation_snapshot(
    db: Session, posko_id: int
) -> tuple[float, bool, dict]:
    ranked = rank_posko_scores(db)
    kandidat = [pair for pair in ranked if pair[1].has_deficit]
    peringkat: list[dict] = []
    for index, (posko, score) in enumerate(ranked, start=1):
        peringkat.append(
            {
                "peringkat": index,
                "posko_id": posko.id,
                "nama_posko": posko.nama_posko,
                "skor_prioritas": score.skor_prioritas,
                "status_urgensi": score.status_urgensi,
                "has_deficit": score.has_deficit,
                "rincian_bobot": score.rincian_bobot,
                "rincian_defisit": score.rincian_defisit,
            }
        )

    selected_score = next(
        score for posko, score in ranked if posko.id == posko_id
    )
    top_score = kandidat[0][1].skor_prioritas if kandidat else None
    top_ids = {
        posko.id for posko, score in kandidat
        if score.skor_prioritas == top_score
    }
    is_override = bool(top_ids) and posko_id not in top_ids
    rekomendasi_ids = (
        [posko.id for posko, score in kandidat if score.skor_prioritas == top_score]
        if top_ids
        else []
    )
    rekomendasi_json = {
        "dibuat_at": datetime.now(timezone.utc).isoformat(),
        "posko_terpilih_id": posko_id,
        "posko_rekomendasi_id": rekomendasi_ids[0] if rekomendasi_ids else None,
        "posko_rekomendasi_ids": rekomendasi_ids,
        "is_override": is_override,
        "peringkat": peringkat,
    }
    return selected_score.skor_prioritas, is_override, rekomendasi_json


@router.post(
    "/pengiriman",
    response_model=PengirimanOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Transaksi"],
)
def create_pengiriman(
    response: Response,
    payload: PengirimanCreate,
    db: Annotated[Session, Depends(get_db)],
    current_admin: Annotated[User, Depends(require_admin)],
) -> PengirimanOut:
    admin_id = current_admin.id
    client_request_id_clean = _parse_client_request_id(payload.client_request_id)
    sorted_items = sorted(payload.items, key=lambda item: item.barang_id)
    barang_ids = [item.barang_id for item in sorted_items]

    request_hash = _build_pengiriman_request_hash(
        posko_id=payload.posko_id,
        relawan_id=payload.relawan_id,
        permintaan_id=payload.permintaan_id,
        alasan_override=payload.alasan_override,
        items=sorted_items,
    )

    existing = _find_existing_pengiriman(db, admin_id, client_request_id_clean)
    if existing is not None:
        return _reuse_existing_pengiriman(
            db=db,
            existing=existing,
            request_hash=request_hash,
            response=response,
        )

    try:
        posko = db.get(Posko, payload.posko_id)
        if posko is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posko tidak ditemukan",
            )
        if not posko.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Posko tidak aktif",
            )

        relawan = db.get(User, payload.relawan_id)
        if relawan is None or relawan.role != "relawan":
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Relawan tidak ditemukan",
            )
        if not relawan.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Relawan tidak aktif",
            )

        # Lock order: permintaan_posko -> barang_logistik (id ASC).
        if payload.permintaan_id is not None:
            permintaan = db.scalar(
                select(PermintaanPosko)
                .where(PermintaanPosko.id == payload.permintaan_id)
                .with_for_update()
            )
            if permintaan is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Permintaan posko tidak ditemukan",
                )
            if permintaan.posko_id != payload.posko_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Permintaan tidak milik posko yang dipilih",
                )
            if permintaan.status not in ("disetujui", "diproses_sebagian"):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "Permintaan harus berstatus disetujui atau "
                        "diproses_sebagian"
                    ),
                )

        barang_map = lock_barang_rows(db, barang_ids)
        for item in sorted_items:
            barang = barang_map.get(item.barang_id)
            if barang is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Barang {item.barang_id} tidak ditemukan",
                )
            if not barang.is_active:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Barang {item.barang_id} tidak aktif",
                )

        if payload.permintaan_id is not None:
            sisa_map = _load_sisa_permintaan(db, payload.permintaan_id, barang_ids)
            for item in sorted_items:
                sisa = sisa_map.get(item.barang_id, Decimal("0"))
                if item.qty_kirim > sisa:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=(
                            f"qty_kirim barang {item.barang_id} melebihi sisa "
                            f"permintaan ({sisa})"
                        ),
                    )

        for item in sorted_items:
            barang = barang_map[item.barang_id]
            if Decimal(str(barang.stok_gudang)) < item.qty_kirim:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=(
                        f"Stok gudang barang {item.barang_id} tidak mencukupi"
                    ),
                )

        skor_urgensi, is_override, rekomendasi_json = (
            _build_allocation_snapshot(db, posko.id)
        )

        tgl_kirim = utcnow()
        pengiriman = Pengiriman(
            client_request_id=client_request_id_clean,
            request_hash=request_hash,
            permintaan_id=payload.permintaan_id,
            posko_id=posko.id,
            admin_id=admin_id,
            relawan_id=relawan.id,
            status="dalam_perjalanan",
            qr_token=secrets.token_urlsafe(32),
            pin_verifikasi=f"{secrets.randbelow(1_000_000):06d}",
            tgl_kirim=tgl_kirim,
        )
        db.add(pengiriman)
        db.flush()

        tanggal_wib = (
            tgl_kirim.replace(tzinfo=timezone.utc)
            .astimezone(WIB)
            .strftime("%Y%m%d")
        )
        pengiriman.kode_trx = f"TRX-{tanggal_wib}-{pengiriman.id:05d}"

        for item in sorted_items:
            db.add(
                DetailPengiriman(
                    pengiriman_id=pengiriman.id,
                    barang_id=item.barang_id,
                    qty_kirim=item.qty_kirim,
                )
            )

        for item in sorted_items:
            potong_stok_pengiriman(
                db,
                barang_map[item.barang_id],
                item.qty_kirim,
                pengiriman_id=pengiriman.id,
                user_id=admin_id,
            )

        selected_bobot = next(
            (
                item["rincian_bobot"]
                for item in rekomendasi_json["peringkat"]
                if item["posko_id"] == posko.id
            ),
            {},
        )
        db.add(
            AiAllocationLog(
                posko_id=posko.id,
                pengiriman_id=pengiriman.id,
                skor_urgensi=Decimal(str(skor_urgensi)).quantize(
                    Decimal("0.01")
                ),
                rincian_bobot_json=selected_bobot,
                rekomendasi_json=rekomendasi_json,
                is_override=is_override,
                alasan_override=payload.alasan_override,
            )
        )

        db.commit()
        db.refresh(pengiriman)
        return _build_pengiriman_out(db, pengiriman)
    except IntegrityError:
        db.rollback()
        existing = _find_existing_pengiriman(
            db, admin_id, client_request_id_clean
        )
        if existing is not None:
            return _reuse_existing_pengiriman(
                db=db,
                existing=existing,
                request_hash=request_hash,
                response=response,
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Konflik data saat menyimpan pengiriman",
        )
    except HTTPException:
        db.rollback()
        raise
    except InsufficientStockError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except StockError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except Exception:
        db.rollback()
        raise


# ---------------------------------------------------------------------------
# Monitoring, Kode, Lapor Gagal, Konfirmasi & Retur Pengiriman
# ---------------------------------------------------------------------------
def _ensure_pengiriman_access(
    current_user: User, pengiriman: Pengiriman
) -> None:
    if current_user.role == "admin":
        return
    if (
        current_user.role == "relawan"
        and current_user.id == pengiriman.relawan_id
    ):
        return
    if (
        current_user.role == "posko"
        and current_user.posko_id == pengiriman.posko_id
    ):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Anda tidak memiliki akses ke pengiriman ini",
    )


def _recalculate_permintaan_status(
    db: Session, permintaan: PermintaanPosko
) -> None:
    db.flush()
    if permintaan.status == "ditolak":
        return

    minta_rows = db.execute(
        select(
            DetailPermintaanPosko.barang_id,
            DetailPermintaanPosko.qty_minta,
        ).where(DetailPermintaanPosko.permintaan_id == permintaan.id)
    ).all()
    if not minta_rows:
        return

    delivered_rows = db.execute(
        select(
            DetailPengiriman.barang_id,
            func.coalesce(func.sum(DetailPengiriman.qty_diterima), 0),
        )
        .join(Pengiriman, Pengiriman.id == DetailPengiriman.pengiriman_id)
        .where(
            Pengiriman.permintaan_id == permintaan.id,
            Pengiriman.status.in_(("terkirim_utuh", "terkirim_sebagian")),
            DetailPengiriman.qty_diterima.is_not(None),
        )
        .group_by(DetailPengiriman.barang_id)
    ).all()
    delivered_map = {
        barang_id: Decimal(str(total))
        for barang_id, total in delivered_rows
    }

    if all(
        delivered_map.get(barang_id, Decimal("0"))
        >= Decimal(str(qty_minta))
        for barang_id, qty_minta in minta_rows
    ):
        permintaan.status = "selesai"
    elif any(
        delivered_map.get(barang_id, Decimal("0")) > 0
        for barang_id, _ in minta_rows
    ):
        permintaan.status = "diproses_sebagian"
    else:
        permintaan.status = "disetujui"
    db.flush()


@router.get(
    "/pengiriman",
    response_model=list[PengirimanOut],
    tags=["Transaksi"],
)
def list_pengiriman(
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[
        User, Depends(require_roles("admin", "posko", "relawan"))
    ],
    status_filter: Literal[
        "dalam_perjalanan",
        "terkirim_utuh",
        "terkirim_sebagian",
        "gagal_retur",
    ]
    | None = Query(default=None, alias="status"),
) -> list[PengirimanOut]:
    stmt = select(Pengiriman)
    if current_user.role == "relawan":
        stmt = stmt.where(Pengiriman.relawan_id == current_user.id)
    elif current_user.role == "posko":
        if current_user.posko_id is None:
            return []
        stmt = stmt.where(Pengiriman.posko_id == current_user.posko_id)

    if status_filter is not None:
        stmt = stmt.where(Pengiriman.status == status_filter)

    stmt = stmt.order_by(
        Pengiriman.tgl_kirim.desc(), Pengiriman.id.desc()
    )
    rows = list(db.scalars(stmt).all())
    return _build_pengiriman_list_out(db, rows)


@router.get(
    "/pengiriman/{pengiriman_id}",
    response_model=PengirimanOut,
    tags=["Transaksi"],
)
def get_pengiriman(
    pengiriman_id: int,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[
        User, Depends(require_roles("admin", "posko", "relawan"))
    ],
) -> PengirimanOut:
    pengiriman = db.get(Pengiriman, pengiriman_id)
    if pengiriman is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Pengiriman tidak ditemukan",
        )
    _ensure_pengiriman_access(current_user, pengiriman)
    return _build_pengiriman_out(
        db,
        pengiriman,
        include_foto_url=True,
        file_url_user_id=current_user.id,
    )


@router.get(
    "/pengiriman/{pengiriman_id}/kode",
    response_model=KodePengirimanOut,
    tags=["Transaksi"],
)
def get_kode_pengiriman(
    pengiriman_id: int,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(require_roles("admin", "posko"))],
) -> KodePengirimanOut:
    pengiriman = db.get(Pengiriman, pengiriman_id)
    if pengiriman is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Pengiriman tidak ditemukan",
        )
    if current_user.role == "posko" and (
        current_user.posko_id != pengiriman.posko_id
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Anda tidak memiliki akses ke kode pengiriman ini",
        )

    if current_user.role == "admin":
        try:
            pengiriman.pin_dibuka_admin_at = utcnow()
            db.commit()
            db.refresh(pengiriman)
        except Exception:
            db.rollback()
            raise

    return KodePengirimanOut(
        pengiriman_id=pengiriman.id,
        kode_trx=pengiriman.kode_trx,
        qr_token=pengiriman.qr_token,
        pin_verifikasi=pengiriman.pin_verifikasi,
        qr_used_at=pengiriman.qr_used_at,
    )


@router.post(
    "/pengiriman/{pengiriman_id}/lapor-gagal",
    response_model=PengirimanOut,
    tags=["Transaksi"],
)
def lapor_gagal_pengiriman(
    pengiriman_id: int,
    payload: LaporGagalIn,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(require_roles("relawan"))],
) -> PengirimanOut:
    try:
        pengiriman = db.scalar(
            select(Pengiriman)
            .where(Pengiriman.id == pengiriman_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if pengiriman is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Pengiriman tidak ditemukan",
            )
        if pengiriman.relawan_id != current_user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Anda tidak memiliki akses ke pengiriman ini",
            )
        if pengiriman.status != "dalam_perjalanan":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Pengiriman sudah berstatus final",
            )

        pengiriman.alasan_retur = payload.alasan_retur
        pengiriman.dilaporkan_gagal_at = utcnow()
        db.commit()
        db.refresh(pengiriman)
        return _build_pengiriman_out(
            db,
            pengiriman,
            include_foto_url=True,
            file_url_user_id=current_user.id,
        )
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise


@router.patch(
    "/pengiriman/{pengiriman_id}/konfirmasi",
    response_model=PengirimanOut,
    tags=["Transaksi"],
)
def konfirmasi_pengiriman(
    pengiriman_id: int,
    verifikasi_kode: Annotated[str, Form()],
    lat_terima: Annotated[float, Form(ge=-90, le=90)],
    lng_terima: Annotated[float, Form(ge=-180, le=180)],
    items_diterima: Annotated[str, Form()],
    foto_bukti: Annotated[UploadFile, File()],
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(require_roles("relawan"))],
    catatan_selisih: Annotated[str | None, Form()] = None,
) -> PengirimanOut:
    kode = verifikasi_kode.strip()
    if not kode:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="verifikasi_kode wajib diisi",
        )
    catatan_clean = (
        catatan_selisih.strip() if catatan_selisih is not None else None
    )
    if catatan_clean == "":
        catatan_clean = None

    parsed_items = _parse_items_diterima(items_diterima)
    validated_foto = _validate_foto_bukti(foto_bukti)

    saved_filename: str | None = None
    try:
        # Pre-read non-locking untuk mengetahui permintaan_id.
        pre_row = db.execute(
            select(
                Pengiriman.permintaan_id,
                Pengiriman.relawan_id,
            ).where(Pengiriman.id == pengiriman_id)
        ).first()
        if pre_row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Pengiriman tidak ditemukan",
            )
        if pre_row.relawan_id != current_user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Anda tidak memiliki akses ke pengiriman ini",
            )
        permintaan_id = pre_row.permintaan_id

        # Lock order: permintaan_posko -> pengiriman -> barang_logistik id ASC.
        permintaan = None
        if permintaan_id is not None:
            permintaan = db.scalar(
                select(PermintaanPosko)
                .where(PermintaanPosko.id == permintaan_id)
                .with_for_update()
            )
            if permintaan is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Permintaan terkait pengiriman tidak ditemukan",
                )

        pengiriman = db.scalar(
            select(Pengiriman)
            .where(Pengiriman.id == pengiriman_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if pengiriman is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Pengiriman tidak ditemukan",
            )
        if pengiriman.permintaan_id != permintaan_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Data permintaan pengiriman berubah, silakan coba lagi",
            )
        if pengiriman.relawan_id != current_user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Anda tidak memiliki akses ke pengiriman ini",
            )
        if pengiriman.status != "dalam_perjalanan":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Pengiriman sudah berstatus final",
            )

        max_radius = settings.DELIVERY_MAX_RADIUS_METERS
        if max_radius > 0:
            posko = db.get(Posko, pengiriman.posko_id)
            if posko is None or posko.lat is None or posko.lng is None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=(
                        "Koordinat posko tujuan tidak tersedia untuk "
                        "validasi radius serah-terima"
                    ),
                )
            jarak_meter = haversine_meters(
                lat_terima,
                lng_terima,
                float(posko.lat),
                float(posko.lng),
            )
            if jarak_meter > max_radius:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=(
                        "Lokasi serah-terima berada "
                        f"{round(jarak_meter)} meter dari posko tujuan "
                        f"(maksimal {max_radius} meter)"
                    ),
                )

        detail_rows = list(
            db.scalars(
                select(DetailPengiriman)
                .where(DetailPengiriman.pengiriman_id == pengiriman_id)
                .order_by(DetailPengiriman.barang_id.asc())
            ).all()
        )
        if not detail_rows:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Detail pengiriman tidak ditemukan",
            )
        barang_ids = [detail.barang_id for detail in detail_rows]
        barang_map = lock_barang_rows(db, barang_ids)
        for barang_id in barang_ids:
            if barang_id not in barang_map:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Barang {barang_id} pada pengiriman tidak ditemukan",
                )

        surat_jalan_map = {detail.barang_id: detail for detail in detail_rows}
        input_ids = {item.barang_id for item in parsed_items}
        if input_ids != set(surat_jalan_map.keys()):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "items_diterima harus mencakup seluruh barang_id "
                    "pada surat jalan tanpa barang tambahan"
                ),
            )
        for item in parsed_items:
            detail = surat_jalan_map[item.barang_id]
            if item.qty_diterima > Decimal(str(detail.qty_kirim)):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=(
                        f"qty_diterima barang {item.barang_id} melebihi "
                        "qty_kirim"
                    ),
                )

        now = utcnow()
        if (
            pengiriman.pin_locked_until is not None
            and pengiriman.pin_locked_until > now
        ):
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Verifikasi PIN terkunci. Coba lagi nanti",
            )
        if (
            pengiriman.pin_locked_until is not None
            and pengiriman.pin_locked_until <= now
        ):
            pengiriman.pin_attempts = 0
            pengiriman.pin_locked_until = None

        kode_bytes = kode.encode("utf-8")
        metode_verifikasi: str
        if secrets.compare_digest(
            kode_bytes, pengiriman.qr_token.encode("utf-8")
        ):
            metode_verifikasi = "qr"
        elif secrets.compare_digest(
            kode_bytes, pengiriman.pin_verifikasi.encode("utf-8")
        ):
            metode_verifikasi = "pin"
        else:
            pengiriman.pin_attempts = int(pengiriman.pin_attempts or 0) + 1
            if pengiriman.pin_attempts >= 5:
                pengiriman.pin_locked_until = now + timedelta(minutes=15)
                db.commit()
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=(
                        "Kode verifikasi salah 5 kali. Coba lagi dalam "
                        "15 menit"
                    ),
                )
            sisa = 5 - pengiriman.pin_attempts
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Kode verifikasi salah. Sisa percobaan: {sisa}",
            )

        saved_filename = save_validated_image(validated_foto)

        for item in parsed_items:
            detail = surat_jalan_map[item.barang_id]
            detail.qty_diterima = item.qty_diterima
            detail.kondisi = item.kondisi

        all_utuh = all(
            Decimal(str(detail.qty_diterima))
            == Decimal(str(detail.qty_kirim))
            for detail in detail_rows
        )
        for detail in detail_rows:
            konfirmasi_stok_terima(
                db,
                barang_map[detail.barang_id],
                posko_id=pengiriman.posko_id,
                qty_kirim=detail.qty_kirim,
                qty_diterima=detail.qty_diterima,
                pengiriman_id=pengiriman.id,
                user_id=current_user.id,
                catatan_selisih=catatan_clean,
            )

        pengiriman.status = "terkirim_utuh" if all_utuh else "terkirim_sebagian"
        pengiriman.tgl_tiba = now
        pengiriman.diterima_oleh = current_user.id
        pengiriman.lat_terima = Decimal(str(lat_terima)).quantize(
            Decimal("0.0000001")
        )
        pengiriman.lng_terima = Decimal(str(lng_terima)).quantize(
            Decimal("0.0000001")
        )
        pengiriman.catatan_selisih = catatan_clean
        pengiriman.foto_bukti = saved_filename
        pengiriman.metode_verifikasi = metode_verifikasi
        if metode_verifikasi == "qr":
            pengiriman.qr_used_at = now
        pengiriman.pin_attempts = 0
        pengiriman.pin_locked_until = None

        if permintaan is not None:
            _recalculate_permintaan_status(db, permintaan)

        db.commit()
        saved_filename = None
        db.refresh(pengiriman)
        return _build_pengiriman_out(
            db,
            pengiriman,
            include_foto_url=True,
            file_url_user_id=current_user.id,
        )
    except HTTPException:
        db.rollback()
        delete_upload(saved_filename)
        raise
    except StockError as exc:
        db.rollback()
        delete_upload(saved_filename)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except Exception:
        db.rollback()
        delete_upload(saved_filename)
        raise


@router.patch(
    "/pengiriman/{pengiriman_id}/retur",
    response_model=PengirimanOut,
    tags=["Transaksi"],
)
def retur_pengiriman(
    pengiriman_id: int,
    payload: ReturPengirimanIn,
    db: Annotated[Session, Depends(get_db)],
    current_admin: Annotated[User, Depends(require_admin)],
) -> PengirimanOut:
    try:
        # Pre-read non-locking untuk mengetahui permintaan_id.
        pre_row = db.execute(
            select(Pengiriman.permintaan_id).where(
                Pengiriman.id == pengiriman_id
            )
        ).first()
        if pre_row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Pengiriman tidak ditemukan",
            )
        permintaan_id = pre_row.permintaan_id

        # Lock order: permintaan_posko -> pengiriman -> barang_logistik id ASC.
        permintaan = None
        if permintaan_id is not None:
            permintaan = db.scalar(
                select(PermintaanPosko)
                .where(PermintaanPosko.id == permintaan_id)
                .with_for_update()
            )
            if permintaan is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Permintaan terkait pengiriman tidak ditemukan",
                )

        pengiriman = db.scalar(
            select(Pengiriman)
            .where(Pengiriman.id == pengiriman_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if pengiriman is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Pengiriman tidak ditemukan",
            )
        if pengiriman.permintaan_id != permintaan_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Data permintaan pengiriman berubah, silakan coba lagi",
            )
        if pengiriman.status != "dalam_perjalanan":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Pengiriman sudah berstatus final",
            )

        detail_rows = list(
            db.scalars(
                select(DetailPengiriman)
                .where(DetailPengiriman.pengiriman_id == pengiriman_id)
                .order_by(DetailPengiriman.barang_id.asc())
            ).all()
        )
        if not detail_rows:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Detail pengiriman tidak ditemukan",
            )
        barang_ids = [detail.barang_id for detail in detail_rows]
        barang_map = lock_barang_rows(db, barang_ids)
        for detail in detail_rows:
            barang = barang_map.get(detail.barang_id)
            if barang is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Barang {detail.barang_id} pada pengiriman "
                        "tidak ditemukan"
                    ),
                )
            retur_stok_pengiriman(
                db,
                barang,
                detail.qty_kirim,
                pengiriman_id=pengiriman.id,
                user_id=current_admin.id,
            )

        pengiriman.status = "gagal_retur"
        pengiriman.tgl_retur = utcnow()
        pengiriman.retur_oleh = current_admin.id
        pengiriman.alasan_retur = payload.alasan_retur

        if permintaan is not None:
            _recalculate_permintaan_status(db, permintaan)

        db.commit()
        db.refresh(pengiriman)
        return _build_pengiriman_out(
            db,
            pengiriman,
            include_foto_url=True,
            file_url_user_id=current_admin.id,
        )
    except HTTPException:
        db.rollback()
        raise
    except StockError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except Exception:
        db.rollback()
        raise
