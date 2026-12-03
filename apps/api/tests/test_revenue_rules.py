from datetime import date, datetime
from decimal import Decimal
from types import SimpleNamespace as Row

import pytest
from app.modules.matching.revenue_rules import propose, channel_evidence


def revenue(id="r", day=1, amount="100", channel="抖音团购", store="s"):
    return Row(id=id, revenue_date=date(2026, 10, day), net_amount=Decimal(amount), channel=channel, store_id=store, is_bank_direct=False)


def bank(id="b", day=2, amount="100", store="s"):
    return Row(id=id, occurred_at=datetime(2026, 10, day), amount=Decimal(amount), store_id=store, direction="income", is_archived=False, special_type=None, direct_posting_type=None, matched_amount=0)


def test_channel_scope_is_required():
    assert not propose([revenue()], [bank()], "抖音团购")["proposals"]


@pytest.mark.parametrize("day,amount,store,expected", [(2,"100","s",1),(3,"100","s",1),(8,"100","s",0),(2,"100.01","s",0),(2,"100","other",0),(1,"100","s",0)])
def test_exact_money_date_and_store(day, amount, store, expected):
    assert len(propose([revenue()], [bank(day=day, amount=amount, store=store)], "抖音团购", bank_ids={"b"})["proposals"]) == expected


def test_two_days_combined_and_occupancy():
    rs=[revenue("a",1,"40","美团团购"),revenue("c",2,"60","美团团购")]
    assert propose(rs,[bank(day=5)],"美团团购",bank_ids={"b"})["proposals"][0]["revenue_record_ids"] == ["a","c"]
    assert not propose(rs,[bank(day=5)],"美团团购",bank_ids={"b"},occupied_record_ids={"a"})["proposals"]
    assert not propose(rs,[bank(day=5)],"美团团购",bank_ids={"b"},occupied_bank_ids={"b"})["proposals"]


def test_conflicting_banks_are_both_left_for_manual_review():
    result=propose([revenue()],[bank("a"),bank("b")],"抖音团购",bank_ids={"a","b"})
    assert not result["proposals"] and result["ambiguous_bank_ids"] == ["a","b"]


def test_conflicting_income_records_are_not_picked_arbitrarily():
    result=propose([revenue("a"),revenue("b")],[bank()],"抖音团购",bank_ids={"b"})
    assert not result["proposals"]


def test_channel_identity_requires_descriptive_evidence_or_unambiguous_history():
    candidate=bank()
    candidate.counterparty_name='北京钱袋宝支付技术有限公司'
    candidate.counterparty_account='masked123'
    candidate.summary='银联入账'
    assert not channel_evidence([candidate], [])
    assert channel_evidence([candidate], [(candidate,'扫码收款')])['b'][0]=='scan'
    assert not channel_evidence([candidate], [(candidate,'扫码收款'),(candidate,'美团团购')])
    candidate.summary='抖音生活服务商家提现'
    assert channel_evidence([candidate], [])['b'][0]=='douyin'
    assert not channel_evidence([candidate], [(candidate,'扫码收款')])
    candidate.summary='银联入账'
    other=Row(**{**vars(candidate),'store_id':'another-store','id':'old'})
    assert not channel_evidence([candidate], [(other,'扫码收款')])


def test_ambiguous_two_day_group_also_blocks_overlapping_single_day_candidate():
    rows=[revenue('a',1,'40','美团团购'),revenue('b',1,'40','美团团购'),revenue('c',2,'60','美团团购')]
    result=propose(rows,[bank('combined',5,'100'),bank('single',5,'60')],'美团团购',bank_ids={'combined','single'})
    assert not result['proposals'] and result['ambiguous_bank_ids']==['combined','single']
