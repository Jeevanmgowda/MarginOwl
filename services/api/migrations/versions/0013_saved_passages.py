"""text from web pages that the student saved without making a card"""

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "saved_passages",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("source_url", sa.Text(), nullable=False),
        sa.Column("source_title", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["subject_id"], ["subjects.id"], name=op.f("fk_saved_passages_subject_id_subjects"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_saved_passages_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_saved_passages")),
    )
    op.create_index(op.f("ix_saved_passages_subject_id"), "saved_passages", ["subject_id"])
    op.create_index(op.f("ix_saved_passages_user_id"), "saved_passages", ["user_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE saved_passages ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("saved_passages")
