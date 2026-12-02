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
