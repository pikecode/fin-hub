from test_accruals import setup_store,matched_approval


def groups(client,store):
    response=client.get(f'/api/accruals/reconciliation?store_id={store}')
    assert response.status_code==200,response.text
    return response.json()['data']


def test_group_reconciles_adjustments_without_repeating_approval(client,session):
    base=setup_store(client,session)
    root=client.post('/api/accruals',json={**base,'amount':'90'}).json()['data']['id']
    approval,item,_,_=matched_approval(session,base['store_id'],'100')
    assert groups(client,base['store_id'])[0]['status']=='unlinked'
    linked=client.post('/api/accruals/links',json={'original_id':root,'approval_id':approval.id,'expense_item_ids':[item.id],'remark':'核对明细','request_key':'detail'})
    assert linked.status_code==200,linked.text
    row=groups(client,base['store_id'])[0]
    assert row['effective_amount']=='90.00' and row['actual_amount']=='100.00' and row['difference']=='-10.00' and row['status']=='difference'
    result=client.post('/api/accruals',json={**base,'entry_type':'supplement','original_id':root,'amount':'10','request_key':'supplement'})
    assert result.status_code==200,result.text
    row=groups(client,base['store_id'])[0]
    assert row['status']=='matched' and row['difference']=='0.00' and row['detail_count']==1
    root2=client.post('/api/accruals',json={**base,'request_key':'root2'}).json()['data']['id']
    assert client.post('/api/accruals/links',json={'original_id':root2,'approval_id':approval.id,'expense_item_ids':[item.id],'remark':'重复归属','request_key':'duplicate'}).status_code==409
    item.amount=110;session.commit()
    assert next(r for r in groups(client,base['store_id']) if r['original_id']==root)['status']=='needs_review'
