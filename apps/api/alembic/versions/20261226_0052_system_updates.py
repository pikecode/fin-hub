"""Administrator update records and one-time historical snapshot."""
import json
from datetime import date, datetime
from pathlib import Path

import sqlalchemy as sa
from alembic import op

revision = '20261226_0052'
down_revision = '20261203_0051'
branch_labels = None
depends_on = None


def upgrade():
    table = op.create_table(
        'system_update_records',
        sa.Column('id', sa.String(32), primary_key=True),
        sa.Column('date', sa.Date(), nullable=False),
        sa.Column('title', sa.String(240), nullable=False),
        sa.Column('category', sa.String(24), nullable=False),
        sa.Column('version', sa.String(200), nullable=False),
        sa.Column('scopes_json', sa.Text(), nullable=False),
        sa.Column('content', sa.Text(), nullable=False),
        sa.Column('release_status', sa.String(200), nullable=False),
        sa.Column('effort_hours', sa.Numeric(10, 2), nullable=True),
        sa.Column('effort_kind', sa.String(24), nullable=False),
        sa.Column('source_key', sa.String(100), unique=True),
        sa.Column('source_label', sa.String(500)),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
    )
    rows = json.loads(Path(__file__).with_name('system_update_history_20261226.json').read_text())
    for row in rows:
        row['date'] = date.fromisoformat(row['date'])
        row['created_at'] = row['updated_at'] = datetime(2026, 12, 26)
    op.bulk_insert(table, rows)


def downgrade():
    op.drop_table('system_update_records')
