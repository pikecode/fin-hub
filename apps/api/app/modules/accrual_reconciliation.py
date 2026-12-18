"""Read-only root-level reconciliation. No changes to financial recognition."""
import json
import hashlib
from collections import defaultdict
from decimal import Decimal
from sqlalchemy import select
from sqlalchemy.orm import defer
from app.models import (AccrualEntry, AccrualApprovalLink, ApprovalInstance, ApprovalPaidAccounting,
    ExpenseItem, ApprovalChangeNotice, AuditLog, BankTransaction, ExpenseBankMatch,
    BankPaymentSettlement, BankPaymentSettlementLink)
from app.modules.approvals.status import canonical_expense_items


def reconciliation_groups(session, store_id, *, root_period=None, include_details=False):
    from app.modules.store_ledgers.router import approval_expense_join_condition
    entries = list(session.scalars(select(AccrualEntry).where(AccrualEntry.store_id == store_id)))
    roots = [e for e in entries if e.entry_type == "accrual"]
    if not any(root_period is None or e.period == root_period for e in roots):
        return []
    families = defaultdict(list)
    for entry in entries:
        families[entry.original_id or entry.id].append(entry)
    links = list(session.scalars(select(AccrualApprovalLink).where(AccrualApprovalLink.original_id.in_([e.id for e in roots]), AccrualApprovalLink.active.is_(True))))
    approval_ids = {link.approval_id for link in links}
    approvals = {a.id: a for a in session.scalars(select(ApprovalInstance).options(defer(ApprovalInstance.raw_payload)).where(ApprovalInstance.id.in_(approval_ids)))}
    items = defaultdict(list)
    for aid, item in session.execute(select(ApprovalInstance.id, ExpenseItem).join(ExpenseItem, approval_expense_join_condition()).where(ApprovalInstance.id.in_(approval_ids), ExpenseItem.expense_scope == "operating")):
        items[aid].append(item)
    items = {aid: canonical_expense_items(rows) for aid, rows in items.items()}
    paid = set(session.scalars(select(ApprovalPaidAccounting.approval_id).where(ApprovalPaidAccounting.approval_id.in_(approval_ids))))
    paid_periods = {row.approval_id: row.period for row in session.scalars(select(ApprovalPaidAccounting).where(ApprovalPaidAccounting.approval_id.in_(approval_ids)))}
    notices = set(session.scalars(select(ApprovalChangeNotice.approval_id).where(ApprovalChangeNotice.approval_id.in_(approval_ids), ApprovalChangeNotice.status == "pending")))
    roots_by_id = {root.id: root for root in roots}
    review_logs = list(session.scalars(select(AuditLog).where(
        AuditLog.action == "accrual.approval_amount_review",
        AuditLog.resource_type == "accrual_approval_amount_review",
        AuditLog.resource_id.in_(roots_by_id),
    ).order_by(AuditLog.created_at.desc(), AuditLog.id.desc())))
    latest_reviews = {}
    for log in review_logs:
        if log.resource_id not in latest_reviews and log.metadata_json:
            try:
                latest_reviews[log.resource_id] = {"actor": log.actor, "created_at": log.created_at.isoformat(), **json.loads(log.metadata_json)}
            except (TypeError, ValueError):
                continue
    by_root = defaultdict(list); owners = defaultdict(set); selected = {}; issues = defaultdict(set)
    for link in links:
        by_root[link.original_id].append(link)
        current = {item.id: item for item in items.get(link.approval_id, [])}
        if link.detail_selection_json:
            snapshots = json.loads(link.detail_selection_json)
            ids = {row["id"] for row in snapshots}
            if not ids <= current.keys(): issues[link.original_id].add("关联审批明细已删除或重建")
            for row in snapshots:
                if row["id"] in current and Decimal(row["amount"]) != current[row["id"]].amount:
                    issues[link.original_id].add("关联明细金额已变化")
        elif link.whole_approval:
            ids = set(current)
            if sum((item.amount for item in current.values()), Decimal(0)) != link.amount:
                issues[link.original_id].add("整单审批金额已变化")
        else:
            ids = set()
            issues[link.original_id].add("历史金额覆盖需人工核对分配")
        if not current: issues[link.original_id].add("无有效审批费用明细")
        approval = approvals.get(link.approval_id)
        if not approval or approval.expense_scope != "operating" or (approval.approval_status or "").lower() in {"terminated","cancel","canceled","cancelled","withdrawn","refuse","refused","reject","rejected","return","returned","deny","退回","撤销","已撤销"}:
            issues[link.original_id].add("审批状态或费用归属需要复核")
        if link.approval_id in paid: issues[link.original_id].add("实付模式核对金额口径待确认")
        if link.approval_id in notices: issues[link.original_id].add("审批来源变更待复核")
        selected[link.id] = ids
        for item_id in ids: owners[item_id].add(link.original_id)
    result = []
    for root in sorted(roots, key=lambda e: (e.period, e.id), reverse=True):
        if root_period is not None and root.period != root_period:
            continue
        family = families[root.id]
        effective = sum((e.amount * (-1 if e.entry_type == "reversal" else 1) for e in family), Decimal(0))
        root_links = by_root[root.id]
        actual_items = {}
        for link in root_links:
            for item in items.get(link.approval_id, []):
                if item.id in selected[link.id]:
                    actual_items[item.id] = item
                    if len(owners[item.id]) > 1: issues[root.id].add("同一审批明细存在多个计提归属")
                    if item.amount < 0 or item.sync_conflict_status not in (None, "none"):
                        issues[root.id].add("审批明细金额或来源冲突待复核")
        actual = sum((item.amount for item in actual_items.values()), Decimal(0))
        paid_actual_by_approval = {}
        needs_review_snapshot = root.id in latest_reviews or any(link.approval_id in paid for link in root_links)
        from app.modules.matching.accounting import paid_item_amounts
        for aid in {link.approval_id for link in root_links if link.approval_id in paid}:
            payment_shares = paid_item_amounts(session, aid, items.get(aid, []))
            referenced = set().union(*(selected[link.id] for link in root_links if link.approval_id == aid))
            paid_actual_by_approval[aid] = sum((payment_shares.get(item_id, Decimal(0)) for item_id in referenced), Decimal(0))
        bank_paid_amount = sum(paid_actual_by_approval.values(), Decimal(0))
        match_snapshot = []
        if actual_items and needs_review_snapshot:
            for match, bank in session.execute(select(ExpenseBankMatch, BankTransaction)
                .join(BankTransaction, BankTransaction.id == ExpenseBankMatch.bank_transaction_id)
                .where(ExpenseBankMatch.expense_item_id.in_(actual_items))
                .order_by(ExpenseBankMatch.id)):
                match_snapshot.append({"id": match.id, "item_id": match.expense_item_id,
                    "bank_id": bank.id, "amount": str(match.amount), "status": match.status,
                    "accounting_period": match.accounting_period, "bank_occurred": match.bank_occurred,
                    "bank_amount": str(bank.amount), "bank_status": bank.payment_status,
                    "bank_archived": bank.is_archived, "bank_occurred_at": bank.occurred_at.isoformat()})
        source_bank_ids = {row["bank_id"] for row in match_snapshot}
        settlement_snapshot = []
        if source_bank_ids:
            settlement_rows = list(session.scalars(select(BankPaymentSettlement).where(
                BankPaymentSettlement.source_bank_transaction_id.in_(source_bank_ids))))
            settlement_ids = {row.id for row in settlement_rows}
            settlement_links = list(session.scalars(select(BankPaymentSettlementLink).where(
                BankPaymentSettlementLink.settlement_id.in_(settlement_ids)))) if settlement_ids else []
            settlement_bank_ids = {row.bank_transaction_id for row in settlement_links}
            settlement_banks = {row.id: row for row in session.scalars(select(BankTransaction).where(
                BankTransaction.id.in_(settlement_bank_ids)))} if settlement_bank_ids else {}
            settlement_snapshot = [{"id": row.id, "source_id": row.source_bank_transaction_id,
                "status": row.status, "actual_amount": str(row.actual_amount) if row.actual_amount is not None else None,
                "remark": row.remark, "snapshot": row.source_snapshot_json,
                "links": sorted((link.id, link.bank_transaction_id,
                    str(settlement_banks[link.bank_transaction_id].amount),
                    settlement_banks[link.bank_transaction_id].payment_status,
                    settlement_banks[link.bank_transaction_id].is_archived)
                    for link in settlement_links if link.settlement_id == row.id and link.bank_transaction_id in settlement_banks)}
                for row in settlement_rows]
        fingerprint_payload = {
            "family": sorted((entry.id, entry.entry_type, entry.period, str(entry.amount), entry.category_l1, entry.category_l2, entry.remark) for entry in family),
            "links": sorted((link.id, link.entry_id, link.approval_id, str(link.amount), link.whole_approval, link.detail_selection_json) for link in root_links),
            "approvals": sorted((aid, approvals[aid].approval_status if aid in approvals else None,
                approvals[aid].expense_scope if aid in approvals else None, paid_periods.get(aid),
                tuple(sorted((item.id, str(item.amount), item.description, item.category_l1, item.category_l2, item.sync_conflict_status)
                    for item in items.get(aid, []) if item.id in set().union(*(selected[link.id] for link in root_links if link.approval_id == aid)))),
                str(paid_actual_by_approval.get(aid, Decimal(0)))) for aid in {link.approval_id for link in root_links}),
            "matches": match_snapshot,
            "settlements": settlement_snapshot,
        }
        fingerprint = hashlib.sha256(json.dumps(fingerprint_payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest() if needs_review_snapshot else None
        latest_review = latest_reviews.get(root.id)
        review_valid = bool(latest_review and fingerprint and latest_review.get("fingerprint") == fingerprint)
        reasons = set(issues[root.id])
        paid_reason = "实付模式核对金额口径待确认"
        can_confirm_approval_amount = bool(paid_reason in reasons and reasons == {paid_reason} and not review_valid)
        if review_valid:
            reasons.discard(paid_reason)
        reasons = sorted(reasons)
        difference = effective - actual if not reasons else None
        status = "needs_review" if reasons else "unlinked" if not root_links else "matched" if difference == 0 else "difference"
        result.append({"original_id": root.id, "effective_amount": f"{effective:.2f}",
            "actual_amount": f"{actual:.2f}" if not reasons else None,
            "difference": f"{difference:.2f}" if difference is not None else None,
            "status": status, "reasons": reasons, "basis": "approval_amount",
            "can_confirm_approval_amount": can_confirm_approval_amount,
            "review_fingerprint": fingerprint,
            "approval_amount_candidate": f"{actual:.2f}",
            "bank_paid_amount": f"{bank_paid_amount:.2f}" if paid_actual_by_approval else None,
            "payment_difference": f"{(bank_paid_amount - actual):.2f}" if paid_actual_by_approval else None,
            "approval_amount_review": ({"current": review_valid, "basis": latest_review.get("basis"),
                "remark": latest_review.get("remark"), "actor": latest_review.get("actor"),
                "reviewed_at": latest_review.get("created_at"),
                "effective_amount": latest_review.get("effective_amount"),
                "approval_amount": latest_review.get("approval_amount"),
                "accrual_difference": latest_review.get("accrual_difference"),
                "bank_paid_amount": latest_review.get("bank_paid_amount"),
                "payment_difference": latest_review.get("payment_difference")} if latest_review else None),
            "approval_count": len({link.approval_id for link in root_links}), "detail_count": len(actual_items)})
        if include_details:
            associated = []
            for aid in sorted({link.approval_id for link in root_links}):
                approval = approvals.get(aid)
                referenced = set().union(*(selected[link.id] for link in root_links if link.approval_id == aid))
                details = [item for item in items.get(aid, []) if item.id in referenced]
                associated.append({"approval_id": aid,
                    "approval_no": approval.approval_no if approval else None,
                    "approval_status": approval.approval_status if approval else None,
                    "amount": f"{sum((item.amount for item in details), Decimal(0)):.2f}",
                    "entry_ids": sorted({link.entry_id or link.original_id for link in root_links if link.approval_id == aid}),
                    "details": [{"id": item.id, "description": item.description,
                        "category_l1": item.category_l1, "category_l2": item.category_l2,
                        "amount": f"{item.amount:.2f}"} for item in details]})
            result[-1].update(period=root.period, description=root.remark,
                category_l1=root.category_l1, category_l2=root.category_l2,
                original_amount=f"{root.amount:.2f}",
                supplement_amount=f"{sum((e.amount for e in family if e.entry_type == 'supplement'), Decimal(0)):.2f}",
                reversal_amount=f"{sum((e.amount for e in family if e.entry_type == 'reversal'), Decimal(0)):.2f}",
                approvals=associated)
    return result


def confirm_approval_amount_review(session, root_id, fingerprint, remark, actor, request_key):
    from fastapi import HTTPException

    root = session.get(AccrualEntry, root_id)
    if root is None or root.entry_type != "accrual":
        raise HTTPException(404, "原计提不存在")
    from app.modules.accrual_reconciliation import reconciliation_groups
    group = next((row for row in reconciliation_groups(session, root.store_id) if row["original_id"] == root_id), None)
    logs = list(session.scalars(select(AuditLog).where(
        AuditLog.action == "accrual.approval_amount_review",
        AuditLog.resource_type == "accrual_approval_amount_review",
        AuditLog.resource_id == root_id,
    ).order_by(AuditLog.created_at.desc(), AuditLog.id.desc())))
    for log in logs:
        try:
            metadata = json.loads(log.metadata_json or "{}")
        except (TypeError, ValueError):
            continue
        if metadata.get("request_key") == request_key:
            if metadata.get("fingerprint") != fingerprint or metadata.get("remark") != remark.strip():
                raise HTTPException(409, "重复请求参数不一致")
            return {"replayed": True, "current": bool(group and metadata.get("fingerprint") == group.get("review_fingerprint")),
                "remark": metadata.get("remark"), "actor": log.actor, "reviewed_at": log.created_at.isoformat()}

    if not group or not group.get("can_confirm_approval_amount"):
        raise HTTPException(409, "当前计提组不满足按审批金额确认条件，请刷新后核对待复核原因")
    if group.get("review_fingerprint") != fingerprint:
        raise HTTPException(409, "关联审批、计提或银行流水已变化，请刷新后重新核对")
    metadata = {"request_key": request_key, "fingerprint": fingerprint,
        "basis": "approval_amount", "remark": remark.strip(),
        "effective_amount": group["effective_amount"], "approval_amount": group["approval_amount_candidate"],
        "accrual_difference": f"{Decimal(group['effective_amount']) - Decimal(group['approval_amount_candidate']):.2f}",
        "bank_paid_amount": group["bank_paid_amount"], "payment_difference": group["payment_difference"]}
    log = write_audit_log(session, actor=actor, action="accrual.approval_amount_review",
        resource_type="accrual_approval_amount_review", resource_id=root_id,
        summary="确认计提按审批金额核验", metadata=metadata)
    session.flush()
    return {"replayed": False, "current": True, "remark": remark.strip(),
        "actor": log.actor, "reviewed_at": log.created_at.isoformat()}


def accrual_followup(session, store_id, previous_period):
    """Current verification of the previous month's original accruals, independent of closing."""
    return {"period": previous_period, "basis": "current", "items": reconciliation_groups(
        session, store_id, root_period=previous_period, include_details=True)}
