"""exams with both kinds of questions, and past papers"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint(op.f("ck_quizzes_kind"), "quizzes")
    op.create_check_constraint(op.f("ck_quizzes_kind"), "quizzes", "kind in ('multiple_choice','written','mixed')")
    op.create_table(
        "papers",
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("questions", JSONB(), nullable=False),
        sa.Column("left_out", sa.Integer(), nullable=False),
        sa.Column("pages_read", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["resource_id"], ["resources.id"], name=op.f("fk_papers_resource_id_resources"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_papers_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("resource_id", name=op.f("pk_papers")),
    )
    op.create_index(op.f("ix_papers_user_id"), "papers", ["user_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE papers ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("papers")
    # The older version would count their written answers as evidence.
    op.execute("DELETE FROM quizzes WHERE kind = 'mixed'")
    op.drop_constraint(op.f("ck_quizzes_kind"), "quizzes")
    op.create_check_constraint(op.f("ck_quizzes_kind"), "quizzes", "kind in ('multiple_choice','written')")
