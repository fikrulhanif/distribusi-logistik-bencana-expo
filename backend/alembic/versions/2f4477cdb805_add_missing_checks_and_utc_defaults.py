"""add_missing_checks_and_utc_defaults

Revision ID: 2f4477cdb805
Revises: 31fbb20aa0ef
Create Date: 2026-12-28 01:20:25.150201

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '2f4477cdb805'
down_revision: Union[str, Sequence[str], None] = '31fbb20aa0ef'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

UTC_DEFAULT = sa.text("(UTC_TIMESTAMP())")
LEGACY_DEFAULT = sa.text("now()")

TIMESTAMP_COLUMNS_WITH_CREATED_AND_UPDATED = (
    "users",
    "posko",
    "barang_logistik",
)
TIMESTAMP_COLUMNS_WITH_CREATED_ONLY = (
    "log_mutasi_stok",
    "ai_allocation_logs",
    "ai_ocr_results",
    "ai_photo_checks",
)


def upgrade() -> None:
    """Upgrade schema."""
    # CHECK constraint updates (autogenerate tidak merefleksikan CHECK MySQL).
    op.drop_constraint(
        "ck_detail_pengiriman_qty_diterima_nonneg",
        "detail_pengiriman",
        type_="check",
    )
    op.create_check_constraint(
        "ck_detail_pengiriman_qty_diterima_valid",
        "detail_pengiriman",
        "qty_diterima IS NULL OR (qty_diterima >= 0 AND qty_diterima <= qty_kirim)",
    )

    op.create_check_constraint(
        "ck_log_mutasi_qty_valid",
        "log_mutasi_stok",
        "(tipe = 'penyesuaian' AND qty <> 0) OR (tipe <> 'penyesuaian' AND qty > 0)",
    )
    op.create_check_constraint(
        "ck_barang_isi_kemasan_positif",
        "barang_logistik",
        "isi_per_kemasan IS NULL OR isi_per_kemasan > 0",
    )
    op.create_check_constraint(
        "ck_barang_min_stok_alert_nonneg",
        "barang_logistik",
        "min_stok_alert >= 0",
    )
    op.create_check_constraint(
        "ck_pengiriman_pin_attempts_nonneg",
        "pengiriman",
        "pin_attempts >= 0",
    )
    op.create_check_constraint(
        "ck_users_role_posko",
        "users",
        "(role = 'posko' AND posko_id IS NOT NULL) OR (role <> 'posko' AND posko_id IS NULL)",
    )

    # Server default UTC untuk kolom timestamp.
    for table in TIMESTAMP_COLUMNS_WITH_CREATED_AND_UPDATED:
        for column in ("created_at", "updated_at"):
            op.alter_column(
                table,
                column,
                existing_type=sa.DateTime(),
                existing_nullable=False,
                server_default=UTC_DEFAULT,
            )
    for table in TIMESTAMP_COLUMNS_WITH_CREATED_ONLY:
        op.alter_column(
            table,
            "created_at",
            existing_type=sa.DateTime(),
            existing_nullable=False,
            server_default=UTC_DEFAULT,
        )


def downgrade() -> None:
    """Downgrade schema."""
    for table in TIMESTAMP_COLUMNS_WITH_CREATED_ONLY:
        op.alter_column(
            table,
            "created_at",
            existing_type=sa.DateTime(),
            existing_nullable=False,
            server_default=LEGACY_DEFAULT,
        )
    for table in TIMESTAMP_COLUMNS_WITH_CREATED_AND_UPDATED:
        for column in ("created_at", "updated_at"):
            op.alter_column(
                table,
                column,
                existing_type=sa.DateTime(),
                existing_nullable=False,
                server_default=LEGACY_DEFAULT,
            )

    op.drop_constraint("ck_users_role_posko", "users", type_="check")
    op.drop_constraint("ck_pengiriman_pin_attempts_nonneg", "pengiriman", type_="check")
    op.drop_constraint("ck_barang_min_stok_alert_nonneg", "barang_logistik", type_="check")
    op.drop_constraint("ck_barang_isi_kemasan_positif", "barang_logistik", type_="check")
    op.drop_constraint("ck_log_mutasi_qty_valid", "log_mutasi_stok", type_="check")

    op.drop_constraint(
        "ck_detail_pengiriman_qty_diterima_valid",
        "detail_pengiriman",
        type_="check",
    )
    op.create_check_constraint(
        "ck_detail_pengiriman_qty_diterima_nonneg",
        "detail_pengiriman",
        "qty_diterima IS NULL OR qty_diterima >= 0",
    )
