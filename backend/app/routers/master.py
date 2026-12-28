from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import (
    ensure_posko_access,
    get_current_user,
    require_admin,
    require_roles,
)
from app.models.master import (
    BarangLogistik,
    Donatur,
    KategoriBarang,
    Posko,
    StokPosko,
    User,
)
from app.schemas.master import (
    BarangCreate,
    BarangOut,
    BarangUpdate,
    DonaturCreate,
    DonaturOut,
    DonaturUpdate,
    KategoriCreate,
    KategoriOut,
    KategoriUpdate,
    PoskoCreate,
    PoskoOut,
    PoskoPetaOut,
    PoskoUpdate,
    RincianBobotOut,
    StokPoskoOut,
)
from app.schemas.user import UserOut
from app.services.scoring_service import (
    PoskoScoreResult,
    calculate_posko_scores,
    calculate_single_posko_score,
    rank_posko_scores,
)

router = APIRouter(tags=["Master"])


def _reject_null_fields(payload, non_nullable: set[str]) -> None:
    null_fields = sorted(
        field
        for field in payload.model_fields_set
        if field in non_nullable and getattr(payload, field) is None
    )
    if null_fields:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Field tidak boleh null: {', '.join(null_fields)}",
        )


def _commit_or_conflict(db: Session, conflict_detail: str) -> None:
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=conflict_detail,
        )
    except Exception:
        db.rollback()
        raise


# ---------------------------------------------------------------------------
# Kategori Barang
# ---------------------------------------------------------------------------
def _ensure_kategori_name_unique(
    db: Session, nama_kategori: str, exclude_id: int | None = None
) -> None:
    stmt = select(KategoriBarang).where(
        func.lower(KategoriBarang.nama_kategori) == nama_kategori.lower()
    )
    if exclude_id is not None:
        stmt = stmt.where(KategoriBarang.id != exclude_id)
    if db.scalar(stmt) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Nama kategori sudah terdaftar",
        )


@router.get("/kategori", response_model=list[KategoriOut])
def list_kategori(
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
    include_inactive: bool = False,
) -> list[KategoriBarang]:
    stmt = select(KategoriBarang).order_by(KategoriBarang.nama_kategori.asc())
    if not (include_inactive and current_user.role == "admin"):
        stmt = stmt.where(KategoriBarang.is_active.is_(True))
    return list(db.scalars(stmt).all())


@router.post("/kategori", response_model=KategoriOut, status_code=status.HTTP_201_CREATED)
def create_kategori(
    payload: KategoriCreate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> KategoriBarang:
    _ensure_kategori_name_unique(db, payload.nama_kategori)
    kategori = KategoriBarang(
        nama_kategori=payload.nama_kategori,
        deskripsi=payload.deskripsi,
        is_active=True,
    )
    db.add(kategori)
    _commit_or_conflict(db, "Nama kategori sudah terdaftar")
    db.refresh(kategori)
    return kategori


@router.put("/kategori/{kategori_id}", response_model=KategoriOut)
def update_kategori(
    kategori_id: int,
    payload: KategoriUpdate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> KategoriBarang:
    kategori = db.get(KategoriBarang, kategori_id)
    if kategori is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Kategori tidak ditemukan",
        )

    _reject_null_fields(payload, {"nama_kategori", "is_active"})
    fields_set = payload.model_fields_set

    if payload.nama_kategori is not None and payload.nama_kategori != kategori.nama_kategori:
        _ensure_kategori_name_unique(db, payload.nama_kategori, exclude_id=kategori.id)
        kategori.nama_kategori = payload.nama_kategori
    if "deskripsi" in fields_set:
        kategori.deskripsi = payload.deskripsi
    if payload.is_active is not None:
        kategori.is_active = payload.is_active

    _commit_or_conflict(db, "Nama kategori sudah terdaftar")
    db.refresh(kategori)
    return kategori


# ---------------------------------------------------------------------------
# Barang Logistik
# ---------------------------------------------------------------------------
def _ensure_kategori_exists(db: Session, kategori_id: int) -> KategoriBarang:
    kategori = db.get(KategoriBarang, kategori_id)
    if kategori is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Kategori tidak ditemukan",
        )
    return kategori


def _ensure_kategori_active(db: Session, kategori_id: int) -> KategoriBarang:
    kategori = _ensure_kategori_exists(db, kategori_id)
    if not kategori.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Kategori tidak aktif",
        )
    return kategori


@router.get("/barang", response_model=list[BarangOut])
def list_barang(
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
    search: str | None = None,
    kategori_id: int | None = None,
    stok_menipis: bool = False,
    include_inactive: bool = False,
) -> list[BarangLogistik]:
    stmt = select(BarangLogistik).order_by(BarangLogistik.nama_barang.asc())

    if not (include_inactive and current_user.role == "admin"):
        stmt = stmt.where(BarangLogistik.is_active.is_(True))
    if search and search.strip():
        stmt = stmt.where(
            BarangLogistik.nama_barang.contains(search.strip(), autoescape=True)
        )
    if kategori_id is not None:
        stmt = stmt.where(BarangLogistik.kategori_id == kategori_id)
    if stok_menipis:
        stmt = stmt.where(BarangLogistik.stok_gudang <= BarangLogistik.min_stok_alert)

    return list(db.scalars(stmt).all())


@router.post("/barang", response_model=BarangOut, status_code=status.HTTP_201_CREATED)
def create_barang(
    payload: BarangCreate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> BarangLogistik:
    _ensure_kategori_active(db, payload.kategori_id)
    barang = BarangLogistik(
        kategori_id=payload.kategori_id,
        nama_barang=payload.nama_barang,
        satuan_dasar=payload.satuan_dasar,
        nama_kemasan=payload.nama_kemasan,
        isi_per_kemasan=payload.isi_per_kemasan,
        is_pokok=payload.is_pokok,
        kebutuhan_per_orang=payload.kebutuhan_per_orang,
        jenis_kebutuhan=payload.jenis_kebutuhan,
        min_stok_alert=payload.min_stok_alert,
        is_active=True,
    )
    db.add(barang)
    _commit_or_conflict(db, "Data barang gagal disimpan")
    db.refresh(barang)
    return barang


@router.put("/barang/{barang_id}", response_model=BarangOut)
def update_barang(
    barang_id: int,
    payload: BarangUpdate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> BarangLogistik:
    barang = db.get(BarangLogistik, barang_id)
    if barang is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Barang tidak ditemukan",
        )

    _reject_null_fields(
        payload,
        {
            "kategori_id",
            "nama_barang",
            "satuan_dasar",
            "is_pokok",
            "min_stok_alert",
            "is_active",
        },
    )
    fields_set = payload.model_fields_set

    if payload.kategori_id is not None and payload.kategori_id != barang.kategori_id:
        _ensure_kategori_active(db, payload.kategori_id)

    final_kebutuhan = (
        payload.kebutuhan_per_orang
        if "kebutuhan_per_orang" in fields_set
        else barang.kebutuhan_per_orang
    )
    clear_jenis = (
        "kebutuhan_per_orang" in fields_set
        and payload.kebutuhan_per_orang is None
        and "jenis_kebutuhan" not in fields_set
    )
    final_jenis = (
        payload.jenis_kebutuhan
        if "jenis_kebutuhan" in fields_set
        else (None if clear_jenis else barang.jenis_kebutuhan)
    )
    if final_kebutuhan is not None and final_jenis is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="jenis_kebutuhan wajib diisi jika kebutuhan_per_orang diisi",
        )

    if payload.kategori_id is not None:
        barang.kategori_id = payload.kategori_id
    if payload.nama_barang is not None:
        barang.nama_barang = payload.nama_barang
    if payload.satuan_dasar is not None:
        barang.satuan_dasar = payload.satuan_dasar
    if "nama_kemasan" in fields_set:
        barang.nama_kemasan = payload.nama_kemasan
    if "isi_per_kemasan" in fields_set:
        barang.isi_per_kemasan = payload.isi_per_kemasan
    if payload.is_pokok is not None:
        barang.is_pokok = payload.is_pokok
    if "kebutuhan_per_orang" in fields_set:
        barang.kebutuhan_per_orang = payload.kebutuhan_per_orang
        if clear_jenis:
            barang.jenis_kebutuhan = None
    if "jenis_kebutuhan" in fields_set:
        barang.jenis_kebutuhan = payload.jenis_kebutuhan
    if payload.min_stok_alert is not None:
        barang.min_stok_alert = payload.min_stok_alert
    if payload.is_active is not None:
        barang.is_active = payload.is_active

    _commit_or_conflict(db, "Data barang gagal disimpan")
    db.refresh(barang)
    return barang


# ---------------------------------------------------------------------------
# Donatur
# ---------------------------------------------------------------------------
@router.get("/donatur", response_model=list[DonaturOut])
def list_donatur(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
    include_inactive: bool = False,
) -> list[Donatur]:
    stmt = select(Donatur).order_by(Donatur.nama_donatur.asc())
    if not include_inactive:
        stmt = stmt.where(Donatur.is_active.is_(True))
    return list(db.scalars(stmt).all())


@router.post("/donatur", response_model=DonaturOut, status_code=status.HTTP_201_CREATED)
def create_donatur(
    payload: DonaturCreate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> Donatur:
    donatur = Donatur(
        nama_donatur=payload.nama_donatur,
        tipe=payload.tipe,
        kontak=payload.kontak,
        is_active=True,
    )
    db.add(donatur)
    _commit_or_conflict(db, "Data donatur gagal disimpan")
    db.refresh(donatur)
    return donatur


@router.put("/donatur/{donatur_id}", response_model=DonaturOut)
def update_donatur(
    donatur_id: int,
    payload: DonaturUpdate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> Donatur:
    donatur = db.get(Donatur, donatur_id)
    if donatur is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Donatur tidak ditemukan",
        )

    _reject_null_fields(payload, {"nama_donatur", "tipe", "is_active"})
    fields_set = payload.model_fields_set

    if payload.nama_donatur is not None:
        donatur.nama_donatur = payload.nama_donatur
    if payload.tipe is not None:
        donatur.tipe = payload.tipe
    if "kontak" in fields_set:
        donatur.kontak = payload.kontak
    if payload.is_active is not None:
        donatur.is_active = payload.is_active

    _commit_or_conflict(db, "Data donatur gagal disimpan")
    db.refresh(donatur)
    return donatur


# ---------------------------------------------------------------------------
# Posko
# ---------------------------------------------------------------------------
def _posko_out(posko: Posko, score: PoskoScoreResult) -> PoskoOut:
    return PoskoOut(
        id=posko.id,
        nama_posko=posko.nama_posko,
        alamat=posko.alamat,
        lat=float(posko.lat),
        lng=float(posko.lng),
        kapasitas_jiwa=posko.kapasitas_jiwa,
        jml_pengungsi=posko.jml_pengungsi,
        is_active=posko.is_active,
        created_at=posko.created_at,
        updated_at=posko.updated_at,
        skor_prioritas=score.skor_prioritas,
        status_urgensi=score.status_urgensi,
        tgl_kirim_terakhir=score.tgl_kirim_terakhir,
    )


@router.get("/posko/peta", response_model=list[PoskoPetaOut])
def get_posko_peta(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_roles("admin", "relawan"))],
    lat: float | None = Query(default=None, ge=-90, le=90),
    lng: float | None = Query(default=None, ge=-180, le=180),
) -> list[PoskoPetaOut]:
    if (lat is None) != (lng is None):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Parameter lat dan lng harus diisi bersamaan",
        )

    ranked = rank_posko_scores(db, origin_lat=lat, origin_lng=lng)
    return [
        PoskoPetaOut(
            id=posko.id,
            nama_posko=posko.nama_posko,
            alamat=posko.alamat,
            lat=float(posko.lat),
            lng=float(posko.lng),
            kapasitas_jiwa=posko.kapasitas_jiwa,
            jml_pengungsi=posko.jml_pengungsi,
            is_active=posko.is_active,
            skor_prioritas=score.skor_prioritas,
            status_urgensi=score.status_urgensi,
            jarak_km=score.jarak_km,
            tgl_kirim_terakhir=score.tgl_kirim_terakhir,
            rincian_bobot=RincianBobotOut(**score.rincian_bobot),
        )
        for posko, score in ranked
    ]


@router.get("/posko/{posko_id}/stok", response_model=list[StokPoskoOut])
def get_posko_stok(
    posko_id: int,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> list[StokPoskoOut]:
    ensure_posko_access(current_user, posko_id)

    posko = db.get(Posko, posko_id)
    if posko is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Posko tidak ditemukan",
        )

    rows = db.execute(
        select(StokPosko, BarangLogistik)
        .join(BarangLogistik, BarangLogistik.id == StokPosko.barang_id)
        .where(StokPosko.posko_id == posko_id)
        .order_by(BarangLogistik.nama_barang.asc())
    ).all()
    return [
        StokPoskoOut(
            id=stok.id,
            posko_id=stok.posko_id,
            barang_id=stok.barang_id,
            nama_barang=barang.nama_barang,
            satuan_dasar=barang.satuan_dasar,
            nama_kemasan=barang.nama_kemasan,
            isi_per_kemasan=(
                float(barang.isi_per_kemasan)
                if barang.isi_per_kemasan is not None
                else None
            ),
            is_pokok=barang.is_pokok,
            sisa_stok=float(stok.sisa_stok),
            updated_at=stok.updated_at,
        )
        for stok, barang in rows
    ]


@router.get("/posko", response_model=list[PoskoOut])
def list_posko(
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
    include_inactive: bool = False,
) -> list[PoskoOut]:
    stmt = select(Posko).order_by(Posko.id.asc())

    if current_user.role == "posko":
        if current_user.posko_id is None:
            return []
        stmt = stmt.where(Posko.id == current_user.posko_id)
    elif not (include_inactive and current_user.role == "admin"):
        stmt = stmt.where(Posko.is_active.is_(True))

    poskos = list(db.scalars(stmt).all())
    scores = calculate_posko_scores(db, poskos)
    return [_posko_out(posko, scores[posko.id]) for posko in poskos]


@router.post("/posko", response_model=PoskoOut, status_code=status.HTTP_201_CREATED)
def create_posko(
    payload: PoskoCreate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> PoskoOut:
    posko = Posko(
        nama_posko=payload.nama_posko,
        alamat=payload.alamat,
        lat=payload.lat,
        lng=payload.lng,
        kapasitas_jiwa=payload.kapasitas_jiwa,
        jml_pengungsi=payload.jml_pengungsi,
        is_active=True,
    )
    db.add(posko)
    _commit_or_conflict(db, "Data posko gagal disimpan")
    db.refresh(posko)
    score = calculate_single_posko_score(db, posko)
    return _posko_out(posko, score)


@router.put("/posko/{posko_id}", response_model=PoskoOut)
def update_posko(
    posko_id: int,
    payload: PoskoUpdate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> PoskoOut:
    posko = db.get(Posko, posko_id)
    if posko is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Posko tidak ditemukan",
        )

    _reject_null_fields(
        payload,
        {
            "nama_posko",
            "alamat",
            "lat",
            "lng",
            "kapasitas_jiwa",
            "jml_pengungsi",
            "is_active",
        },
    )

    if payload.nama_posko is not None:
        posko.nama_posko = payload.nama_posko
    if payload.alamat is not None:
        posko.alamat = payload.alamat
    if payload.lat is not None:
        posko.lat = payload.lat
    if payload.lng is not None:
        posko.lng = payload.lng
    if payload.kapasitas_jiwa is not None:
        posko.kapasitas_jiwa = payload.kapasitas_jiwa
    if payload.jml_pengungsi is not None:
        posko.jml_pengungsi = payload.jml_pengungsi
    if payload.is_active is not None:
        posko.is_active = payload.is_active

    _commit_or_conflict(db, "Data posko gagal disimpan")
    db.refresh(posko)
    score = calculate_single_posko_score(db, posko)
    return _posko_out(posko, score)


# ---------------------------------------------------------------------------
# Relawan
# ---------------------------------------------------------------------------
@router.get("/relawan", response_model=list[UserOut])
def list_relawan(
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[User, Depends(require_admin)],
) -> list[User]:
    stmt = (
        select(User)
        .where(User.role == "relawan", User.is_active.is_(True))
        .order_by(User.id.asc())
    )
    return list(db.scalars(stmt).all())
