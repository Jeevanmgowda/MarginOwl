"""decks, card types and suggested cards"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

KINDS = (
    "kind in ('basic', 'reverse', 'cloze', 'multiple_choice', 'formula', 'code', 'comparison', 'application', "
    "'explanation')"
)


def content_columns() -> list[sa.Column]:
    return [
        sa.Column("deck_id", sa.Uuid(), nullable=True),
        sa.Column("kind", sa.Text(), server_default="basic", nullable=False),
        sa.Column("choices", postgresql.JSONB(), server_default="[]", nullable=False),
    ]


def reference(table: str, column: str, target: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{target}.id"], name=op.f(f"fk_{table}_{column}_{target}"), ondelete=ondelete
    )


def upgrade() -> None:
    now = sa.text("now()")
    op.create_table(
        "decks",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=now, nullable=False),
        reference("decks", "user_id", "profiles", "CASCADE"),
        reference("decks", "subject_id", "subjects", "CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_decks")),
        sa.UniqueConstraint("subject_id", "name", name=op.f("uq_decks_subject_id_name")),
    )
    op.create_index(op.f("ix_decks_user_id"), "decks", ["user_id"])

    for column in content_columns():
        op.add_column("cards", column)
    op.create_foreign_key(op.f("fk_cards_deck_id_decks"), "cards", "decks", ["deck_id"], ["id"], ondelete="SET NULL")
    op.create_index(op.f("ix_cards_deck_id"), "cards", ["deck_id"])
    op.create_check_constraint(op.f("ck_cards_kind"), "cards", KINDS)

    op.create_table(
        "card_suggestions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        *content_columns(),
        sa.Column("front", sa.Text(), nullable=False),
        sa.Column("back", sa.Text(), nullable=False),
        sa.Column("source_resource_id", sa.Uuid(), nullable=True),
        sa.Column("source_title", sa.Text(), server_default="", nullable=False),
        sa.Column("source_page", sa.Integer(), nullable=True),
        sa.Column("source_quote", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("clock_timestamp()"), nullable=False
        ),
        reference("card_suggestions", "user_id", "profiles", "CASCADE"),
        reference("card_suggestions", "subject_id", "subjects", "CASCADE"),
        reference("card_suggestions", "deck_id", "decks", "SET NULL"),
        reference("card_suggestions", "source_resource_id", "resources", "SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_card_suggestions")),
        sa.CheckConstraint(KINDS, name=op.f("ck_card_suggestions_kind")),
    )
    for name in ("user_id", "subject_id", "deck_id", "source_resource_id"):
        op.create_index(op.f(f"ix_card_suggestions_{name}"), "card_suggestions", [name])

    op.add_column("usage_events", sa.Column("kind", sa.Text(), server_default="answer", nullable=False))
    op.add_column("usage_events", sa.Column("card_count", sa.Integer(), server_default="0", nullable=False))
    # No policies on purpose, for the reason given in 0001.
    for table in ("decks", "card_suggestions"):
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_column("usage_events", "card_count")
    op.drop_column("usage_events", "kind")
    op.drop_table("card_suggestions")
    op.drop_constraint(op.f("ck_cards_kind"), "cards")
    for name in ("deck_id", "kind", "choices"):
        op.drop_column("cards", name)
    op.drop_table("decks")
