"""Student definitions for the knowledge map."""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("concepts", sa.Column("definition", sa.Text(), nullable=False, server_default=""))


def downgrade() -> None:
    op.drop_column("concepts", "definition")
