"""verses.source: which edition a verse's text came from (prototype-bolls, bsi-..., sample).

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-10
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("verses", sa.Column("source", sa.String(length=64), nullable=True))
    op.create_index(op.f("ix_verses_source"), "verses", ["source"])


def downgrade() -> None:
    op.drop_index(op.f("ix_verses_source"), table_name="verses")
    op.drop_column("verses", "source")
