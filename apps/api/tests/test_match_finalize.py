from fastapi import HTTPException
from sqlalchemy import func, select
from test_partial_approvals import salary_fixture

from app.models import ExpenseBankMatch, ExpenseItem


def payload(items, banks):
    return dict(expense_item_id=items[0].id, bank_transaction_id=banks[0].id,
        amount=str(banks[0].amount), accounting_period="2026-09",
        category_l1="人力成本", category_l2="职工薪酬",
        detail_categories=[dict(expense_item_id=items[1].id,
            category_l1="人力成本", category_l2="职工薪酬")])


def test_finalize_saves_confirmed_match_and_all_categories_together(client, session):
    _, _, items, banks = salary_fixture(client, session, lines=True)
    result = client.post('/api/matches/finalize', json=payload(items, banks))
    assert result.status_code == 201, result.text
    assert result.json()['data']['status'] == 'confirmed'
    assert session.scalar(select(func.count()).select_from(ExpenseBankMatch)) == 1


def test_confirm_failure_rolls_back_candidate_categories_and_preserves_retry(client, session, monkeypatch):
    from app.modules.matching import accounting
    _, _, items, banks = salary_fixture(client, session, lines=True)
    items[1].category_l1 = None
    items[1].category_l2 = None
    session.commit()
    original = accounting.apply_plan
    def fail(*args, **kwargs):
        raise HTTPException(409, '模拟确认阶段校验失败')
    monkeypatch.setattr(accounting, 'apply_plan', fail)
    result = client.post('/api/matches/finalize', json=payload(items, banks))
    assert result.status_code == 409
    session.expire_all()
    assert session.scalar(select(func.count()).select_from(ExpenseBankMatch)) == 0
    assert session.get(ExpenseItem, items[1].id).category_l1 is None
    monkeypatch.setattr(accounting, 'apply_plan', original)
    retry = client.post('/api/matches/finalize', json=payload(items, banks))
    assert retry.status_code == 201, retry.text
    assert retry.json()['data']['status'] == 'confirmed'


def test_other_approval_detail_rejected_without_leaving_candidate(client, session):
    _, _, items, banks = salary_fixture(client, session, lines=True)
    data = payload(items, banks)
    data['detail_categories'][0]['expense_item_id'] = 'missing-expense'
    assert client.post('/api/matches/finalize', json=data).status_code == 404
    assert session.scalar(select(func.count()).select_from(ExpenseBankMatch)) == 0

    other = ExpenseItem(store_id=items[0].store_id, ledger_period='2026-09',
        amount=100, description='其他业务费用', expense_date=items[0].expense_date,
        source='manual')
    session.add(other)
    session.commit()
    data['detail_categories'][0]['expense_item_id'] = other.id
    assert client.post('/api/matches/finalize', json=data).status_code == 409
    assert session.scalar(select(func.count()).select_from(ExpenseBankMatch)) == 0


def test_bank_amount_validation_failure_leaves_no_new_candidate(client, session):
    _, _, items, banks = salary_fixture(client, session, lines=True)
    data = payload(items, banks)
    data['amount'] = str(banks[0].amount + 1)
    result = client.post('/api/matches/finalize', json=data)
    assert result.status_code == 409, result.text
    assert session.scalar(select(func.count()).select_from(ExpenseBankMatch)) == 0
