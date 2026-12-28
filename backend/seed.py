"""Seeder data awal LogiSiaga (Kota Padang).

Jalankan dari folder backend:
    .\\venv\\Scripts\\python.exe seed.py

Seeder bersifat idempoten: data yang sudah ada (berdasarkan nama/email)
tidak ditimpa. Skor prioritas & status urgensi posko tidak diisi karena
keduanya dihitung on-read oleh scoring_service.
"""

import os
from decimal import Decimal
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.core.security import hash_password
from app.models.audit import LogMutasiStok
from app.models.master import (
    BarangLogistik,
    Donatur,
    KategoriBarang,
    Posko,
    User,
)

load_dotenv(Path(__file__).resolve().parent / ".env")
SEED_PASSWORD = os.getenv("SEED_PASSWORD", "secret")

KATEGORI_DATA = [
    ("Makanan Pokok", "Beras, mie instan, dan bahan pangan pokok lainnya"),
    ("Air Bersih", "Air minum dan kebutuhan sanitasi"),
    ("Shelter", "Tenda, terpal, dan perlengkapan tempat tinggal sementara"),
    ("Sandang", "Pakaian, selimut, dan perlengkapan tidur"),
    ("Kesehatan", "Obat dasar dan perlengkapan medis"),
]

# (nama_barang, nama_kategori, satuan_dasar, nama_kemasan, isi_per_kemasan,
#  is_pokok, kebutuhan_per_orang, jenis_kebutuhan, stok_gudang, min_stok_alert)
BARANG_DATA = [
    (
        "Beras",
        "Makanan Pokok",
        "kg",
        "Karung",
        Decimal("25.00"),
        True,
        Decimal("0.4000"),
        "harian",
        Decimal("1500.00"),
        Decimal("300.00"),
    ),
    (
        "Air Bersih",
        "Air Bersih",
        "liter",
        "Galon",
        Decimal("19.00"),
        True,
        Decimal("5.0000"),
        "harian",
        Decimal("8000.00"),
        Decimal("1000.00"),
    ),
    (
        "Tenda",
        "Shelter",
        "unit",
        "Unit",
        Decimal("1.00"),
        True,
        Decimal("0.2000"),
        "sekali",
        Decimal("120.00"),
        Decimal("20.00"),
    ),
    (
        "Selimut",
        "Sandang",
        "unit",
        "Lembar",
        Decimal("1.00"),
        True,
        Decimal("1.0000"),
        "sekali",
        Decimal("800.00"),
        Decimal("100.00"),
    ),
    (
        "Obat Dasar",
        "Kesehatan",
        "paket",
        "Paket",
        Decimal("1.00"),
        True,
        Decimal("0.0200"),
        "harian",
        Decimal("300.00"),
        Decimal("50.00"),
    ),
    (
        "Mie Instan",
        "Makanan Pokok",
        "unit",
        "Dus",
        Decimal("40.00"),
        False,
        None,
        None,
        Decimal("600.00"),
        Decimal("100.00"),
    ),
    (
        "Pakaian Layak Pakai",
        "Sandang",
        "unit",
        None,
        None,
        False,
        None,
        None,
        Decimal("450.00"),
        Decimal("50.00"),
    ),
]

# (nama_donatur, tipe, kontak)
DONATUR_DATA = [
    ("PMI Kota Padang", "instansi", "0810-0000-0001"),
    ("Komunitas Relawan Sumbar", "komunitas", "relawan.sumbar@example.id"),
    ("Budi Santoso", "individu", "0812-0000-0002"),
]

# (nama_posko, alamat, lat, lng, kapasitas_jiwa, jml_pengungsi)
POSKO_DATA = [
    (
        "SDN 12 Padang Barat",
        "Jl. Laksda Adinegoro, Padang Barat, Kota Padang",
        Decimal("-0.9471000"),
        Decimal("100.4172000"),
        500,
        420,
    ),
    (
        "Masjid Raya Sumatera Barat",
        "Jl. Diponegoro, Padang Timur, Kota Padang",
        Decimal("-0.9225000"),
        Decimal("100.3617000"),
        800,
        610,
    ),
    (
        "Lapangan Merdeka Padang",
        "Jl. Merdeka, Padang Barat, Kota Padang",
        Decimal("-0.9485000"),
        Decimal("100.3568000"),
        1000,
        350,
    ),
]

# (nama, email, role, no_hp, posko_name_or_none)
USER_DATA = [
    ("Admin Gudang", "admin@logisiaga.id", "admin", "0812-0000-0001", None),
    (
        "Koordinator Posko",
        "posko@logisiaga.id",
        "posko",
        "0812-0000-0002",
        "SDN 12 Padang Barat",
    ),
    ("Relawan Pengantar", "relawan@logisiaga.id", "relawan", "0812-0000-0003", None),
]


def _seed_kategori(db: Session) -> dict[str, KategoriBarang]:
    result: dict[str, KategoriBarang] = {}
    for nama, deskripsi in KATEGORI_DATA:
        kategori = db.scalar(
            select(KategoriBarang).where(KategoriBarang.nama_kategori == nama)
        )
        if kategori is None:
            kategori = KategoriBarang(
                nama_kategori=nama, deskripsi=deskripsi, is_active=True
            )
            db.add(kategori)
            db.flush()
        result[nama] = kategori
    return result


def _ensure_saldo_awal_ledger(
    db: Session, barang: BarangLogistik, admin_id: int
) -> None:
    if barang.stok_gudang <= 0:
        return
    existing = db.scalar(
        select(LogMutasiStok).where(
            LogMutasiStok.barang_id == barang.id,
            LogMutasiStok.referensi_tipe == "seed",
            LogMutasiStok.referensi_id == barang.id,
        )
    )
    if existing is not None:
        return
    db.add(
        LogMutasiStok(
            barang_id=barang.id,
            tipe="penyesuaian",
            qty=barang.stok_gudang,
            referensi_tipe="seed",
            referensi_id=barang.id,
            catatan="Saldo awal gudang (seed)",
            user_id=admin_id,
        )
    )


def _seed_barang(
    db: Session, kategori_map: dict[str, KategoriBarang], admin_id: int
) -> None:
    for (
        nama_barang,
        nama_kategori,
        satuan_dasar,
        nama_kemasan,
        isi_per_kemasan,
        is_pokok,
        kebutuhan_per_orang,
        jenis_kebutuhan,
        stok_gudang,
        min_stok_alert,
    ) in BARANG_DATA:
        barang = db.scalar(
            select(BarangLogistik).where(BarangLogistik.nama_barang == nama_barang)
        )
        if barang is None:
            barang = BarangLogistik(
                kategori_id=kategori_map[nama_kategori].id,
                nama_barang=nama_barang,
                satuan_dasar=satuan_dasar,
                nama_kemasan=nama_kemasan,
                isi_per_kemasan=isi_per_kemasan,
                is_pokok=is_pokok,
                kebutuhan_per_orang=kebutuhan_per_orang,
                jenis_kebutuhan=jenis_kebutuhan,
                stok_gudang=stok_gudang,
                stok_dalam_perjalanan=Decimal("0.00"),
                min_stok_alert=min_stok_alert,
                is_active=True,
            )
            db.add(barang)
            db.flush()
        _ensure_saldo_awal_ledger(db, barang, admin_id)


def _seed_donatur(db: Session) -> None:
    for nama_donatur, tipe, kontak in DONATUR_DATA:
        donatur = db.scalar(
            select(Donatur).where(Donatur.nama_donatur == nama_donatur)
        )
        if donatur is not None:
            continue
        db.add(
            Donatur(
                nama_donatur=nama_donatur,
                tipe=tipe,
                kontak=kontak,
                is_active=True,
            )
        )


def _seed_posko(db: Session) -> dict[str, Posko]:
    result: dict[str, Posko] = {}
    for (
        nama_posko,
        alamat,
        lat,
        lng,
        kapasitas_jiwa,
        jml_pengungsi,
    ) in POSKO_DATA:
        posko = db.scalar(select(Posko).where(Posko.nama_posko == nama_posko))
        if posko is None:
            posko = Posko(
                nama_posko=nama_posko,
                alamat=alamat,
                lat=lat,
                lng=lng,
                kapasitas_jiwa=kapasitas_jiwa,
                jml_pengungsi=jml_pengungsi,
                is_active=True,
            )
            db.add(posko)
            db.flush()
        result[nama_posko] = posko
    return result


def _seed_users(db: Session, posko_map: dict[str, Posko]) -> dict[str, User]:
    result: dict[str, User] = {}
    for nama, email, role, no_hp, posko_name in USER_DATA:
        user = db.scalar(select(User).where(User.email == email))
        if user is None:
            user = User(
                nama=nama,
                email=email,
                no_hp=no_hp,
                password_hash=hash_password(SEED_PASSWORD),
                role=role,
                posko_id=posko_map[posko_name].id if posko_name else None,
                is_active=True,
            )
            db.add(user)
            db.flush()
        result[email] = user
    return result


def seed() -> None:
    db = SessionLocal()
    try:
        kategori_map = _seed_kategori(db)
        posko_map = _seed_posko(db)
        users_map = _seed_users(db, posko_map)
        admin = users_map["admin@logisiaga.id"]
        _seed_barang(db, kategori_map, admin.id)
        _seed_donatur(db)
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    seed()
    print("Seed selesai: master data Padang & 3 akun role tersedia.")
    print("Akun: admin@logisiaga.id / posko@logisiaga.id / relawan@logisiaga.id")
    print(f"Password default: {SEED_PASSWORD}")
