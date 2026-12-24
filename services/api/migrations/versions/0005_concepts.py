"""concepts with stable ids, and the concept each quiz question tests"""

import uuid

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    concepts = op.create_table(
        "concepts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_concepts_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["subject_id"], ["subjects.id"], name=op.f("fk_concepts_subject_id_subjects"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_concepts")),
        sa.UniqueConstraint("subject_id", "key", name=op.f("uq_concepts_subject_id_key")),
    )
    op.create_index(op.f("ix_concepts_user_id"), "concepts", ["user_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE concepts ENABLE ROW LEVEL SECURITY")
    op.add_column("quiz_questions", sa.Column("concept_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_quiz_questions_concept_id_concepts"),
        "quiz_questions",
        "concepts",
        ["concept_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_quiz_questions_concept_id"), "quiz_questions", ["concept_id"])

    # Questions written before this migration get a concept from the name stored with them.
    db = op.get_bind()
    rows = db.execute(
        sa.text(
            "SELECT q.id, q.user_id, z.subject_id, q.concept FROM quiz_questions q "
            "JOIN quizzes z ON z.id = q.quiz_id WHERE q.concept <> '' ORDER BY z.created_at, q.position"
        )
    ).all()
    ids: dict[tuple[uuid.UUID, str], uuid.UUID] = {}
    for question_id, user_id, subject_id, name in rows:
        key = " ".join(name.casefold().split())
        if not key:
            continue
        if (subject_id, key) not in ids:
            ids[subject_id, key] = uuid.uuid4()
            row = {"id": ids[subject_id, key], "user_id": user_id, "subject_id": subject_id}
            db.execute(concepts.insert().values(**row, name=" ".join(name.split()), key=key))
        db.execute(
            sa.text("UPDATE quiz_questions SET concept_id = :concept WHERE id = :id"),
            {"concept": ids[subject_id, key], "id": question_id},
        )


def downgrade() -> None:
    op.drop_column("quiz_questions", "concept_id")
    op.drop_table("concepts")
