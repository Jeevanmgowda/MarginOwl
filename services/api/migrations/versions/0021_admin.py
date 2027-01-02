"""pausing AI for everybody or one student"""

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("profiles", sa.Column("ai_blocked", sa.Boolean(), server_default="false", nullable=False))
    op.create_table(
        "ai_controls",
        sa.Column("id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("paused", sa.Boolean(), nullable=False),
        sa.Column("monthly_token_ceiling", sa.BigInteger(), nullable=True),
        sa.CheckConstraint("id = 1", name=op.f("ck_ai_controls_one_row")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ai_controls")),
    )
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE ai_controls ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("ai_controls")
    op.drop_column("profiles", "ai_blocked")
