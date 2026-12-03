"""Track approval references on accrual supplements and reversals."""
import sqlalchemy as sa
from alembic import op

revision = "20261203_0051"
down_revision = "20261116_0050"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("accrual_approval_links", sa.Column("entry_id", sa.String(32), nullable=True))
    op.create_foreign_key("fk_accrual_link_entry", "accrual_approval_links", "accrual_entries", ["entry_id"], ["id"])
    op.create_index("ix_accrual_approval_links_entry_id", "accrual_approval_links", ["entry_id"])


def downgrade():
    op.drop_index("ix_accrual_approval_links_entry_id", table_name="accrual_approval_links")
    op.drop_constraint("fk_accrual_link_entry", "accrual_approval_links", type_="foreignkey")
    op.drop_column("accrual_approval_links", "entry_id")
