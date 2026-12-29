from datetime import datetime, timezone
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
from sqlalchemy import func, select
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
    LaporanKondisiIn,
    LaporanKondisiOut,
    PenyesuaianStokIn,
    PenyesuaianStokOut,
    PengirimanCreate,
    PengirimanItemIn,
    PengirimanOut,
    PermintaanItemIn,
    PermintaanPoskoCreate,
    PermintaanPoskoOut,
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
    rank_posko_scores,
)
from app.services.stock_service import (
    InsufficientStockError,
    StockError,
    lock_barang_rows,
    potong_stok_pengiriman,
    sesuaikan_stok,
    set_stok_posko,
    tambah_stok_masuk,
)

WIB = ZoneInfo("Asia/Jakarta")

router = APIRouter()

_DONASI_ITEMS_ADAPTER = TypeAdapter(list[DonasiItemIn])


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


def _load_permintaan_items(
    db: Session, permintaan_ids: list[int]
) -> dict[int, list[DetailPermintaanOut]]:
    grouped: dict[int, list[DetailPermintaanOut]] = {
        permintaan_id: [] for permintaan_id in permintaan_ids
    }
    if not permintaan_ids:
        return grouped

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
        grouped[detail.permintaan_id].append(
            DetailPermintaanOut(
                id=detail.id,
                barang_id=detail.barang_id,
                nama_barang=barang.nama_barang,
                satuan_dasar=barang.satuan_dasar,
                qty_minta=float(detail.qty_minta),
            )
        )
    return grouped


def _to_permintaan_out(
    permintaan: PermintaanPosko,
    *,
    nama_posko: str,
    items: list[DetailPermintaanOut],
) -> PermintaanPoskoOut:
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
    )


def _build_permintaan_out(
    db: Session, permintaan: PermintaanPosko
) -> PermintaanPoskoOut:
    nama_posko = db.scalar(
        select(Posko.nama_posko).where(Posko.id == permintaan.posko_id)
    )
    if nama_posko is None:
        nama_posko = ""
    items_by_permintaan = _load_permintaan_items(db, [permintaan.id])
    return _to_permintaan_out(
        permintaan,
        nama_posko=nama_posko,
        items=items_by_permintaan[permintaan.id],
    )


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

    return [
        _to_permintaan_out(
            permintaan,
            nama_posko=nama_posko_map.get(permintaan.posko_id, ""),
            items=items_map[permintaan.id],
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


def _build_pengiriman_out(
    db: Session, pengiriman: Pengiriman
) -> PengirimanOut:
    nama_posko = db.scalar(
        select(Posko.nama_posko).where(Posko.id == pengiriman.posko_id)
    )
    item_rows = db.execute(
        select(DetailPengiriman, BarangLogistik)
        .join(BarangLogistik, BarangLogistik.id == DetailPengiriman.barang_id)
        .where(DetailPengiriman.pengiriman_id == pengiriman.id)
        .order_by(DetailPengiriman.barang_id.asc())
    ).all()
    allocation = db.scalar(
        select(AiAllocationLog)
        .where(AiAllocationLog.pengiriman_id == pengiriman.id)
        .order_by(AiAllocationLog.id.desc())
    )
    return PengirimanOut(
        id=pengiriman.id,
        client_request_id=pengiriman.client_request_id,
        kode_trx=pengiriman.kode_trx,
        permintaan_id=pengiriman.permintaan_id,
        posko_id=pengiriman.posko_id,
        nama_posko=nama_posko or "",
        admin_id=pengiriman.admin_id,
        relawan_id=pengiriman.relawan_id,
        status=pengiriman.status,
        is_override=bool(allocation.is_override) if allocation else False,
        alasan_override=allocation.alasan_override if allocation else None,
        tgl_kirim=pengiriman.tgl_kirim,
        tgl_tiba=pengiriman.tgl_tiba,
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
        items=[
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
            for detail, barang in item_rows
        ],
    )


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
