"""add_laporan_bencana

Revision ID: a7c4e9f2b103
Revises: 2f4477cdb805
Create Date: 2027-01-02 14:05:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "a7c4e9f2b103"
down_revision: Union[str, Sequence[str], None] = "2f4477cdb805"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

UTC_DEFAULT = sa.text("(UTC_TIMESTAMP())")


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "laporan_bencana",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("client_request_id", sa.String(length=64), nullable=False),
        sa.Column("request_hash", sa.CHAR(length=64), nullable=False),
        sa.Column("kode_laporan", sa.String(length=30), nullable=True),
        sa.Column(
            "jenis_bencana",
            sa.Enum(
                "banjir",
                "gempa",
                "longsor",
                "kebakaran",
                "angin_kencang",
                "lainnya",
                name="jenis_bencana_enum",
            ),
            nullable=False,
        ),
        sa.Column(
            "tingkat_urgensi",
            sa.Enum(
                "kritis",
                "tinggi",
                "sedang",
                "rendah",
                name="tingkat_urgensi_enum",
            ),
            server_default="sedang",
            nullable=False,
        ),
        sa.Column("deskripsi", sa.Text(), nullable=False),
        sa.Column("alamat", sa.Text(), nullable=False),
        sa.Column("lat", sa.Numeric(precision=10, scale=7), nullable=False),
        sa.Column("lng", sa.Numeric(precision=10, scale=7), nullable=False),
        sa.Column(
            "estimasi_terdampak",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("nama_pelapor", sa.String(length=100), nullable=False),
        sa.Column("no_hp_pelapor", sa.String(length=20), nullable=False),
        sa.Column("foto_kejadian", sa.String(length=255), nullable=True),
        sa.Column(
            "status",
            sa.Enum(
                "menunggu",
                "diproses",
                "selesai",
                "ditolak",
                name="status_laporan_bencana_enum",
            ),
            server_default="menunggu",
            nullable=False,
        ),
        sa.Column("posko_id", sa.BigInteger(), nullable=True),
        sa.Column("ditinjau_oleh", sa.BigInteger(), nullable=True),
        sa.Column("ditinjau_at", sa.DateTime(), nullable=True),
        sa.Column("alasan_tolak", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(),
            server_default=UTC_DEFAULT,
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(),
            server_default=UTC_DEFAULT,
            nullable=False,
        ),
        sa.CheckConstraint(
            "lat >= -90 AND lat <= 90",
            name="ck_laporan_bencana_lat",
        ),
        sa.CheckConstraint(
            "lng >= -180 AND lng <= 180",
            name="ck_laporan_bencana_lng",
        ),
        sa.CheckConstraint(
            "estimasi_terdampak >= 0",
            name="ck_laporan_bencana_estimasi_nonneg",
        ),
        sa.ForeignKeyConstraint(["ditinjau_oleh"], ["users.id"]),
        sa.ForeignKeyConstraint(["posko_id"], ["posko.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("client_request_id"),
        sa.UniqueConstraint("kode_laporan"),
    )
    op.create_index(
        "ix_laporan_bencana_status_created",
        "laporan_bencana",
        ["status", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_laporan_bencana_posko_id",
        "laporan_bencana",
        ["posko_id"],
        unique=False,
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index("ix_laporan_bencana_posko_id", table_name="laporan_bencana")
    op.drop_index(
        "ix_laporan_bencana_status_created", table_name="laporan_bencana"
    )
    op.drop_table("laporan_bencana")
