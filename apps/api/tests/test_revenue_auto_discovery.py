from datetime import date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models import BankTransaction, Ledger, RevenueBankMatch, RevenueChannel, RevenueRecord


def setup(client, session):
    store = client.post('/api/stores', json={'name': '自动发现门店'}).json()['data']['id']
    session.add_all([RevenueChannel(name='抖音团购'), RevenueChannel(name='扫码收款')])
    session.add(Ledger(store_id=store, period='2026-10', status='open'))
    session.commit()
    return store


def income(session, store, rid, day, amount, channel='抖音团购'):
    session.add(RevenueRecord(id=rid, store_id=store, ledger_period='2026-10', revenue_date=date(2026,10,day),
        channel=channel, gross_amount=Decimal(amount), net_amount=Decimal(amount), fee_amount=Decimal(0)))


def bank(session, store, bid, day, amount, *, summary='抖音生活服务商家提现', name='银联代付', account=None, month=10, **extra):
    row = BankTransaction(id=bid, store_id=store, ledger_period=f'2026-{month:02d}',
        occurred_at=datetime(2026,month,day,12), direction='income', amount=Decimal(amount),
        counterparty_name=name, counterparty_account=account, summary=summary, **extra)
    session.add(row)
    return row


def body(store, channel='抖音团购', start='2026-10-01', end='2026-10-02'):
    return dict(store_id=store, channel=channel, start_date=start, end_date=end)


def preview(client, payload):
    result = client.post('/api/matches/revenue/auto-preview', json=payload)
    assert result.status_code == 200, result.text
    return result.json()['data']


@pytest.mark.parametrize('history_days', [2, 3])
def test_learned_five_day_douyin_keeps_good_rows_despite_three_unknown_banks(client, session, history_days):
    store = setup(client, session)
    for day in range(1, history_days + 1):
        old = bank(session, store, f'h{day}', day+5, '50')
        session.flush()
        session.add(RevenueBankMatch(bank_transaction_id=old.id, channel='抖音团购',
            revenue_start_date=date(2026,10,day), revenue_end_date=date(2026,10,day),
            amount=50, status='confirmed'))
    income(session, store, 'good', 10, '123')
    income(session, store, 'bad', 11, '456')
    bank(session, store, 'good-bank', 15, '123')
    bank(session, store, 'bad-bank', 16, '455.99')
    for index in range(3):
        bank(session, store, f'unknown{index}', 15, '321', summary='普通转账', name='未知账户')
    session.commit()
    scope = body(store, start='2026-10-10', end='2026-10-11')
    result = preview(client, scope)
    if history_days < 3:
        assert result['proposals'] == []
        return
    assert [p['bank_transaction_id'] for p in result['proposals']] == ['good-bank']
    assert result['unidentified_bank_count'] == 3
    assert result['unrecommended_channel_bank_count'] == 1
    saved = client.post('/api/matches/revenue/auto-confirm', json={**scope,
        'proposals':result['proposals'], 'request_key':'partial-safe-batch'})
    assert saved.status_code == 200, saved.text
    assert len(saved.json()['data']['match_ids']) == 1


def test_scan_descriptor_survives_provider_account_rotation_only_with_confirmed_history(client, session):
    store = setup(client, session)
    for day in (1, 2, 3):
        old = bank(session, store, f'old{day}', day+1, '50',
            name='北京钱袋宝支付技术有限公司', account='old', summary='自动提现+2026-10-01 06:30:00')
        session.flush()
        session.add(RevenueBankMatch(bank_transaction_id=old.id, channel='扫码收款',
            revenue_start_date=date(2026,10,day), revenue_end_date=date(2026,10,day), amount=50,status='confirmed'))
    income(session, store, 'scan', 10, '123', channel='扫码收款')
    bank(session, store, 'rotated', 11, '123', name='北京钱袋宝支付技术有限公司备付',
        account='new', summary='自动提现+2026-10-11 063000')
    session.commit()
    scope=body(store, channel='扫码收款', start='2026-10-10', end='2026-10-10')
    assert [p['bank_transaction_id'] for p in preview(client,scope)['proposals']] == ['rotated']
    # A different confirmed channel for the same descriptor removes the fallback.
    conflicting = bank(session, store, 'conflicting', 5, '80',name='北京钱袋宝支付技术有限公司',
        account='third',summary='自动提现+2026-10-05 06:30:00')
    session.flush()
    session.add(RevenueBankMatch(bank_transaction_id=conflicting.id,channel='美团团购',
        revenue_start_date=date(2026,10,2),revenue_end_date=date(2026,10,2),amount=80,status='confirmed'))
    session.commit()
    assert preview(client,scope)['proposals'] == []


def test_auto_discovers_all_banks_and_confirms_together_without_bank_ids(client, session):
    store = setup(client, session)
    income(session, store, 'r1', 1, '100'); income(session, store, 'r2', 2, '200')
    bank(session, store, 'b1', 2, '100'); bank(session, store, 'b2', 3, '200')
    bank(session, store, 'unrelated', 2, '100', summary='普通转账', name='其他户名')
    bank(session, store, 'other-platform', 2, '100', summary='美团团购-门店ID123')
    bank(session, store, 'unpaid', 2, '100', payment_status='unpaid')
    bank(session, store, 'archived', 2, '100', is_archived=True)
    bank(session, store, 'direct', 2, '100', direct_posting_type='other_income')
    other=client.post('/api/stores',json={'name':'另一个门店'}).json()['data']['id']
    bank(session, other, 'other-store', 2, '100')
    session.commit()
    payload=body(store)
    result=preview(client,payload)
    assert result['channel_scope']=='auto_detected'
    assert {p['bank_transaction_id'] for p in result['proposals']}=={'b1','b2'}
    assert result['proposals'][0]['counterparty_name']=='银联代付'
    assert session.scalar(select(func.count()).select_from(RevenueBankMatch))==0
    confirm={**payload,'proposals':result['proposals'],'request_key':'automatic-batch'}
    saved=client.post('/api/matches/revenue/auto-confirm',json=confirm)
    assert saved.status_code==200,saved.text
    assert len(saved.json()['data']['match_ids'])==2
    assert client.post('/api/matches/revenue/auto-confirm',json=confirm).json()['data']['replayed']
    assert not preview(client,payload)['proposals']


def test_history_is_store_scoped_and_ambiguous_identity_stays_manual(client, session):
    store=setup(client,session)
    income(session,store,'r',4,'100','扫码收款')
    bank(session,store,'candidate',5,'100',name='北京钱袋宝支付技术有限公司',account='masked123',summary='自动提现+2026-10')
    old=bank(session,store,'old',2,'50',month=9,name='北京钱袋宝支付技术有限公司',account='masked123',summary='自动提现+2026-09',matched_amount=50)
    session.flush()
    session.add(RevenueBankMatch(bank_transaction_id=old.id,channel='扫码收款',revenue_start_date=date(2026,9,1),
        revenue_end_date=date(2026,9,1),amount=50,status='confirmed'))
    session.commit()
    payload=body(store,'扫码收款',end='2026-10-04')
    result=preview(client,payload)
    assert len(result['proposals'])==1
    assert '同店钱袋宝账户历史候选' in result['proposals'][0]['channel_reason']
    old2=bank(session,store,'old2',3,'60',month=9,name=old.counterparty_name,account=old.counterparty_account,summary=old.summary,matched_amount=60)
    session.flush()
    session.add(RevenueBankMatch(bank_transaction_id=old2.id,channel='美团团购',revenue_start_date=date(2026,9,2),revenue_end_date=date(2026,9,2),amount=60,status='confirmed'))
    session.add(RevenueChannel(name='美团团购'))
    income(session,store,'competing',2,'100','美团团购')
    session.commit()
    assert not preview(client,payload)['proposals']


def test_cross_month_discovery_and_stale_identity_revalidated(client, session):
    store=setup(client,session)
    income(session,store,'r',31,'100')
    candidate=bank(session,store,'b',1,'100',month=11)
    session.commit()
    payload=body(store,start='2026-10-31',end='2026-10-31')
    rows=preview(client,payload)['proposals']
    assert len(rows)==1 and rows[0]['bank_date']=='2026-11-01'
    candidate.summary='美团团购'
    session.commit()
    saved=client.post('/api/matches/revenue/auto-confirm',json={**payload,'proposals':rows,'request_key':'stale-channel'})
    assert saved.status_code==409,saved.text
    assert session.scalar(select(func.count()).select_from(RevenueBankMatch))==0


def test_duplicate_candidates_are_not_automatically_picked(client, session):
    store=setup(client,session)
    income(session,store,'r',1,'100')
    bank(session,store,'b1',2,'100'); bank(session,store,'b2',2,'100')
    session.commit()
    result=preview(client,body(store))
    assert not result['proposals'] and result['ambiguous_bank_ids']==['b1','b2']


def test_pending_match_is_excluded_even_when_bank_matched_total_is_zero(client, session):
    store=setup(client,session)
    income(session,store,'r',1,'100')
    bank(session,store,'b',2,'100')
    session.flush()
    match=RevenueBankMatch(bank_transaction_id='b',channel='抖音团购',revenue_start_date=date(2026,9,1),revenue_end_date=date(2026,9,1),amount=100,status='candidate')
    session.add(match);session.commit()
    result=preview(client,body(store))
    assert not result['proposals'] and result['scanned_bank_count']==0
    match.status='rejected';session.commit()
    assert len(preview(client,body(store))['proposals'])==1


def test_fifteen_day_settlement_can_be_confirmed_atomically(client, session):
    store=setup(client,session)
    session.add(RevenueChannel(name='美团团购'))
    for day in range(1,16):
        income(session,store,'r'+str(day),day,'10','美团团购')
    bank(session,store,'long',18,'150',summary='美团团购')
    session.commit()
    payload=body(store,'美团团购',end='2026-10-15')
    result=preview(client,payload)
    assert len(result['proposals'])==1 and len(result['proposals'][0]['revenue_record_ids'])==15
    response=client.post('/api/matches/revenue/auto-confirm',json={**payload,'proposals':result['proposals'],'request_key':'fifteen-days'})
    assert response.status_code==200,response.text
    match=session.get(RevenueBankMatch,response.json()['data']['match_ids'][0])
    assert match.revenue_start_date==date(2026,10,1) and match.revenue_end_date==date(2026,10,15)
    assert not preview(client,payload)['proposals']


def test_channel_with_no_store_income_has_explicit_zero_record_count(client, session):
    store=setup(client,session)
    session.add(RevenueChannel(name='美团点评买单'));session.commit()
    result=preview(client,body(store,'美团点评买单'))
    assert result['record_count']==0 and result['available_record_count']==0 and not result['proposals']
