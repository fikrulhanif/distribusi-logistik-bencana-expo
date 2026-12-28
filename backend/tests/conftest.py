import os

os.environ.setdefault(
    "SECRET_KEY", "test-logisiaga-signing-key-32-karakter-aman"
)

from decimal import Decimal

import pymysql
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.core.database import get_db
from app.core.security import hash_password
from app.main import app
from app.models import Base
from app.models.master import (
    BarangLogistik,
    Donatur,
    KategoriBarang,
    Posko,
    User,
)

TEST_DATABASE_URL = os.getenv(
    "TEST_DATABASE_URL",
    "mysql+pymysql://root:@127.0.0.1:3306/db_logisiaga_test?charset=utf8mb4",
)


def _ensure_test_database() -> None:
    url = make_url(TEST_DATABASE_URL)
    db_name = url.database
    if not db_name:
        raise RuntimeError("TEST_DATABASE_URL harus menyertakan nama database")
    conn = pymysql.connect(
        host=url.host or "127.0.0.1",
        port=url.port or 3306,
        user=url.username or "root",
        password=url.password or "",
        charset="utf8mb4",
        autocommit=True,
        connect_timeout=10,
    )
    try:
        with conn.cursor() as cursor:
            cursor.execute(
                f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
                "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
            )
    finally:
        conn.close()


@pytest.fixture(scope="session")
def test_engine():
    _ensure_test_database()
    engine = create_engine(
        TEST_DATABASE_URL,
        isolation_level="READ COMMITTED",
        pool_pre_ping=True,
    )
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    yield engine
    Base.metadata.drop_all(engine)
    engine.dispose()


@pytest.fixture(scope="session", autouse=True)
def test_upload_dir(tmp_path_factory):
    path = tmp_path_factory.mktemp("uploads")
    original = settings.UPLOAD_DIR
    settings.UPLOAD_DIR = str(path)
    yield path
    settings.UPLOAD_DIR = original


@pytest.fixture(autouse=True)
def clean_tables(test_engine, test_upload_dir):
    with test_engine.connect() as conn:
        conn.execute(text("SET FOREIGN_KEY_CHECKS=0"))
        for table in reversed(Base.metadata.sorted_tables):
            conn.execute(table.delete())
        conn.execute(text("SET FOREIGN_KEY_CHECKS=1"))
        conn.commit()
    for child in test_upload_dir.iterdir():
        if child.is_file():
            child.unlink()
    yield


@pytest.fixture
def session_factory(test_engine):
    return sessionmaker(
        bind=test_engine,
        autoflush=False,
        autocommit=False,
        expire_on_commit=False,
    )


@pytest.fixture
def db(session_factory):
    session = session_factory()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def client(session_factory):
    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture
def base_data(db):
    admin = User(
        nama="Admin Test",
        email="admin@test.id",
        password_hash=hash_password("secret"),
        role="admin",
        is_active=True,
    )
    relawan = User(
        nama="Relawan Test",
        email="relawan@test.id",
        password_hash=hash_password("secret"),
        role="relawan",
        is_active=True,
    )
    kategori = KategoriBarang(
        nama_kategori="Makanan Pokok",
        deskripsi="Kategori uji",
        is_active=True,
    )
    posko = Posko(
        nama_posko="Posko Test",
        alamat="Alamat Posko Test",
        lat=Decimal("-0.9471000"),
        lng=Decimal("100.4172000"),
        kapasitas_jiwa=100,
        jml_pengungsi=50,
        is_active=True,
    )
    donatur = Donatur(
        nama_donatur="Donatur Test",
        tipe="individu",
        kontak="0812",
        is_active=True,
    )
    donatur_inactive = Donatur(
        nama_donatur="Donatur Nonaktif",
        tipe="individu",
        is_active=False,
    )
    db.add_all(
        [admin, relawan, kategori, posko, donatur, donatur_inactive]
    )
    db.flush()

    barang1 = BarangLogistik(
        kategori_id=kategori.id,
        nama_barang="Beras",
        satuan_dasar="kg",
        nama_kemasan="Karung",
        isi_per_kemasan=Decimal("25.00"),
        is_pokok=True,
        kebutuhan_per_orang=Decimal("0.4000"),
        jenis_kebutuhan="harian",
        stok_gudang=Decimal("100.00"),
        stok_dalam_perjalanan=Decimal("0.00"),
        min_stok_alert=Decimal("10.00"),
        is_active=True,
    )
    barang2 = BarangLogistik(
        kategori_id=kategori.id,
        nama_barang="Air Bersih",
        satuan_dasar="liter",
        is_pokok=True,
        kebutuhan_per_orang=Decimal("5.0000"),
        jenis_kebutuhan="harian",
        stok_gudang=Decimal("200.00"),
        stok_dalam_perjalanan=Decimal("0.00"),
        min_stok_alert=Decimal("20.00"),
        is_active=True,
    )
    barang_inactive = BarangLogistik(
        kategori_id=kategori.id,
        nama_barang="Barang Nonaktif",
        satuan_dasar="unit",
        is_pokok=False,
        stok_gudang=Decimal("10.00"),
        stok_dalam_perjalanan=Decimal("0.00"),
        min_stok_alert=Decimal("1.00"),
        is_active=False,
    )
    db.add_all([barang1, barang2, barang_inactive])
    db.commit()
    return {
        "admin": admin,
        "relawan": relawan,
        "kategori": kategori,
        "posko": posko,
        "donatur": donatur,
        "donatur_inactive": donatur_inactive,
        "barang1": barang1,
        "barang2": barang2,
        "barang_inactive": barang_inactive,
    }
