import importlib.util
from copy import deepcopy
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import select
from app.models import SystemUpdateRecord, AuditLog
from app.modules.system_updates.router import serialize

root=Path(__file__).resolve().parents[3]
spec=importlib.util.spec_from_file_location('effort_review',root/'scripts/reviews/apply-system-update-effort.py')
review=importlib.util.module_from_spec(spec);spec.loader.exec_module(review)


def fixture(session):
    rows=[SystemUpdateRecord(date=date(2026,12,26),title=f'记录{i}',category='功能优化',version='v',scopes_json='["网页后台"]',content='原文不丢失',release_status='上线',effort_kind='未记录') for i in range(2)]
    session.add_all(rows);session.commit()
    records=[]
    for row in rows:
        before=serialize(row);after={**before,'effort_hours':'1.25','effort_kind':'人工维护','content':before['content']+'\n核算明细'}
        records.append(dict(id=row.id,title=row.title,before=before,after=after,before_hash=review.digest(before),parts={'分析':'0.25','设计':'0.25','执行':'0.25','验证':'0.50'},hours='1.25',rationale='分项核算'))
    return rows,{'batch':'test-review','method':'综合核算非实测','total_hours':'2.50','records':records}


def test_dry_run_and_atomic_apply_rollback(session):
    rows,plan=fixture(session)
    assert review.apply_review(session,plan,'admin')['verified']==2
    assert rows[0].effort_hours is None
    manifest=review.apply_review(session,plan,'admin',apply=True);session.commit()
    assert all(row.effort_hours==Decimal('1.25') for row in rows)
    assert len(session.scalars(select(AuditLog).where(AuditLog.action=='system_update.effort_review')).all())==2
    review.rollback_review(session,manifest,'admin');session.commit()
    assert all(row.effort_hours is None and row.content=='原文不丢失' for row in rows)


def test_concurrent_change_prevents_any_apply(session):
    rows,plan=fixture(session)
    rows[1].title='用户新改标题';session.commit()
    with pytest.raises(ValueError,match='Concurrent edit'):review.apply_review(session,plan,'admin',apply=True)
    assert rows[0].effort_hours is None
    assert rows[1].title=='用户新改标题'


def test_rollback_refuses_later_user_edit(session):
    rows,plan=fixture(session)
    manifest=review.apply_review(session,plan,'admin',apply=True);session.commit()
    rows[1].content='用户后续编辑';session.commit()
    with pytest.raises(ValueError,match='rollback refused'):review.rollback_review(session,manifest,'admin')
    assert rows[0].effort_hours==Decimal('1.25')
    assert rows[1].content=='用户后续编辑'


@pytest.mark.parametrize('field,value',[('title','不能重写标题'),('category','bug修改'),('source_label','不能改来源')])
def test_unrelated_fields_and_totals_rejected(session,field,value):
    _,plan=fixture(session)
    changed=deepcopy(plan);changed['records'][0]['after'][field]=value
    with pytest.raises(ValueError):review.validate(changed)
    changed=deepcopy(plan);changed['total_hours']='999'
    with pytest.raises(ValueError,match='Total mismatch'):review.validate(changed)
