"""flashcards that hide parts of a picture"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None

KINDS = "'basic', 'reverse', 'cloze', 'multiple_choice', 'formula', 'code', 'comparison', 'application', 'explanation'"


def upgrade() -> None:
    op.create_table(
        "card_images",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"], ["profiles.id"], name=op.f("fk_card_images_user_id_profiles"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["subject_id"], ["subjects.id"], name=op.f("fk_card_images_subject_id_subjects"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_card_images")),
    )
    op.create_index(op.f("ix_card_images_user_id"), "card_images", ["user_id"])
    op.create_index(op.f("ix_card_images_subject_id"), "card_images", ["subject_id"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE card_images ENABLE ROW LEVEL SECURITY")
    op.add_column("cards", sa.Column("image_id", sa.Uuid(), nullable=True))
    op.add_column("cards", sa.Column("picture", JSONB(none_as_null=True), nullable=True))
    op.create_foreign_key(
        op.f("fk_cards_image_id_card_images"), "cards", "card_images", ["image_id"], ["id"], ondelete="CASCADE"
    )
    op.create_index(op.f("ix_cards_image_id"), "cards", ["image_id"])
    op.drop_constraint(op.f("ck_cards_kind"), "cards")
    op.create_check_constraint(op.f("ck_cards_kind"), "cards", f"kind in ({KINDS}, 'image')")


def downgrade() -> None:
    # Cards without their picture ask nothing.
    op.execute("DELETE FROM cards WHERE kind = 'image'")
    op.drop_constraint(op.f("ck_cards_kind"), "cards")
    op.create_check_constraint(op.f("ck_cards_kind"), "cards", f"kind in ({KINDS})")
    op.drop_column("cards", "picture")
    op.drop_column("cards", "image_id")
    op.drop_table("card_images")
