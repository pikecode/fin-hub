import pytest
from datetime import date
from decimal import Decimal
from app.models import RevenueChannel, RevenueRecord


def test_preview_is_read_only_and_store_scoped(client, session):
    store=client.post('/api/stores',json={'name':'收入预览门店'}).json()['data']['id']
    session.add(RevenueChannel(name='抖音团购'))
    session.add(RevenueRecord(store_id=store,ledger_period='2026-10',revenue_date=date(2026,10,1),channel='抖音团购',gross_amount=Decimal('105'),net_amount=Decimal('100'),fee_amount=Decimal('5')))
    session.commit()
    bank=client.post('/api/bank-transactions',json={'store_id':store,'ledger_period':'2026-10','occurred_at':'2026-10-02T12:00:00','direction':'income','amount':'100','counterparty_name':'渠道结算'}).json()['data']
    body={'store_id':store,'channel':'抖音团购','start_date':'2026-10-01','end_date':'2026-10-01','bank_transaction_ids':[bank['id']]}
    result=client.post('/api/matches/revenue/auto-preview',json=body)
    assert result.status_code==200,result.text
    assert len(result.json()['data']['proposals'])==1
    from sqlalchemy import func,select
    from app.models import RevenueBankMatch
    assert session.scalar(select(func.count()).select_from(RevenueBankMatch))==0
    other=client.post('/api/stores',json={'name':'其他门店'}).json()['data']['id']
    assert client.post('/api/matches/revenue/auto-preview',json={**body,'store_id':other}).status_code==409
    assert client.post('/api/matches/revenue/auto-preview',json={**body,'bank_transaction_ids':[bank['id'],bank['id']]}).status_code==422
    confirm={**body,'request_key':'test-rules-confirm','proposals':result.json()['data']['proposals']}
    saved=client.post('/api/matches/revenue/auto-confirm',json=confirm)
    assert saved.status_code==200,saved.text
    assert session.scalar(select(func.count()).select_from(RevenueBankMatch))==1
    replay=client.post('/api/matches/revenue/auto-confirm',json=confirm)
    assert replay.status_code==200 and replay.json()['data']['replayed']
    assert session.scalar(select(func.count()).select_from(RevenueBankMatch))==1
    assert client.post('/api/matches/revenue/auto-confirm',json={**confirm,'request_key':'other-key'}).status_code==409
    assert client.post('/api/matches/revenue/auto-confirm',json={**confirm,'channel':'扫码收款'}).status_code==409


@pytest.mark.parametrize('failure_mode', ['closed', 'after_write', 'changed_amount', 'server_error'])
def test_auto_confirm_keeps_safe_group_and_reports_only_failed_group(client, session, monkeypatch, failure_mode):
    from datetime import datetime
    from sqlalchemy import select,func
    from app.models import BankTransaction,Ledger,RevenueBankMatch
    store=client.post('/api/stores',json={'name':'整批事务门店'}).json()['data']['id']
    session.add(RevenueChannel(name='抖音团购'))
    for rid,day,amount in [('r1',1,'100'),('r2',31,'200')]:
        session.add(RevenueRecord(id=rid,store_id=store,ledger_period='2026-10',revenue_date=date(2026,10,day),channel='抖音团购',gross_amount=Decimal(amount),net_amount=Decimal(amount),fee_amount=Decimal(0)))
    for bid,month,day,amount in [('a',10,2,'100'),('z',11,1,'200')]:
        session.add(BankTransaction(id=bid,store_id=store,ledger_period=f'2026-{month:02d}',occurred_at=datetime(2026,month,day),direction='income',amount=Decimal(amount),payment_status='paid',counterparty_name='渠道结算'))
    session.add_all([Ledger(store_id=store,period='2026-10',status='open'),Ledger(store_id=store,period='2026-11',status='open')]);session.commit()
    body={'store_id':store,'channel':'抖音团购','start_date':'2026-10-01','end_date':'2026-10-31','bank_transaction_ids':['a','z']}
    rows=client.post('/api/matches/revenue/auto-preview',json=body).json()['data']['proposals']
    assert len(rows)==2
    if failure_mode == 'closed':
        ledger=session.scalar(select(Ledger).where(Ledger.store_id==store,Ledger.period=='2026-11'))
        ledger.status='closed';session.commit()
    elif failure_mode == 'changed_amount':
        session.get(BankTransaction,'z').amount=Decimal('200.01');session.commit()
    else:
        from fastapi import HTTPException
        from app.modules.matching import router as matching
        original=matching.apply_revenue_match_batch
        def fail_after_write(payload,*args,**kwargs):
            result=original(payload,*args,**kwargs)
            if payload.bank_transaction_id=='z':
                if failure_mode=='server_error':
                    raise RuntimeError('模拟系统异常')
                raise HTTPException(409,'模拟单笔写入后校验失败')
            return result
        monkeypatch.setattr(matching,'apply_revenue_match_batch',fail_after_write)
    payload={**body,'request_key':'partial-batch','proposals':rows}
    if failure_mode=='server_error':
        with pytest.raises(RuntimeError,match='模拟系统异常'):
            client.post('/api/matches/revenue/auto-confirm',json=payload)
        assert session.scalar(select(func.count()).select_from(RevenueBankMatch))==0
        session.expire_all()
        assert session.get(BankTransaction,'a').matched_amount==0
        assert session.get(BankTransaction,'z').matched_amount==0
        return
    result=client.post('/api/matches/revenue/auto-confirm',json=payload)
    assert result.status_code==200,result.text
    data=result.json()['data']
    assert data['confirmed_bank_ids']==['a']
    assert [item['bank_transaction_id'] for item in data['skipped']]==['z']
    assert session.scalar(select(func.count()).select_from(RevenueBankMatch))==1
    session.expire_all()
    assert session.get(BankTransaction,'a').matched_amount==100
    assert session.get(BankTransaction,'z').matched_amount==0
    replay=client.post('/api/matches/revenue/auto-confirm',json=payload)
    assert replay.status_code==200 and replay.json()['data']['replayed']
    assert replay.json()['data']['skipped']==data['skipped']
    assert session.scalar(select(func.count()).select_from(RevenueBankMatch))==1
