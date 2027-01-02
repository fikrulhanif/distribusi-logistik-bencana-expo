from datetime import datetime
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    status,
)
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy import case, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.idempotency import canonical_json_hash
from app.core.rate_limit import get_client_ip, public_report_rate_limiter
from app.core.security import (
    PUBLIC_FILE_SUBJECT,
    build_file_url,
    require_admin,
)
from app.models.base import utcnow
from app.models.laporan_bencana import (
    JENIS_BENCANA_ENUM,
    STATUS_LAPORAN_BENCANA_ENUM,
    LaporanBencana,
)
from app.models.master import Posko, User
from app.models.transaksi import Pengiriman
from app.schemas.common import ensure_utc
from app.schemas.laporan_bencana import (
    LaporanBencanaAdminDetailOut,
    LaporanBencanaAdminItemOut,
    LaporanBencanaAdminListOut,
    LaporanBencanaCreateIn,
    LaporanBencanaCreateOut,
    LaporanBencanaPublikOut,
    PenangananPublikOut,
    PoskoRingkasOut,
    PoskoTerdekatOut,
    TimelineItemOut,
    TindakLanjutLaporanIn,
)
from app.services.file_service import (
    UploadTooLargeError,
    UploadValidationError,
    ValidatedImage,
    delete_upload,
    read_upload_file,
    save_validated_image,
)
from app.services.scoring_service import haversine_meters

WIB = ZoneInfo("Asia/Jakarta")
_DELIVERED_STATUSES = ("terkirim_utuh", "terkirim_sebagian")
_SENT_STATUSES = ("dalam_perjalanan", "terkirim_utuh", "terkirim_sebagian")

router = APIRouter(tags=["Laporan Bencana"])


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def mask_phone(phone: str) -> str:
    """Safely mask reporter phone number for public tracking responses."""
    cleaned = phone.strip()
    if len(cleaned) > 8:
        return f"{cleaned[:4]}••••{cleaned[-4:]}"
    if len(cleaned) >= 5:
        return f"{cleaned[:2]}••••{cleaned[-2:]}"
    return "••••"


def _generate_kode_laporan(laporan_id: int, created_at_utc: datetime) -> str:
    tanggal_wib = (
        ensure_utc(created_at_utc).astimezone(WIB).strftime("%Y%m%d")
    )
    return f"BNC-{tanggal_wib}-{laporan_id:05d}"


def _laporan_request_hash(
    data: LaporanBencanaCreateIn,
    foto_sha256: str | None,
) -> str:
    return canonical_json_hash(
        {
            "jenis_bencana": data.jenis_bencana,
            "tingkat_urgensi": data.tingkat_urgensi,
            "deskripsi": data.deskripsi,
            "alamat": data.alamat,
            "lat": format(data.lat, "f"),
            "lng": format(data.lng, "f"),
            "estimasi_terdampak": data.estimasi_terdampak,
            "nama_pelapor": data.nama_pelapor,
            "no_hp_pelapor": data.no_hp_pelapor,
            "foto_sha256": foto_sha256,
        }
    )


def _read_optional_foto(foto_kejadian: UploadFile | None) -> ValidatedImage | None:
    if foto_kejadian is None or not (foto_kejadian.filename or "").strip():
        return None
    try:
        return read_upload_file(
            foto_kejadian, max_size_mb=settings.MAX_UPLOAD_SIZE_MB
        )
    except UploadTooLargeError as exc:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=str(exc),
        )
    except UploadValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


def _build_create_out(laporan: LaporanBencana) -> LaporanBencanaCreateOut:
    foto_url = (
        build_file_url(laporan.foto_kejadian, subject=PUBLIC_FILE_SUBJECT)
        if laporan.foto_kejadian
        else None
    )
    return LaporanBencanaCreateOut(
        kode_laporan=laporan.kode_laporan or "",
        status=laporan.status,
        created_at=laporan.created_at,
        jenis_bencana=laporan.jenis_bencana,
        tingkat_urgensi=laporan.tingkat_urgensi,
        alamat=laporan.alamat,
        estimasi_terdampak=laporan.estimasi_terdampak,
        foto_kejadian_url=foto_url,
    )


def _build_public_timeline(
    laporan: LaporanBencana,
    posko: Posko,
    total_aktif: int,
    total_tiba: int,
    earliest_kirim: datetime | None,
    latest_tiba: datetime | None,
) -> list[TimelineItemOut]:
    timeline: list[TimelineItemOut] = [
        TimelineItemOut(
            tahap="dilaporkan",
            label="Dilaporkan",
            waktu=laporan.created_at,
            selesai=True,
            keterangan=f"Laporan diterima ({laporan.jenis_bencana})",
        )
    ]

    if laporan.status == "ditolak":
        timeline.append(
            TimelineItemOut(
                tahap="ditolak",
                label="Ditolak",
                waktu=laporan.ditinjau_at,
                selesai=True,
                keterangan=laporan.alasan_tolak,
            )
        )
        return timeline

    timeline.append(
        TimelineItemOut(
            tahap="diverifikasi",
            label="Diverifikasi",
            waktu=laporan.ditinjau_at,
            selesai=laporan.status in ("diproses", "selesai"),
            keterangan=f"Ditautkan ke {posko.nama_posko}",
        )
    )

    total_sent = total_aktif + total_tiba
    if total_aktif > 0:
        ket_kirim = f"{total_aktif} pengiriman dalam perjalanan"
    elif total_tiba > 0:
        ket_kirim = "Seluruh pengiriman telah tiba"
    else:
        ket_kirim = "Menunggu penugasan pengiriman"
    timeline.append(
        TimelineItemOut(
            tahap="bantuan_dikirim",
            label="Bantuan Dikirim",
            waktu=earliest_kirim,
            selesai=total_sent > 0,
            keterangan=ket_kirim,
        )
    )

    timeline.append(
        TimelineItemOut(
            tahap="bantuan_tiba",
            label="Bantuan Tiba di Posko",
            waktu=latest_tiba,
            selesai=total_tiba > 0,
            keterangan=(
                f"{total_tiba} pengiriman tiba di posko"
                if total_tiba > 0
                else "Belum ada bantuan tiba"
            ),
        )
    )

    timeline.append(
        TimelineItemOut(
            tahap="selesai",
            label="Selesai",
            waktu=laporan.updated_at if laporan.status == "selesai" else None,
            selesai=laporan.status == "selesai",
            keterangan=(
                "Penanganan laporan dinyatakan selesai"
                if laporan.status == "selesai"
                else None
            ),
        )
    )
    return timeline


def _build_admin_item_out(
    laporan: LaporanBencana,
    admin_user_id: int,
    nama_posko: str | None = None,
) -> LaporanBencanaAdminItemOut:
    foto_url = (
        build_file_url(laporan.foto_kejadian, user_id=admin_user_id)
        if laporan.foto_kejadian
        else None
    )
    return LaporanBencanaAdminItemOut(
        id=laporan.id,
        kode_laporan=laporan.kode_laporan,
        jenis_bencana=laporan.jenis_bencana,
        tingkat_urgensi=laporan.tingkat_urgensi,
        deskripsi=laporan.deskripsi,
        alamat=laporan.alamat,
        lat=float(laporan.lat),
        lng=float(laporan.lng),
        estimasi_terdampak=laporan.estimasi_terdampak,
        nama_pelapor=laporan.nama_pelapor,
        no_hp_pelapor=laporan.no_hp_pelapor,
        foto_kejadian=laporan.foto_kejadian,
        foto_kejadian_url=foto_url,
        status=laporan.status,
        posko_id=laporan.posko_id,
        nama_posko=nama_posko,
        ditinjau_oleh=laporan.ditinjau_oleh,
        ditinjau_at=laporan.ditinjau_at,
        alasan_tolak=laporan.alasan_tolak,
        created_at=laporan.created_at,
        updated_at=laporan.updated_at,
    )


def _get_posko_terdekat(
    db: Session,
    lat: float,
    lng: float,
    *,
    limit: int = 3,
) -> list[PoskoTerdekatOut]:
    active_poskos = db.scalars(
        select(Posko)
        .where(Posko.is_active.is_(True))
        .order_by(Posko.id.asc())
    ).all()
    ranked: list[tuple[float, Posko]] = [
        (haversine_meters(lat, lng, float(p.lat), float(p.lng)), p)
        for p in active_poskos
    ]
    ranked.sort(key=lambda item: (item[0], item[1].id))
    return [
        PoskoTerdekatOut(
            id=p.id,
            nama_posko=p.nama_posko,
            alamat=p.alamat,
            lat=float(p.lat),
            lng=float(p.lng),
            kapasitas_jiwa=p.kapasitas_jiwa,
            jml_pengungsi=p.jml_pengungsi,
            jarak_meter=round(dist, 2),
        )
        for dist, p in ranked[:limit]
    ]


def _build_admin_detail_out(
    db: Session,
    laporan: LaporanBencana,
    admin_user_id: int,
) -> LaporanBencanaAdminDetailOut:
    posko = db.get(Posko, laporan.posko_id) if laporan.posko_id is not None else None
    item = _build_admin_item_out(
        laporan,
        admin_user_id,
        nama_posko=posko.nama_posko if posko is not None else None,
    )
    posko_out = (
        PoskoRingkasOut(
            id=posko.id,
            nama_posko=posko.nama_posko,
            alamat=posko.alamat,
            lat=float(posko.lat),
            lng=float(posko.lng),
            kapasitas_jiwa=posko.kapasitas_jiwa,
            jml_pengungsi=posko.jml_pengungsi,
            is_active=posko.is_active,
        )
        if posko is not None
        else None
    )
    terdekat = _get_posko_terdekat(
        db, float(laporan.lat), float(laporan.lng), limit=3
    )
    return LaporanBencanaAdminDetailOut(
        **item.model_dump(),
        posko=posko_out,
        posko_terdekat=terdekat,
    )


def _format_validation_error(exc: ValidationError) -> str:
    messages: list[str] = []
    for err in exc.errors():
        loc = ".".join(str(part) for part in err.get("loc", ()))
        msg = err.get("msg", "tidak valid")
        messages.append(f"{loc}: {msg}" if loc else msg)
    return "; ".join(messages) or "Data laporan tidak valid"


@router.post(
    "/public/laporan-bencana",
    response_model=LaporanBencanaCreateOut,
    status_code=status.HTTP_201_CREATED,
)
def create_public_laporan_bencana(
    request: Request,
    client_request_id: Annotated[str, Form()],
    jenis_bencana: Annotated[str, Form()],
    deskripsi: Annotated[str, Form()],
    alamat: Annotated[str, Form()],
    lat: Annotated[str, Form()],
    lng: Annotated[str, Form()],
    nama_pelapor: Annotated[str, Form()],
    no_hp_pelapor: Annotated[str, Form()],
    tingkat_urgensi: Annotated[str, Form()] = "sedang",
    estimasi_terdampak: Annotated[int, Form()] = 0,
    foto_kejadian: UploadFile | None = File(default=None),
    db: Session = Depends(get_db),
):
    public_report_rate_limiter.check(get_client_ip(request))

    try:
        data = LaporanBencanaCreateIn(
            client_request_id=client_request_id,
            jenis_bencana=jenis_bencana,
            tingkat_urgensi=tingkat_urgensi,
            deskripsi=deskripsi,
            alamat=alamat,
            lat=lat,
            lng=lng,
            estimasi_terdampak=estimasi_terdampak,
            nama_pelapor=nama_pelapor,
            no_hp_pelapor=no_hp_pelapor,
        )
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=_format_validation_error(exc),
        )

    image = _read_optional_foto(foto_kejadian)
    request_hash = _laporan_request_hash(
        data, image.sha256 if image is not None else None
    )

    existing = db.scalar(
        select(LaporanBencana).where(
            LaporanBencana.client_request_id == data.client_request_id
        )
    )
    if existing is not None:
        if existing.request_hash != request_hash:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="client_request_id sudah digunakan dengan payload berbeda",
            )
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=_build_create_out(existing).model_dump(mode="json"),
        )

    saved_filename: str | None = None
    if image is not None:
        saved_filename = save_validated_image(image)

    now = utcnow()
    try:
        laporan = LaporanBencana(
            client_request_id=data.client_request_id,
            request_hash=request_hash,
            jenis_bencana=data.jenis_bencana,
            tingkat_urgensi=data.tingkat_urgensi,
            deskripsi=data.deskripsi,
            alamat=data.alamat,
            lat=data.lat,
            lng=data.lng,
            estimasi_terdampak=data.estimasi_terdampak,
            nama_pelapor=data.nama_pelapor,
            no_hp_pelapor=data.no_hp_pelapor,
            foto_kejadian=saved_filename,
            status="menunggu",
            created_at=now,
            updated_at=now,
        )
        db.add(laporan)
        db.flush()
        laporan.kode_laporan = _generate_kode_laporan(
            laporan.id, laporan.created_at
        )
        db.commit()
        saved_filename = None
        db.refresh(laporan)
    except IntegrityError:
        db.rollback()
        delete_upload(saved_filename)
        existing = db.scalar(
            select(LaporanBencana).where(
                LaporanBencana.client_request_id == data.client_request_id
            )
        )
        if existing is not None and existing.request_hash == request_hash:
            return JSONResponse(
                status_code=status.HTTP_200_OK,
                content=_build_create_out(existing).model_dump(mode="json"),
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Konflik duplikasi laporan bencana",
        )
    except Exception:
        db.rollback()
        delete_upload(saved_filename)
        raise

    return JSONResponse(
        status_code=status.HTTP_201_CREATED,
        content=_build_create_out(laporan).model_dump(mode="json"),
    )


@router.get(
    "/public/laporan-bencana/{kode_laporan}",
    response_model=LaporanBencanaPublikOut,
)
def get_public_laporan_bencana(
    kode_laporan: str,
    db: Session = Depends(get_db),
) -> LaporanBencanaPublikOut:
    kode = kode_laporan.strip().upper()
    if not kode:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Laporan bencana tidak ditemukan",
        )

    laporan = db.scalar(
        select(LaporanBencana).where(LaporanBencana.kode_laporan == kode)
    )
    if laporan is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Laporan bencana tidak ditemukan",
        )

    foto_url = (
        build_file_url(laporan.foto_kejadian, subject=PUBLIC_FILE_SUBJECT)
        if laporan.foto_kejadian
        else None
    )

    penanganan: PenangananPublikOut | None = None
    if laporan.posko_id is not None:
        posko = db.get(Posko, laporan.posko_id)
        if posko is not None:
            stats_row = db.execute(
                select(
                    func.coalesce(
                        func.sum(
                            case(
                                (Pengiriman.status == "dalam_perjalanan", 1),
                                else_=0,
                            )
                        ),
                        0,
                    ),
                    func.coalesce(
                        func.sum(
                            case(
                                (
                                    Pengiriman.status.in_(_DELIVERED_STATUSES),
                                    1,
                                ),
                                else_=0,
                            )
                        ),
                        0,
                    ),
                    func.min(
                        case(
                            (
                                Pengiriman.status.in_(_SENT_STATUSES),
                                Pengiriman.tgl_kirim,
                            ),
                            else_=None,
                        )
                    ),
                    func.max(
                        case(
                            (
                                Pengiriman.status.in_(_DELIVERED_STATUSES),
                                Pengiriman.tgl_tiba,
                            ),
                            else_=None,
                        )
                    ),
                ).where(
                    Pengiriman.posko_id == laporan.posko_id,
                    Pengiriman.tgl_kirim >= laporan.created_at,
                )
            ).one()
            total_aktif = int(stats_row[0] or 0)
            total_tiba = int(stats_row[1] or 0)
            earliest_kirim = stats_row[2]
            latest_tiba = stats_row[3]

            penanganan = PenangananPublikOut(
                nama_posko=posko.nama_posko,
                kecamatan=None,
                alamat_posko=posko.alamat,
                total_pengiriman_aktif=total_aktif,
                total_pengiriman_tiba=total_tiba,
                timeline=_build_public_timeline(
                    laporan,
                    posko,
                    total_aktif,
                    total_tiba,
                    earliest_kirim,
                    latest_tiba,
                ),
            )

    return LaporanBencanaPublikOut(
        kode_laporan=laporan.kode_laporan or kode,
        jenis_bencana=laporan.jenis_bencana,
        tingkat_urgensi=laporan.tingkat_urgensi,
        deskripsi=laporan.deskripsi,
        alamat=laporan.alamat,
        lat=float(laporan.lat),
        lng=float(laporan.lng),
        estimasi_terdampak=laporan.estimasi_terdampak,
        nama_pelapor=laporan.nama_pelapor,
        no_hp_pelapor_masked=mask_phone(laporan.no_hp_pelapor),
        foto_kejadian_url=foto_url,
        status=laporan.status,
        alasan_tolak=laporan.alasan_tolak,
        ditinjau_at=laporan.ditinjau_at,
        created_at=laporan.created_at,
        updated_at=laporan.updated_at,
        penanganan=penanganan,
    )


@router.get(
    "/laporan-bencana",
    response_model=LaporanBencanaAdminListOut,
)
def list_laporan_bencana_admin(
    status_filter: Annotated[str | None, Query(alias="status")] = None,
    jenis_bencana: Annotated[str | None, Query()] = None,
    search: Annotated[str | None, Query()] = None,
    current_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> LaporanBencanaAdminListOut:
    stmt = (
        select(LaporanBencana, Posko.nama_posko)
        .outerjoin(Posko, Posko.id == LaporanBencana.posko_id)
    )

    if status_filter is not None and status_filter.strip():
        st = status_filter.strip()
        if st not in STATUS_LAPORAN_BENCANA_ENUM:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Filter status tidak valid",
            )
        stmt = stmt.where(LaporanBencana.status == st)

    if jenis_bencana is not None and jenis_bencana.strip():
        jb = jenis_bencana.strip()
        if jb not in JENIS_BENCANA_ENUM:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Filter jenis_bencana tidak valid",
            )
        stmt = stmt.where(LaporanBencana.jenis_bencana == jb)

    if search is not None and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        stmt = stmt.where(
            or_(
                LaporanBencana.kode_laporan.ilike(pattern, escape="\\"),
                LaporanBencana.alamat.ilike(pattern, escape="\\"),
                LaporanBencana.nama_pelapor.ilike(pattern, escape="\\"),
                LaporanBencana.deskripsi.ilike(pattern, escape="\\"),
            )
        )

    stmt = stmt.order_by(
        case((LaporanBencana.status == "menunggu", 0), else_=1).asc(),
        LaporanBencana.created_at.desc(),
        LaporanBencana.id.desc(),
    )

    rows = db.execute(stmt).all()
    items = [
        _build_admin_item_out(laporan, current_user.id, nama_posko=nama_posko)
        for laporan, nama_posko in rows
    ]

    jumlah_menunggu = int(
        db.scalar(
            select(func.count())
            .select_from(LaporanBencana)
            .where(LaporanBencana.status == "menunggu")
        )
        or 0
    )

    return LaporanBencanaAdminListOut(
        items=items,
        total=len(items),
        jumlah_menunggu=jumlah_menunggu,
    )


@router.get(
    "/laporan-bencana/{laporan_id}",
    response_model=LaporanBencanaAdminDetailOut,
)
def get_laporan_bencana_admin(
    laporan_id: int,
    current_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> LaporanBencanaAdminDetailOut:
    laporan = db.get(LaporanBencana, laporan_id)
    if laporan is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Laporan bencana tidak ditemukan",
        )
    return _build_admin_detail_out(db, laporan, current_user.id)


@router.patch(
    "/laporan-bencana/{laporan_id}/tindak-lanjut",
    response_model=LaporanBencanaAdminDetailOut,
)
def tindak_lanjut_laporan_bencana(
    laporan_id: int,
    payload: TindakLanjutLaporanIn,
    current_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> LaporanBencanaAdminDetailOut:
    try:
        laporan = db.scalar(
            select(LaporanBencana)
            .where(LaporanBencana.id == laporan_id)
            .with_for_update()
        )
        if laporan is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Laporan bencana tidak ditemukan",
            )

        now = utcnow()

        if payload.aksi == "tolak":
            if laporan.status != "menunggu":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Hanya laporan berstatus menunggu yang dapat ditolak",
                )
            laporan.status = "ditolak"
            laporan.alasan_tolak = payload.alasan_tolak
            laporan.ditinjau_oleh = current_user.id
            laporan.ditinjau_at = now
            laporan.updated_at = now

        elif payload.aksi == "tautkan_posko":
            if laporan.status != "menunggu":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Hanya laporan berstatus menunggu yang dapat ditautkan ke posko",
                )
            posko = db.get(Posko, payload.posko_id)
            if posko is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Posko tidak ditemukan",
                )
            if not posko.is_active:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Posko tidak aktif",
                )
            laporan.status = "diproses"
            laporan.posko_id = posko.id
            laporan.alasan_tolak = None
            laporan.ditinjau_oleh = current_user.id
            laporan.ditinjau_at = now
            laporan.updated_at = now

        elif payload.aksi == "buat_posko":
            if laporan.status != "menunggu":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Hanya laporan berstatus menunggu yang dapat dibuatkan posko baru",
                )
            pb = payload.posko_baru
            assert pb is not None
            jml_pengungsi = (
                pb.jml_pengungsi
                if pb.jml_pengungsi is not None
                else laporan.estimasi_terdampak
            )
            new_posko = Posko(
                nama_posko=pb.nama_posko,
                alamat=pb.alamat,
                lat=pb.lat,
                lng=pb.lng,
                kapasitas_jiwa=pb.kapasitas_jiwa,
                jml_pengungsi=jml_pengungsi,
                is_active=True,
            )
            db.add(new_posko)
            db.flush()

            laporan.status = "diproses"
            laporan.posko_id = new_posko.id
            laporan.alasan_tolak = None
            laporan.ditinjau_oleh = current_user.id
            laporan.ditinjau_at = now
            laporan.updated_at = now

        elif payload.aksi == "selesai":
            if laporan.status != "diproses":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Hanya laporan berstatus diproses yang dapat ditandai selesai",
                )
            laporan.status = "selesai"
            laporan.updated_at = now

        db.commit()
        db.refresh(laporan)
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise

    return _build_admin_detail_out(db, laporan, current_user.id)
