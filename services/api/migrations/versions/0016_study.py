"""Versioned Markdown notes and practice exam settings."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "notes",
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("user_id", sa.Uuid, sa.ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("subject_id", sa.Uuid, sa.ForeignKey("subjects.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("versions", JSONB, nullable=False),
    )
    op.execute("ALTER TABLE notes ENABLE ROW LEVEL SECURITY")
    op.add_column("quizzes", sa.Column("exam", JSONB, nullable=True))
    op.add_column("quiz_drafts", sa.Column("flags", JSONB, nullable=False, server_default="[]"))


def downgrade() -> None:
    op.drop_column("quiz_drafts", "flags")
    op.drop_column("quizzes", "exam")
    op.drop_table("notes")
