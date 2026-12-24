"""misconceptions, and the wrong quiz options that hold them"""

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "misconceptions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("concept_id", sa.Uuid(), nullable=False),
        sa.Column("belief", sa.Text(), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("dismissed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_misconceptions_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["concept_id"], ["concepts.id"], name=op.f("fk_misconceptions_concept_id_concepts"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_misconceptions")),
        sa.UniqueConstraint("concept_id", "key", name=op.f("uq_misconceptions_concept_id_key")),
    )
    op.create_index(op.f("ix_misconceptions_user_id"), "misconceptions", ["user_id"])
    op.create_table(
        "quiz_traps",
        sa.Column("question_id", sa.Uuid(), nullable=False),
        sa.Column("option", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("misconception_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["question_id"],
            ["quiz_questions.id"],
            name=op.f("fk_quiz_traps_question_id_quiz_questions"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_quiz_traps_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["misconception_id"],
            ["misconceptions.id"],
            name=op.f("fk_quiz_traps_misconception_id_misconceptions"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("question_id", "option", name=op.f("pk_quiz_traps")),
    )
    op.create_index(op.f("ix_quiz_traps_user_id"), "quiz_traps", ["user_id"])
    op.create_index(op.f("ix_quiz_traps_misconception_id"), "quiz_traps", ["misconception_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE misconceptions ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE quiz_traps ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("quiz_traps")
    op.drop_table("misconceptions")
