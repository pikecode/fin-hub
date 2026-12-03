import pytest
from test_accruals import setup_store, matched_approval


@pytest.mark.parametrize('kind,total', [('supplement','120.00'),('reversal','80.00')])
@pytest.mark.parametrize('scope', ['details','whole'])
def test_child_reference_keeps_unique_root_and_deduplicates_actual(client, session, kind, total, scope):
    base=setup_store(client, session)
    root=client.post('/api/accruals',json={**base,'amount':'100'}).json()['data']['id']
    child_result=client.post('/api/accruals',json={**base,'entry_type':kind,'original_id':root,'amount':'20','request_key':'child'})
    assert child_result.status_code==200,child_result.text
    child=child_result.json()['data']['id']
    approval,item,_,_=matched_approval(session,base['store_id'],total)
    payload=dict(original_id=root,approval_id=approval.id,remark='核对同一业务',request_key='root-link')
    if scope=='details': payload['expense_item_ids']=[item.id]
    first=client.post('/api/accruals/links',json=payload)
    assert first.status_code==200,first.text
    choices=client.get(f'/api/accruals/approval-details/{approval.id}?entry_id={child}').json()['data']
    assert not choices[0]['disabled']
    child_payload={**payload,'entry_id':child,'request_key':'child-link'}
    second=client.post('/api/accruals/links',json=child_payload)
    assert second.status_code==200,second.text
    link=second.json()['data']
    assert link['entry_id']==child and link['original_id']==root
    assert client.post('/api/accruals/links',json=child_payload).json()['data']['id']==link['id']
    assert client.post('/api/accruals/links',json={**child_payload,'entry_id':root}).status_code==409
    assert client.post('/api/accruals/links',json={**child_payload,'request_key':'duplicate'}).status_code==409
    group=client.get(f"/api/accruals/reconciliation?store_id={base['store_id']}").json()['data'][0]
    assert group['status']=='matched' and group['actual_amount']==total and group['detail_count']==1
    # Releasing one reference must not release coverage retained by another row.
    assert client.post(f"/api/accruals/links/{first.json()['data']['id']}/revoke",json={'reason':'仅解除原计提引用'}).status_code==200
    report=client.get(f"/api/store-ledgers/{base['store_id']}/report?period=2026-10")
    assert report.status_code==200,report.text
    assert report.json()['data']['metrics']['expense_amount']=='0.00'
    root2=client.post('/api/accruals',json={**base,'request_key':'root2'}).json()['data']['id']
    assert client.post('/api/accruals/links',json={**payload,'original_id':root2,'request_key':'other-root'}).status_code==409
    assert client.post('/api/accruals/links',json={**payload,'entry_id':root2,'request_key':'wrong-family'}).status_code==409
    choices=client.get(f'/api/accruals/approval-details/{approval.id}?entry_id={root2}').json()['data']
    assert choices[0]['disabled']
    assert client.post(f"/api/accruals/links/{link['id']}/revoke",json={'reason':'解除子项引用'}).status_code==200
    # Linked history remains protected even after revocation.
    deleted=client.request('DELETE',f'/api/accruals/{child}',json={'reason':'删除测试','expected':{key:child_result.json()['data'][key] for key in ('period','category_l1','category_l2','amount','remark')}})
    assert deleted.status_code==409,deleted.text


def test_child_whole_batch_accepts_legacy_root_link_and_replays(client, session):
    from app.models import AccrualApprovalLink
    base=setup_store(client,session)
    root=client.post('/api/accruals',json={**base,'amount':'100'}).json()['data']['id']
    child=client.post('/api/accruals',json={**base,'entry_type':'supplement','original_id':root,'amount':'20','request_key':'child'}).json()['data']['id']
    approval,_,_,_=matched_approval(session,base['store_id'],'120')
    first=client.post('/api/accruals/links',json=dict(original_id=root,approval_id=approval.id,remark='历史原计提',request_key='legacy')).json()['data']
    # Migration leaves existing rows nullable; null still means the original accrual.
    session.get(AccrualApprovalLink,first['id']).entry_id=None
    session.commit()
    payload=dict(original_id=root,entry_id=child,approval_ids=[approval.id],remark='子项整单引用',request_key='batch-child')
    response=client.post('/api/accruals/links/batch',json=payload)
    assert response.status_code==200,response.text
    assert response.json()['data'][0]['entry_id']==child
    assert client.post('/api/accruals/links/batch',json=payload).json()==response.json()
    group=client.get(f"/api/accruals/reconciliation?store_id={base['store_id']}").json()['data'][0]
    assert group['actual_amount']=='120.00' and group['status']=='matched'
