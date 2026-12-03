from datetime import date, datetime
from decimal import Decimal
from types import SimpleNamespace as Row

import pytest

from app.modules.matching.revenue_rules import propose, recommend, channel_candidates


def income(day, amount='10', channel='美团团购', rid=None):
    return Row(id=rid or f'{channel}-{day}', store_id='s', channel=channel,
        revenue_date=date(2026,10,day), net_amount=Decimal(amount), is_bank_direct=False)


def bank(day, amount, summary='美团团购', bid='b'):
    return Row(id=bid, store_id='s', occurred_at=datetime(2026,10,day), amount=Decimal(amount),
        direction='income', matched_amount=0, is_archived=False, special_type=None, direct_posting_type=None,
        payment_status='paid', counterparty_name='北京钱袋宝支付技术有限公司', counterparty_account='account', summary=summary)


@pytest.mark.parametrize('days', [1, 2, 3, 7, 15])
def test_meituan_contiguous_period_ends_three_days_before_deposit(days):
    rows=[income(d) for d in range(1,days+1)]
    result=propose(rows,[bank(days+3,str(days*10))],'美团团购',bank_ids={'b'})
    assert result['proposals'][0]['revenue_record_ids']==[r.id for r in rows]


def test_sixteen_days_missing_days_and_occupied_days_are_not_combined():
    rows=[income(d) for d in range(1,17)]
    assert not propose(rows,[bank(19,'160')],'美团团购',bank_ids={'b'})['proposals']
    assert not propose([income(1),income(3)],[bank(6,'20')],'美团团购',bank_ids={'b'})['proposals']
    assert not propose(rows[:7],[bank(10,'70')],'美团团购',bank_ids={'b'},occupied_record_ids={rows[3].id})['proposals']


def test_cross_month_preview_preserves_daily_receipts_and_exact_total():
    rows = [income(30, '0.10', rid='oct30'), income(31, '0.00', rid='oct31'),
            income(1, '0.20', rid='nov01'), income(2, '0.30', rid='nov02')]
    rows[2].revenue_date = date(2026, 11, 1)
    rows[3].revenue_date = date(2026, 11, 2)
    deposit = bank(5, '0.60')
    deposit.occurred_at = datetime(2026, 11, 5)
    proposal = propose(rows, [deposit], '美团团购', bank_ids={'b'})['proposals'][0]
    assert proposal['revenue_dates'] == ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']
    assert proposal['revenue_total'] == proposal['amount'] == '0.60'
    assert [detail['net_amount'] for detail in proposal['revenue_details']] == ['0.10', '0.00', '0.20', '0.30']
    assert [detail['id'] for detail in proposal['revenue_details']] == proposal['revenue_record_ids']


def test_tail_settles_next_day_and_keeps_internal_zero_days():
    rows=[income(1,'20','一键买单（尾款）'),income(2,'0','一键买单（尾款）'),income(3,'30','一键买单（尾款）')]
    result=propose(rows,[bank(4,'50','美团买单')],'一键买单（尾款）',bank_ids={'b'})
    assert result['proposals'][0]['revenue_record_ids']==[r.id for r in rows]
    assert len(propose([income(1,'20','一键买单（尾款）'),income(2,'0','一键买单（尾款）')],
        [bank(3,'20','美团买单')],'一键买单（尾款）',bank_ids={'b'})['proposals'])==1


def test_end_lag_must_still_be_less_than_seven():
    assert propose([income(1)],[bank(7,'10')],'美团团购',bank_ids={'b'},settlement_offsets={6})['proposals']
    with pytest.raises(ValueError):
        propose([income(1)],[bank(8,'10')],'美团团购',bank_ids={'b'},settlement_offsets={7})


def test_shared_provider_checks_all_channels_before_recommending():
    b=bank(5,'100','门店名称')
    history=[(bank(2,'10','自动提现','old1'),'扫码收款'),(bank(3,'20','美团团购','old2'),'美团团购')]
    evidence=channel_candidates([b],history)
    assert evidence['b'][0]=={'scan','meituan_group'}
    scan=income(4,'100','扫码收款')
    assert recommend([scan],[b],'扫码收款',evidence)['proposals']
    group=income(2,'100')
    assert not recommend([scan,group],[b],'扫码收款',evidence)['proposals']
    assert recommend([scan,group],[b],'美团团购',evidence)['ambiguous_bank_ids']==['b']
    assert not channel_candidates([b],[])
    foreign=bank(2,'10','自动提现','foreign');foreign.store_id='else'
    assert not channel_candidates([b],[(foreign,'扫码收款')])
