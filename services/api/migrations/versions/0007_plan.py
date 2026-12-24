"""what a student decided about the topics and days of the study plan"""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "plan_topics",
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("chapter", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("importance", sa.Text(), nullable=False),
        sa.Column("moved_to", sa.Date(), nullable=True),
        sa.Column("done_on", sa.Date(), nullable=True),
        sa.CheckConstraint("importance in ('skip','low','normal','high')", name=op.f("ck_plan_topics_importance")),
        sa.ForeignKeyConstraint(
            ["resource_id"], ["resources.id"], name=op.f("fk_plan_topics_resource_id_resources"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_plan_topics_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("resource_id", "chapter", name=op.f("pk_plan_topics")),
    )
    op.create_index(op.f("ix_plan_topics_user_id"), "plan_topics", ["user_id"])
    op.create_table(
        "plan_days",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("minutes", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_plan_days_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("user_id", "day", name=op.f("pk_plan_days")),
    )
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE plan_topics ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE plan_days ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("plan_days")
    op.drop_table("plan_topics")
