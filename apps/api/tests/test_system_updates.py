import importlib.util
import json
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import select, text

from app.models import AuditLog, SystemUpdateRecord, User
from app.modules.auth.router import get_current_user
from app.main import app


def payload(**extra):
    return {"date": "2026-12-26", "title": "修复收入推荐", "category": "bug修改",
            "version": "未发布", "scopes": ["网页后台", "服务端"], "content": "已修复并验证",
            "release_status": "开发完成", "effort_hours": "1.25", "effort_kind": "预估", **extra}


def test_crud_and_audit(client, session):
    assert client.get('/api/system-updates').json()['data'] == []
    response = client.post('/api/system-updates', json=payload())
    assert response.status_code == 200, response.text
    row = response.json()['data']
    assert row['effort_hours'] == '1.25'
    id = row['id']
    assert client.patch(f'/api/system-updates/{id}', json=payload(title='核对结果', effort_hours='0')).status_code == 200
    assert client.get('/api/system-updates').json()['data'][0]['title'] == '核对结果'
    assert client.delete(f'/api/system-updates/{id}').status_code == 200
    assert client.get('/api/system-updates').json()['data'] == []
    assert client.patch(f'/api/system-updates/{id}', json=payload()).status_code == 404
    logs = session.scalars(select(AuditLog).where(AuditLog.resource_type == 'system_update')).all()
    assert {log.action for log in logs} == {'system_update.create', 'system_update.update', 'system_update.delete'}
    assert '核对结果' in logs[-1].metadata_json


@pytest.mark.parametrize('change', [dict(effort_hours='-1'), dict(effort_hours='1.111'), dict(effort_hours='NaN'), dict(date='2026-02-30'), dict(title='  '), dict(scopes=[]), dict(category='随便'), dict(effort_hours=None), dict(effort_kind='未记录')])
def test_validation(client, change):
    assert client.post('/api/system-updates', json=payload(**change)).status_code == 422


def test_permissions(anonymous_client):
    assert anonymous_client.get('/api/system-updates').status_code == 401
    for role in ('finance', 'store_manager', 'shareholder'):
        app.dependency_overrides[get_current_user] = lambda: User(id='actor', username='viewer', role=role, status='active')
        assert anonymous_client.get('/api/system-updates').status_code == 403
        assert anonymous_client.post('/api/system-updates', json=payload()).status_code == 403
        assert anonymous_client.patch('/api/system-updates/missing', json=payload()).status_code == 403
        assert anonymous_client.delete('/api/system-updates/missing').status_code == 403
    app.dependency_overrides.pop(get_current_user)


def test_history_snapshot():
    root = Path(__file__).resolve().parents[1]
    rows = json.loads((root/'alembic/versions/system_update_history_20261226.json').read_text())
    assert len(rows) == len({r['source_key'] for r in rows}) == len({r['id'] for r in rows})
    assert len(rows) >= 180
    assert min(row['date'] for row in rows) == '2026-09-13'
    assert all(row['effort_hours'] is None for row in rows if not row['source_label'].startswith('docs/CHANGELOG'))
    for row in rows:
        assert date.fromisoformat(row['date'])
        assert len(row['content']) <= 100000
        assert row['category'] in ('新增功能', '功能优化', 'bug修改')
        assert row['content'] and row['source_label']
        assert '## 维护规则' not in row['content']


def test_migration_import_and_read_never_reseed(client, session):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    path = Path(__file__).resolve().parents[1]/'alembic/versions/20261226_0052_system_updates.py'
    spec = importlib.util.spec_from_file_location('updates_migration', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    session.execute(text('drop table system_update_records'))
    with Operations.context(MigrationContext.configure(session.connection())):
        module.upgrade()
    session.commit()
    rows = client.get('/api/system-updates').json()['data']
    assert len(rows) >= 180
    id = rows[0]['id']
    assert client.patch(f'/api/system-updates/{id}', json=payload(title='人工核对已修改')).status_code == 200
    assert any(r['title'] == '人工核对已修改' for r in client.get('/api/system-updates').json()['data'])
    client.delete(f'/api/system-updates/{id}')
    assert len(client.get('/api/system-updates').json()['data']) == len(rows)-1
    assert session.scalar(select(SystemUpdateRecord).where(SystemUpdateRecord.id == id)) is None
    with Operations.context(MigrationContext.configure(session.connection())):
        module.downgrade()
    session.commit()
