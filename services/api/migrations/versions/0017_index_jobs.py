"""which documents still have to be copied to, or removed from, the optional second search index"""

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SEQUENCE index_jobs_generation")
    op.create_table(
        "index_jobs",
        # No foreign key on purpose: the job has to outlive the document, or nobody would remove its vectors.
        sa.Column("resource_id", sa.Uuid(), nullable=False),
        sa.Column("generation", sa.BigInteger(), nullable=False),
        sa.Column("done_generation", sa.BigInteger(), nullable=True),
        sa.Column("collection", sa.Text(), nullable=True),
        sa.Column("sent", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("next_try_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("lease", sa.Uuid(), nullable=True),
        sa.Column("lease_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("purged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("changed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("resource_id", name=op.f("pk_index_jobs")),
    )
    op.create_index(op.f("ix_index_jobs_next_try_at"), "index_jobs", ["next_try_at"])
    # No policies on purpose, for the reason given in 0001.
    op.execute("ALTER TABLE index_jobs ENABLE ROW LEVEL SECURITY")
    # In the database, so that no way of changing or deleting text can forget it, cascades included.
    op.execute("""
        CREATE FUNCTION index_jobs_changed() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            INSERT INTO index_jobs (resource_id, generation)
            SELECT r.id, nextval('index_jobs_generation')
            FROM (SELECT DISTINCT resource_id FROM changed) c JOIN resources r ON r.id = c.resource_id
            ON CONFLICT (resource_id) DO UPDATE
            SET generation = excluded.generation, attempts = 0, next_try_at = now(), changed_at = now();
            RETURN NULL;
        END $$
    """)
    for what, rows in (("INSERT", "NEW"), ("UPDATE", "NEW"), ("DELETE", "OLD")):
        op.execute(f"""
            CREATE TRIGGER index_jobs_{what.lower()} AFTER {what} ON resource_chunks
            REFERENCING {rows} TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION index_jobs_changed()
        """)
    op.execute("""
        CREATE FUNCTION index_jobs_gone() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            -- Nothing ever left this database, so there is nothing to remove elsewhere and no id to keep.
            DELETE FROM index_jobs j USING gone g WHERE j.resource_id = g.id AND NOT j.sent;
            UPDATE index_jobs j
            SET generation = nextval('index_jobs_generation'), attempts = 0, next_try_at = now(), changed_at = now()
            FROM gone g WHERE j.resource_id = g.id;
            RETURN NULL;
        END $$
    """)
    op.execute("""
        CREATE TRIGGER index_jobs_gone AFTER DELETE ON resources
        REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION index_jobs_gone()
    """)
    op.execute("""
        INSERT INTO index_jobs (resource_id, generation)
        SELECT resource_id, nextval('index_jobs_generation')
        FROM (SELECT DISTINCT resource_id FROM resource_chunks) c
    """)


def downgrade() -> None:
    op.execute("DROP TRIGGER index_jobs_gone ON resources")
    for what in ("insert", "update", "delete"):
        op.execute(f"DROP TRIGGER index_jobs_{what} ON resource_chunks")
    op.execute("DROP FUNCTION index_jobs_gone()")
    op.execute("DROP FUNCTION index_jobs_changed()")
    op.drop_table("index_jobs")
    op.execute("DROP SEQUENCE index_jobs_generation")
