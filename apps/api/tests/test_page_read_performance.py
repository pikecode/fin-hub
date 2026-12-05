from datetime import date, datetime

from sqlalchemy import event
from test_partial_approvals import salary_fixture, match_bank

from app.models import BankTransaction, RevenueBankMatch, RevenueBankMatchRecord, RevenueRecord
from app.modules.approvals.status import approval_expense_stats_map


def test_stats_do_not_load_large_snapshots_or_lazy_read(client, session):
    store, approval, items, banks = salary_fixture(client, session, lines=True)
    match_bank(client, items[0], banks[0])
    session.expunge_all()
    queries = []
    engine = session.get_bind()
    def count(*args): queries.append(args[2])
    event.listen(engine, "before_cursor_execute", count)
    try:
        stats = approval_expense_stats_map(session, [approval.id])[approval.id]
    finally:
        event.remove(engine, "before_cursor_execute", count)
    assert stats["total_expense_amount"] == 60000
    assert len(queries) == 2
    assert "source_snapshot_json" not in queries[0]
    assert "user_edited_fields_json" not in queries[0]


def test_revenue_date_filter_keeps_cross_month_payments_and_explicit_links(client, session):
    store = client.post("/api/stores", json={"name": "收入范围测试"}).json()["data"]["id"]
    matches = []
    for start, end in [(date(2026, 11, 30), date(2026, 12, 2)),
                       (date(2026, 10, 1), date(2026, 10, 2)),
                       (date(2026, 9, 1), date(2026, 9, 1))]:
        bank = BankTransaction(store_id=store, ledger_period="2026-12",
            occurred_at=datetime(2026, 12, 5), direction="income", amount=100)
        session.add(bank); session.flush()
        match = RevenueBankMatch(bank_transaction_id=bank.id, channel="扫码收款",
            revenue_start_date=start, revenue_end_date=end, amount=100, status="confirmed")
        session.add(match); session.flush(); matches.append(match)
    record = RevenueRecord(store_id=store, ledger_period="2026-11", revenue_date=date(2026, 11, 15),
        channel="扫码收款", gross_amount=100, net_amount=100)
    session.add(record); session.flush()
    session.add(RevenueBankMatchRecord(revenue_bank_match_id=matches[2].id, revenue_record_id=record.id))
    session.commit()
    url = f"/api/matches/revenue?store_id={store}&revenue_start=2026-11-01&revenue_end=2026-11-30"
    response = client.get(url)
    assert response.status_code == 200
    assert {row["id"] for row in response.json()["data"]["items"]} == {matches[0].id, matches[2].id}
    assert client.get(f"/api/matches/revenue?store_id={store}").json()["data"]["total"] == 3
    assert client.get(url + "&page_size=1&page=2").json()["data"]["total"] == 2
    assert client.get(f"/api/matches/revenue?store_id={store}&revenue_start=2026-12-01&revenue_end=2026-11-01").status_code == 422
