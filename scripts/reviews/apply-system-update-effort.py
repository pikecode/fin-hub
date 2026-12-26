"""Atomic, audited retrospective worklog update. Reads an explicit reviewed plan."""
import argparse
import hashlib
import json
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select
from app.core.database import SessionLocal
from app.models import SystemUpdateRecord, User
from app.modules.audit.service import write_audit_log
from app.modules.system_updates.router import serialize


def digest(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def validate(plan):
    records=plan['records']
    if len(records)!=len({r['id'] for r in records}):
        raise ValueError('Duplicate record id')
    if Decimal(plan['total_hours'])!=sum(Decimal(r['hours']) for r in records):
        raise ValueError('Total mismatch')
    for r in records:
        if digest(r['before'])!=r['before_hash']:
            raise ValueError('Original snapshot hash mismatch')
        hours=Decimal(r['hours'])
        if hours<0 or hours!=sum(Decimal(v) for v in r['parts'].values()):
            raise ValueError('Stage sum mismatch')
        after=r['after']
        if after['effort_kind']!='人工维护' or Decimal(after['effort_hours'])!=hours:
            raise ValueError('Invalid retrospective value')
        for key in r['before']:
            if key not in ('effort_hours','effort_kind','content') and r['before'][key]!=after[key]:
                raise ValueError('Unrelated field changed')


def apply_review(session,plan,actor,*,apply=False):
    validate(plan)
    ids=[r['id'] for r in plan['records']]
    query=select(SystemUpdateRecord).where(SystemUpdateRecord.id.in_(ids)).order_by(SystemUpdateRecord.id)
    if apply:query=query.with_for_update()
    rows={r.id:r for r in session.scalars(query)}
    if set(rows)!=set(ids):raise ValueError('Records missing; no changes applied')
    for item in plan['records']:
        if digest(serialize(rows[item['id']]))!=item['before_hash']:
            raise ValueError(f'Concurrent edit at {item["id"]}; no changes applied')
    if not apply:return {'verified':len(rows),'hours':plan['total_hours']}
    for item in plan['records']:
        row=rows[item['id']]
        row.effort_hours=Decimal(item['after']['effort_hours'])
        row.effort_kind='人工维护'
        row.content=item['after']['content']
    session.flush()
    manifest={'batch':plan['batch'],'records':[]}
    for item in plan['records']:
        after=serialize(rows[item['id']])
        manifest['records'].append({'before':item['before'],'after':after})
        write_audit_log(session,actor=actor,action='system_update.effort_review',resource_type='system_update',resource_id=item['id'],summary=item['title'],metadata={'batch':plan['batch'],'method':plan['method'],'parts':item['parts'],'rationale':item['rationale'],'before':item['before'],'after':after})
    session.flush()
    return manifest


def rollback_review(session,manifest,actor):
    ids=[r['after']['id'] for r in manifest['records']]
    rows={r.id:r for r in session.scalars(select(SystemUpdateRecord).where(SystemUpdateRecord.id.in_(ids)).order_by(SystemUpdateRecord.id).with_for_update())}
    for item in manifest['records']:
        id=item['after']['id']
        if id not in rows or digest(serialize(rows[id]))!=digest(item['after']):
            raise ValueError('Record changed after review; rollback refused')
    for item in manifest['records']:
        row=rows[item['after']['id']]
        row.effort_hours=Decimal(item['before']['effort_hours']) if item['before']['effort_hours'] is not None else None
        row.effort_kind=item['before']['effort_kind'];row.content=item['before']['content']
        write_audit_log(session,actor=actor,action='system_update.effort_rollback',resource_type='system_update',resource_id=row.id,metadata={'batch':manifest['batch'],'review_before':item['after'],'restored':item['before']})
    session.flush()
    return {'restored':len(rows)}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--plan',required=True)
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--rollback',action='store_true')
    parser.add_argument('--output')
    args=parser.parse_args()
    if args.rollback and not args.apply:parser.error('rollback requires explicit --apply')
    data=json.loads(Path(args.plan).read_text())
    with SessionLocal() as session,session.begin():
        admin=session.scalar(select(User).where(User.username=='admin',User.role=='admin',User.status=='active'))
        if admin is None:raise ValueError('Active administrator required')
        result=rollback_review(session,data,admin.username) if args.rollback else apply_review(session,data,admin.username,apply=args.apply)
    if args.output:
        p=Path(args.output);p.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n');p.chmod(0o600)
    print(json.dumps({'mode':'rollback' if args.rollback else 'apply' if args.apply else 'dry-run','count':len(data['records'])},ensure_ascii=False))
