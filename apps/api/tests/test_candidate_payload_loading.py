import json
from datetime import date

from sqlalchemy import event
from test_partial_approvals import salary_fixture

from app.models import ApprovalInstance, ExpenseItem, TemplateFieldMapping


def test_compact_candidates_rank_before_loading_original_forms(client, session):
    store, first, _, banks = salary_fixture(client, session)
    template_id = first.template_id
    for i in range(12):
        approval = ApprovalInstance(
            template_id=template_id, dingtalk_instance_id=f"rank-{i}",
            store_id=store, approval_no=f"rank-{i}", approval_status="agree",
            raw_payload=json.dumps({"title": f"original-{i}", "large": "x" * 10000}))
        session.add(approval)
        session.flush()
        session.add(ExpenseItem(store_id=store, ledger_period="2026-09", source="dingtalk",
            source_document_id=f"rank-{i}", approval_instance_id=approval.id,
            description="rank fixture", amount=20000, expense_date=date(2026, 9, 30)))
    session.commit()
    session.expire_all()
    queries = []
    engine = session.get_bind()

    def count(conn, cursor, statement, parameters, context, many):
        if statement.lstrip().upper().startswith("SELECT") and "approval_instances.raw_payload" in statement:
            queries.append(statement)

    params = {"store_id": store, "bank_transaction_id": banks[0].id, "page_size": 1}
    event.listen(engine, "before_cursor_execute", count)
    try:
        response = client.get("/api/matches/reconciliation/candidates", params={**params, "compact": True})
        assert response.status_code == 200, response.text
        compact = response.json()["data"]["candidates"]
        assert len(compact) == 1
        assert compact[0]["approval_instance"]["raw_payload"] is None
        assert not queries, "compact candidates without display mappings must not read raw forms"
        queries.clear()
        response = client.get("/api/matches/reconciliation/candidates", params={**params, "compact": False})
        assert response.status_code == 200, response.text
        full = response.json()["data"]["candidates"]
        assert full[0]["expense_item"]["id"] == compact[0]["expense_item"]["id"]
        assert full[0]["score"] == compact[0]["score"]
        assert full[0]["approval_instance"]["raw_payload"] is not None
        assert len(queries) == 1, "raw forms should be batch loaded for displayed approvals only"
    finally:
        event.remove(engine, "before_cursor_execute", count)


def test_detail_exposes_configured_amount_without_rewriting_expenses(client, session):
    _, approval, _, _ = salary_fixture(client, session, lines=True)
    approval.raw_payload = json.dumps({"form_component_values": [{"id": "sum", "name": "custom total", "value": "65400"}]})
    session.add(TemplateFieldMapping(template_id=approval.template_id, standard_field="amount",
        source_path="field:sum", source_field_name="custom total"))
    session.commit()
    response = client.get(f"/api/dingtalk/approval-instances/{approval.id}")
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["mapped_total_amount"] == "65400"
    assert data["total_expense_amount"] == "60000.00"
    assert data["confirmed_match_amount"] == "0.00"
