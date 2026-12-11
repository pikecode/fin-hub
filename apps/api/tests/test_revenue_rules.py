from datetime import date, datetime
from decimal import Decimal
from types import SimpleNamespace as Row

import pytest
from app.modules.matching.revenue_rules import propose, recommend


def revenue(id="r", day=1, amount="100", channel="抖音团购", store="s"):
    return Row(id=id, revenue_date=date(2026, 10, day), net_amount=Decimal(amount), channel=channel, store_id=store, is_bank_direct=False)


def bank(id="b", day=2, amount="100", store="s"):
    return Row(id=id, occurred_at=datetime(2026, 10, day), amount=Decimal(amount), store_id=store, direction="income", is_archived=False, special_type=None, direct_posting_type=None, matched_amount=0)


def test_counterparty_scope_is_not_required():
    assert propose([revenue()], [bank()], "抖音团购")["proposals"]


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


@pytest.mark.parametrize('day', [2, 3, 4, 5, 6, 7])
def test_single_day_allows_one_to_six_days_without_identity_or_history(day):
    candidate = bank(day=day)
    candidate.counterparty_name = '任意户名'
    candidate.counterparty_account = None
    candidate.summary = '其他平台摘要'
    assert recommend([revenue()], [candidate], '抖音团购')['proposals']


def test_conflict_only_removes_connected_groups():
    rows = [revenue('ambiguous', 1, '100'), revenue('safe', 2, '321')]
    banks = [bank('a', 3, '100'), bank('b', 4, '100'), bank('safe-bank', 5, '321')]
    result = recommend(rows, banks, '抖音团购')
    assert [p['bank_transaction_id'] for p in result['proposals']] == ['safe-bank']
    assert result['ambiguous_bank_ids'] == ['a', 'b']


def test_ambiguous_two_day_group_also_blocks_overlapping_single_day_candidate():
    rows=[revenue('a',1,'40','美团团购'),revenue('b',1,'40','美团团购'),revenue('c',2,'60','美团团购')]
    result=propose(rows,[bank('combined',5,'100'),bank('single',5,'60')],'美团团购',bank_ids={'combined','single'})
    assert not result['proposals'] and result['ambiguous_bank_ids']==['combined','single']
