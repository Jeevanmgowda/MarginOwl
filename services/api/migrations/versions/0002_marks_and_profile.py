"""highlights, bookmarks and onboarding answers"""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

TEXT_COLUMNS = {
    "language": "en",
    "explanation_style": "standard",
    "university": "",
    "degree": "",
    "study_year": "",
    "study_time": "",
}


def upgrade() -> None:
    for name, default in TEXT_COLUMNS.items():
        op.add_column("profiles", sa.Column(name, sa.Text(), server_default=default, nullable=False))
    op.add_column("profiles", sa.Column("daily_minutes", sa.Integer(), nullable=True))
    op.add_column("profiles", sa.Column("onboarded_at", sa.DateTime(timezone=True), nullable=True))
    # Students who already have subjects do not need a welcome.
    op.execute("UPDATE profiles SET onboarded_at = now() WHERE id IN (SELECT user_id FROM subjects)")

    now = sa.text("now()")
    op.create_table(
        "highlights",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("page_number", sa.Integer(), nullable=False),
        sa.Column("start", sa.Integer(), nullable=False),
        sa.Column("quote", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_highlights_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["resource_id"], ["resources.id"], name=op.f("fk_highlights_resource_id_resources"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_highlights")),
    )
    op.create_index(op.f("ix_highlights_user_id"), "highlights", ["user_id"])
    op.create_index(op.f("ix_highlights_resource_id"), "highlights", ["resource_id"])
    op.create_table(
        "bookmarks",
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("page_number", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_bookmarks_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["resource_id"], ["resources.id"], name=op.f("fk_bookmarks_resource_id_resources"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("resource_id", "page_number", name=op.f("pk_bookmarks")),
    )
    op.create_index(op.f("ix_bookmarks_user_id"), "bookmarks", ["user_id"])
    # No policies on purpose, for the reason given in 0001.
    for table in ("highlights", "bookmarks"):
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("bookmarks")
    op.drop_table("highlights")
    for name in (*TEXT_COLUMNS, "daily_minutes", "onboarded_at"):
        op.drop_column("profiles", name)
