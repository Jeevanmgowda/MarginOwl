"""how long pages were read"""

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "reading_events",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("page_number", sa.Integer(), nullable=False),
        sa.Column("seconds", sa.Integer(), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_reading_events_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["resource_id"], ["resources.id"], name=op.f("fk_reading_events_resource_id_resources"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_reading_events")),
    )
    op.create_index("ix_reading_events_user_time", "reading_events", ["user_id", "read_at"])
    op.create_index(op.f("ix_reading_events_resource_id"), "reading_events", ["resource_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE reading_events ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("reading_events")
