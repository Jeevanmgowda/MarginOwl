"""answers saved while a quiz is open, time limits, and written answers"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("quizzes", sa.Column("kind", sa.Text(), server_default="multiple_choice", nullable=False))
    op.create_check_constraint(op.f("ck_quizzes_kind"), "quizzes", "kind in ('multiple_choice','written')")
    op.add_column("quizzes", sa.Column("time_limit", sa.Integer(), nullable=True))
    op.alter_column("quiz_questions", "correct_option", nullable=True)
    op.add_column("quiz_questions", sa.Column("answer", sa.Text(), server_default="", nullable=False))
    op.add_column("quiz_questions", sa.Column("rubric", JSONB(), server_default="[]", nullable=False))
    op.add_column("quiz_attempts", sa.Column("started_at", sa.DateTime(timezone=True), nullable=True))
    op.alter_column("quiz_answers", "correct", nullable=True)
    op.add_column("quiz_answers", sa.Column("text", sa.Text(), server_default="", nullable=False))
    op.add_column("quiz_answers", sa.Column("points", JSONB(none_as_null=True), nullable=True))
    op.add_column("quiz_answers", sa.Column("feedback", sa.Text(), server_default="", nullable=False))
    op.create_table(
        "quiz_drafts",
        sa.Column("quiz_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("operation_id", sa.Uuid(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("answers", JSONB(), server_default="[]", nullable=False),
        sa.ForeignKeyConstraint(
            ["quiz_id"], ["quizzes.id"], name=op.f("fk_quiz_drafts_quiz_id_quizzes"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_quiz_drafts_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("quiz_id", name=op.f("pk_quiz_drafts")),
    )
    op.create_index(op.f("ix_quiz_drafts_user_id"), "quiz_drafts", ["user_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE quiz_drafts ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("quiz_drafts")
    # Written quizzes cannot be kept without the columns that hold them.
    op.execute("DELETE FROM quizzes WHERE kind = 'written'")
    for column in ("feedback", "points", "text"):
        op.drop_column("quiz_answers", column)
    op.alter_column("quiz_answers", "correct", nullable=False)
    op.drop_column("quiz_attempts", "started_at")
    for column in ("rubric", "answer"):
        op.drop_column("quiz_questions", column)
    op.alter_column("quiz_questions", "correct_option", nullable=False)
    op.drop_column("quizzes", "time_limit")
    op.drop_constraint(op.f("ck_quizzes_kind"), "quizzes")
    op.drop_column("quizzes", "kind")
