"""Read-only root-level reconciliation. No changes to financial recognition."""
import json
from collections import defaultdict
from decimal import Decimal
from sqlalchemy import select
from sqlalchemy.orm import defer
from app.models import AccrualEntry, AccrualApprovalLink, ApprovalInstance, ApprovalPaidAccounting, ExpenseItem, ApprovalChangeNotice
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
    notices = set(session.scalars(select(ApprovalChangeNotice.approval_id).where(ApprovalChangeNotice.approval_id.in_(approval_ids), ApprovalChangeNotice.status == "pending")))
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
        reasons = sorted(issues[root.id])
        difference = effective - actual if not reasons else None
        status = "needs_review" if reasons else "unlinked" if not root_links else "matched" if difference == 0 else "difference"
        result.append({"original_id": root.id, "effective_amount": f"{effective:.2f}",
            "actual_amount": f"{actual:.2f}" if not reasons else None,
            "difference": f"{difference:.2f}" if difference is not None else None,
            "status": status, "reasons": reasons, "basis": "approval_amount",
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


def accrual_followup(session, store_id, previous_period):
    """Current verification of the previous month's original accruals, independent of closing."""
    return {"period": previous_period, "basis": "current", "items": reconciliation_groups(
        session, store_id, root_period=previous_period, include_details=True)}
