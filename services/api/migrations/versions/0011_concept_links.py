"""names that belong to another concept now, and concepts that need another one first"""

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("concepts", sa.Column("merged_into_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_concepts_merged_into_id_concepts"),
        "concepts",
        "concepts",
        ["merged_into_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_index(op.f("ix_concepts_merged_into_id"), "concepts", ["merged_into_id"])
    op.create_table(
        "concept_needs",
        sa.Column("concept_id", sa.Uuid(), nullable=False),
        sa.Column("needs_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["concept_id"], ["concepts.id"], name=op.f("fk_concept_needs_concept_id_concepts"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["needs_id"], ["concepts.id"], name=op.f("fk_concept_needs_needs_id_concepts"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_concept_needs_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("concept_id", "needs_id", name=op.f("pk_concept_needs")),
    )
    op.create_index(op.f("ix_concept_needs_needs_id"), "concept_needs", ["needs_id"])
    op.create_index(op.f("ix_concept_needs_user_id"), "concept_needs", ["user_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE concept_needs ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("concept_needs")
    op.execute("DELETE FROM concepts WHERE merged_into_id IS NOT NULL")
    op.drop_index(op.f("ix_concepts_merged_into_id"), "concepts")
    op.drop_constraint(op.f("fk_concepts_merged_into_id_concepts"), "concepts")
    op.drop_column("concepts", "merged_into_id")
