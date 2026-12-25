"""browser extension connections, and web pages as the source of a card"""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "extension_sessions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.Text(), nullable=True),
        sa.Column("challenge", sa.Text(), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_extension_sessions_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_extension_sessions")),
        sa.UniqueConstraint("code_hash", name=op.f("uq_extension_sessions_code_hash")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_extension_sessions_token_hash")),
    )
    op.create_index(op.f("ix_extension_sessions_user_id"), "extension_sessions", ["user_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE extension_sessions ENABLE ROW LEVEL SECURITY")
    op.add_column("cards", sa.Column("source_url", sa.Text(), server_default="", nullable=False))


def downgrade() -> None:
    op.drop_column("cards", "source_url")
    op.drop_table("extension_sessions")
