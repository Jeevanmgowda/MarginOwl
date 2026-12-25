"""study minutes that repeat every week"""

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "plan_weekdays",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("weekday", sa.Integer(), nullable=False),
        sa.Column("minutes", sa.Integer(), nullable=False),
        sa.CheckConstraint("weekday between 0 and 6", name=op.f("ck_plan_weekdays_weekday")),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_plan_weekdays_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("user_id", "weekday", name=op.f("pk_plan_weekdays")),
    )
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE plan_weekdays ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("plan_weekdays")
