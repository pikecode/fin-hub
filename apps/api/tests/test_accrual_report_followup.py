from decimal import Decimal

from sqlalchemy import select, func
from test_accruals import setup_store, matched_approval

from app.models import AuditLog, Ledger


def review(client, store, period="2026-12"):
    response = client.get("/api/reports/accrual-followup", params={"store_id": store, "period": period})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def create(client, base, **changes):
    response = client.post("/api/accruals", json={**base, **changes})
    assert response.status_code == 200, response.text
    return response.json()["data"]["id"]


def test_december_verifies_november_roots_using_current_links_and_child_adjustments(client, session):
    base = {**setup_store(client, session), "period": "2026-11", "amount": "90", "remark": "November estimate"}
    store = base["store_id"]
    assert client.post("/api/ledgers", json={"store_id": store, "period": "2026-12"}).status_code == 201
    root = create(client, base)
    create(client, base, period="2026-10", request_key="october")
    initial = review(client, store)
    assert initial["period"] == "2026-11" and initial["basis"] == "current"
    assert [r["original_id"] for r in initial["items"]] == [root]
    assert initial["items"][0]["status"] == "unlinked"
    approval, item, _, _ = matched_approval(session, store, "100", period="2026-12")
    payload = {"original_id": root, "approval_id": approval.id, "expense_item_ids": [item.id], "remark": "Actual expense", "request_key": "root-link"}
    linked = client.post("/api/accruals/links", json=payload)
    assert linked.status_code == 200, linked.text
    assert review(client, store)["items"][0]["difference"] == "-10.00"
    child = create(client, base, period="2026-12", entry_type="supplement", original_id=root, amount="10", request_key="december-child")
    child_link = client.post("/api/accruals/links", json={**payload, "entry_id": child, "request_key": "child-link"})
    assert child_link.status_code == 200, child_link.text
    row = review(client, store)["items"][0]
    assert row["effective_amount"] == row["actual_amount"] == "100.00"
    assert row["original_amount"] == "90.00" and row["supplement_amount"] == "10.00"
    assert row["status"] == "matched" and row["difference"] == "0.00"
    assert len(row["approvals"]) == 1 and len(row["approvals"][0]["details"]) == 1
    assert row["approvals"][0]["amount"] == "100.00"
    assert set(row["approvals"][0]["entry_ids"]) == {root, child}
    # Closing either month does not freeze or suppress read-only verification.
    for ledger in session.scalars(select(Ledger).where(Ledger.store_id == store, Ledger.period.in_(["2026-11", "2026-12"]))):
        ledger.status = "closed"
    session.commit()
    before = session.scalar(select(func.count()).select_from(AuditLog))
    assert review(client, store)["items"][0]["status"] == "matched"
    extra = client.get("/api/reports/financial-supplement", params={"store_id": store, "period": "2026-12"})
    assert extra.status_code == 200, extra.text
    assert extra.json()["data"]["previous_accrual_followup"]["items"][0] == row
    assert extra.json()["data"]["accrual_totals"]["accrual"] == "0.00"
    assert extra.json()["data"]["accrual_totals"]["supplement"] == "10.00"
    report = client.get(f"/api/store-ledgers/{store}/report", params={"period": "2026-12"})
    assert report.status_code == 200, report.text
    assert report.json()["data"]["metrics"]["expense_amount"] == "10.00", "previous accrual review must not be recognized again as current expense"
    assert session.scalar(select(func.count()).select_from(AuditLog)) == before
    item.amount = Decimal("110")
    session.commit()
    changed = review(client, store)["items"][0]
    assert changed["status"] == "needs_review" and changed["actual_amount"] is None
    assert changed["approvals"][0]["details"][0]["amount"] == "110.00"


def test_releasing_links_and_reversals_are_reflected_on_next_read(client, session):
    base = {**setup_store(client, session), "amount": "100"}
    store = base["store_id"]
    root = create(client, base)
    approval, item, _, _ = matched_approval(session, store, "80")
    response = client.post("/api/accruals/links", json={"original_id": root, "approval_id": approval.id,
        "expense_item_ids": [item.id], "request_key": "link", "remark": "Actual"})
    assert response.status_code == 200, response.text
    link = response.json()["data"]["id"]
    create(client, base, period="2026-10", entry_type="reversal", original_id=root, amount="20", request_key="reverse")
    row = review(client, store, "2026-10")["items"][0]
    assert row["status"] == "matched" and row["reversal_amount"] == "20.00"
    assert client.post(f"/api/accruals/links/{link}/revoke", json={"reason": "Unlink"}).status_code == 200
    row = review(client, store, "2026-10")["items"][0]
    assert row["status"] == "unlinked" and not row["approvals"]
    assert review(client, store, "2027-01") == {"period": "2026-12", "basis": "current", "items": []}


def test_followup_keeps_report_store_access_control(client, session):
    store = setup_store(client, session)["store_id"]
    assert client.get("/api/reports/accrual-followup", params={"store_id": store, "period": "invalid"}).status_code == 422
    assert client.get("/api/reports/accrual-followup", params={"store_id": "not-found", "period": "2026-12"}).status_code == 404
    from app.core.security import hash_password
    from app.models import User, UserStorePermission
    other = client.post("/api/stores", json={"name": "Other store"}).json()["data"]["id"]
    viewer = User(username="followup-viewer", display_name="Reader", role="viewer", status="active", password_hash=hash_password("readerpass"))
    session.add(viewer)
    session.flush()
    session.add(UserStorePermission(user_id=viewer.id, store_id=store))
    session.commit()
    assert client.post("/api/auth/login", json={"username": "followup-viewer", "password": "readerpass"}).status_code == 200
    assert client.get("/api/reports/accrual-followup", params={"store_id": store, "period": "2026-12"}).status_code == 200
    assert client.get("/api/reports/accrual-followup", params={"store_id": other, "period": "2026-12"}).status_code == 403
