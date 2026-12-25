"""hints on cards, reviews that used one, and the recall a student aims for"""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("cards", "card_suggestions"):
        op.add_column(table, sa.Column("hint", sa.Text(), server_default="", nullable=False))
    op.add_column("review_events", sa.Column("hint_used", sa.Boolean(), server_default="false", nullable=False))
    op.add_column("profiles", sa.Column("recall_target", sa.Float(), server_default="0.9", nullable=False))


def downgrade() -> None:
    op.drop_column("profiles", "recall_target")
    op.drop_column("review_events", "hint_used")
    for table in ("card_suggestions", "cards"):
        op.drop_column(table, "hint")
