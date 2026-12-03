from sqlalchemy import select
from test_accruals import setup_store, matched_approval
from app.core.security import hash_password
from app.models import Ledger, User, UserStorePermission
from app.modules.miniapp.router import make_token


def test_mobile_followup_and_approval_are_current_readonly_and_store_scoped(client, session):
    base = {**setup_store(client, session), "amount": "90"}
    store = base["store_id"]
    root = client.post("/api/accruals", json=base).json()["data"]["id"]
    approval, item, _, _ = matched_approval(session, store, "100")
    link = client.post("/api/accruals/links", json={"original_id": root, "approval_id": approval.id,
        "remark": "Actual expense", "request_key": "mobile-link"})
    assert link.status_code == 200, link.text
    pc = client.get("/api/reports/accrual-followup", params={"store_id": store, "period": "2026-10"}).json()["data"]
    viewer = User(username="mobile-accrual", display_name="Viewer", role="viewer", status="active", password_hash=hash_password("readerpass"))
    session.add(viewer); session.flush()
    grant = UserStorePermission(user_id=viewer.id, store_id=store)
    session.add(grant); session.commit()
    headers = {"authorization": "Bearer " + make_token(viewer)}
    path = "/api/miniapp/accrual-followup"
    params = {"store_id": store, "period": "2026-10"}
    assert client.get(path, params=params).status_code == 401, "PC cookie is not a miniapp token"
    response = client.get(path, params=params, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["data"] == pc
    assert response.json()["data"]["items"][0]["difference"] == "-10.00"
    detail = client.get(f"/api/miniapp/approvals/{approval.id}", headers=headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()["data"]["approval"]["total_expense_amount"] == "100.00"
    assert [r["id"] for r in detail.json()["data"]["expense_items"]] == [item.id]
    assert "raw_payload" not in detail.json()["data"]["approval"]
    assert client.get("/api/miniapp/record-attachments", params={"resource_type": "expense_item", "resource_id": item.id}, headers=headers).status_code == 200
    # Later adjustment changes mobile verification without changing the cohort.
    result = client.post("/api/accruals", json={**base, "entry_type": "supplement", "original_id": root,
        "period": "2026-10", "amount": "10", "request_key": "later-adjustment"})
    assert result.status_code == 200, result.text
    ledger = session.scalar(select(Ledger).where(Ledger.store_id == store, Ledger.period == "2026-10"))
    ledger.status = "closed"; session.commit()
    response = client.get(path, params=params, headers=headers)
    assert response.json()["data"]["items"][0]["status"] == "matched"
    assert client.get(path, params={**params, "period": "2026-12"}, headers=headers).status_code == 404
    assert client.get("/api/miniapp/approvals/missing", headers=headers).status_code == 404
    session.delete(grant); session.commit()
    assert client.get(path, params=params, headers=headers).status_code == 403
    assert client.get(f"/api/miniapp/approvals/{approval.id}", headers=headers).status_code == 403


def test_mobile_exports_include_prior_accrual_verification_in_html_and_pdf(client, session):
    from io import BytesIO
    from pypdf import PdfReader
    from app.modules.miniapp.report_exports import build_snapshot
    from app.modules.miniapp import report_render
    base = {**setup_store(client, session), "amount": "100", "remark": "<script>prior accrual</script>"}
    client.post("/api/accruals", json=base)
    admin = session.scalar(select(User).where(User.username == "admin"))
    snapshot = build_snapshot(session, admin, base["store_id"], "2026-10")
    section = next(r for r in report_render.sections(snapshot) if r["title"] == "上月计提关联核验 · 2026-09")
    assert len(section["rows"]) == 1
    assert "未关联审批" in section["rows"][0][-1]
    html = report_render.html(snapshot, [], [])
    assert "上月计提关联核验" in html and "&lt;script&gt;" in html and "<script>" not in html
    document = PdfReader(BytesIO(report_render.pdf(snapshot, [], [])))
    text = "\n".join(page.extract_text() for page in document.pages)
    assert "上月计提关联核验" in text and "2026-09" in text and "未关联审批" in text
