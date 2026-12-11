from app.modules.matching.source_verification import verify_approval_source
from app.modules.matching import accounting
import json
from datetime import date, datetime, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, defer, aliased

from app.modules.bank.unpaid import protect_payment_bank, completed_payments, reserved_payment_bank_ids, mutation_lock
from app.core.database import get_session
from app.models import (
    ApprovalInstance,
    ApprovalPaidAccounting,
    ApprovalTemplate,
    BankTransaction,
    ExpenseBankMatch,
    ExpenseCategory,
    ExpenseItem,
    ExpensePaymentStatus,
    Ledger,
    LedgerStatus,
    MasterDataStatus,
    MatchStatus,
    RevenueBankMatch,
    RevenueBankMatchRecord,
    RevenueChannel,
    RevenueRecord,
    TemplateFieldMapping,
    User,
    utc_now,
)
from app.modules.approvals.status import (
    canonical_expense_condition,
    approval_expense_stats,
    approval_expense_stats_map,
    refresh_approval_processing_status,
)
from app.modules.audit.service import write_audit_log
from app.modules.auth.permissions import (
    ensure_permission,
    ensure_store_access,
    scoped_store_condition,
)
from app.modules.auth.router import audit_actor, get_current_user
from app.modules.common import paginate
from app.schemas import (
    ApiEnvelope,
    ApprovalInstanceRead,
    AutoMatchResult,
    MatchCreate,
    MatchFinalize,
    ExpenseItemUpdate,
    MatchRead,
    Page,
    ReconciliationCandidateResult,
    ReconciliationExpenseCandidate,
    ReconciliationRecord,
    ReconciliationRecordUpdate,
    RevenueMatchBatchCreate,
    RevenueMatchCreate,
    RevenueMatchRead,
)

router = APIRouter(prefix="/matches", tags=["matching"])
REVENUE_FEE_CATEGORY_L1 = "手续费"


def ledger_period_bounds(period: str) -> tuple[datetime, datetime]:
    year, month = (int(part) for part in period.split("-", 1))
    start = datetime(year=year, month=month, day=1)
    if month == 12:
        return start, datetime(year=year + 1, month=1, day=1)
    return start, datetime(year=year, month=month + 1, day=1)


def confirmed_expense_match_amount(session: Session, expense_item_id: str, exclude_match_id: str | None = None) -> Decimal:
    query = select(func.coalesce(func.sum(ExpenseBankMatch.amount), Decimal("0.00"))).where(
        ExpenseBankMatch.expense_item_id == expense_item_id,
        ExpenseBankMatch.status == MatchStatus.CONFIRMED.value,
    )
    if exclude_match_id:
        query = query.where(ExpenseBankMatch.id != exclude_match_id)
    return Decimal(session.scalar(query) or 0)


def confirmed_bank_match_amount(session: Session, bank_transaction_id: str, exclude_match_id: str | None = None) -> Decimal:
    query = select(func.coalesce(func.sum(ExpenseBankMatch.amount), Decimal("0.00"))).where(
        ExpenseBankMatch.bank_transaction_id == bank_transaction_id,
        ExpenseBankMatch.status == MatchStatus.CONFIRMED.value,
    )
    if exclude_match_id:
        query = query.where(ExpenseBankMatch.id != exclude_match_id)
    return Decimal(session.scalar(query) or 0)


def active_expense_match_amount(session: Session, expense_item_id: str, exclude_match_id: str | None = None) -> Decimal:
    query = select(func.coalesce(func.sum(ExpenseBankMatch.amount), Decimal("0.00"))).where(
        ExpenseBankMatch.expense_item_id == expense_item_id,
        ExpenseBankMatch.status != MatchStatus.REJECTED.value,
    )
    if exclude_match_id:
        query = query.where(ExpenseBankMatch.id != exclude_match_id)
    return Decimal(session.scalar(query) or 0)


def active_bank_match_amount(session: Session, bank_transaction_id: str, exclude_match_id: str | None = None) -> Decimal:
    query = select(func.coalesce(func.sum(ExpenseBankMatch.amount), Decimal("0.00"))).where(
        ExpenseBankMatch.bank_transaction_id == bank_transaction_id,
        ExpenseBankMatch.status != MatchStatus.REJECTED.value,
    )
    if exclude_match_id:
        query = query.where(ExpenseBankMatch.id != exclude_match_id)
    return Decimal(session.scalar(query) or 0)


def mark_expense_fields_user_edited(expense_item: ExpenseItem, fields: set[str]) -> None:
    if not fields or expense_item.source != "dingtalk":
        return
    edited_fields: set[str] = set()
    if expense_item.user_edited_fields_json:
        try:
            decoded = json.loads(expense_item.user_edited_fields_json)
            if isinstance(decoded, list):
                edited_fields = {str(field) for field in decoded}
        except ValueError:
            edited_fields = set()
    expense_item.user_edited_fields_json = json.dumps(
        sorted(edited_fields | fields),
        ensure_ascii=False,
    )


def parse_raw_payload(raw_payload: str | None) -> dict:
    if not raw_payload:
        return {}
    try:
        parsed = json.loads(raw_payload)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def form_values(payload: dict) -> dict[str, object | None]:
    values: dict[str, object | None] = {}
    components = payload.get("form_component_values") or payload.get("formComponentValues") or []
    if not isinstance(components, list):
        return values
    for component in components:
        if not isinstance(component, dict):
            continue
        value = component.get("value", component.get("ext_value", component.get("extValue")))
        for key_name in ("id", "name", "label"):
            key = component.get(key_name)
            if key:
                values[str(key)] = value
    return values


def table_value(payload: dict, table_key: str, cell_key: str) -> object | None:
    components = payload.get("form_component_values") or payload.get("formComponentValues") or []
    if not isinstance(components, list):
        return None
    table = next(
        (
            component
            for component in components
            if isinstance(component, dict)
            and any(str(component.get(key)) == table_key for key in ("id", "name", "label", "key") if component.get(key))
        ),
        None,
    )
    if not isinstance(table, dict):
        return None
    rows = table.get("value")
    if isinstance(rows, str):
        try:
            rows = json.loads(rows)
        except json.JSONDecodeError:
            return None
    if not isinstance(rows, list):
        return None
    values: list[object] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        cells = row.get("rowValue") or row.get("row_value") or []
        if not isinstance(cells, list):
            continue
        for cell in cells:
            if not isinstance(cell, dict):
                continue
            if any(str(cell.get(key)) == cell_key for key in ("key", "id", "name", "label", "title") if cell.get(key)):
                value = cell.get("value", cell.get("ext_value", cell.get("extValue")))
                if value not in (None, ""):
                    values.append(value)
    if not values:
        return None
    return values[0] if len(values) == 1 else values


def field_value(payload: dict, field_key: str) -> object | None:
    components = payload.get("form_component_values") or payload.get("formComponentValues") or []
    if not isinstance(components, list):
        return None
    for component in components:
        if not isinstance(component, dict):
            continue
        if any(str(component.get(key)) == field_key for key in ("id", "name", "label", "key") if component.get(key)):
            return component.get("value", component.get("ext_value", component.get("extValue")))
    return None


def mapped_display_value(payload: dict, mapping: TemplateFieldMapping) -> object | None:
    if mapping.source_path and mapping.source_path.startswith("root:"):
        return payload.get(mapping.source_path.removeprefix("root:"))
    if mapping.source_path and mapping.source_path.startswith("field:"):
        return field_value(payload, mapping.source_path.removeprefix("field:"))
    if mapping.source_path and mapping.source_path.startswith("table:"):
        _, table_key, cell_key = mapping.source_path.split(":", 2)
        return table_value(payload, table_key, cell_key)
    values = form_values(payload)
    if mapping.source_field_id and mapping.source_field_id in values:
        return values[mapping.source_field_id]
    return values.get(mapping.source_field_name)


def candidate_score(
    bank_transaction: BankTransaction | None,
    expense: ExpenseItem,
    remaining_expense_amount: Decimal,
    approval_total_amount: Decimal | None = None,
) -> tuple[Decimal, str]:
    comparison_amount = approval_total_amount if approval_total_amount is not None else remaining_expense_amount
    if bank_transaction is None:
        return Decimal("0.00"), "待选择银行流水后计算金额推荐度"

    remaining_bank_amount = Decimal(bank_transaction.amount) - Decimal(bank_transaction.matched_amount or 0)
    if comparison_amount <= 0 or remaining_bank_amount <= 0:
        return Decimal("0.00"), "金额不可比较"

    difference = abs(comparison_amount - remaining_bank_amount)
    denominator = max(comparison_amount, remaining_bank_amount)
    amount_score = max(
        Decimal("0.00"),
        min(Decimal("100.00"), (Decimal("1.00") - difference / denominator) * Decimal("100.00")),
    )
    expense_date = getattr(expense, "expense_date", None)
    if isinstance(expense_date, datetime):
        expense_date = expense_date.date()
    bank_date = getattr(bank_transaction, "occurred_at", None)
    bank_date = bank_date.date() if isinstance(bank_date, datetime) else bank_date
    date_score: Decimal | None = None
    date_difference: int | None = None
    if expense_date is not None and bank_date is not None:
        date_difference = abs((bank_date - expense_date).days)
        # A same-day transaction is strongest. Reduce the date component by
        # 10 points per day, reaching zero after ten days.
        date_score = max(Decimal("0.00"), Decimal("100.00") - Decimal(min(date_difference, 10) * 10))
    score = amount_score if date_score is None else amount_score * Decimal("0.70") + date_score * Decimal("0.30")
    score = score.quantize(Decimal("0.01"))
    amount_label = "审批单总额" if approval_total_amount is not None else "费用金额"
    if difference == 0:
        reason = f"{amount_label}与银行流水金额完全一致"
    else:
        difference_ratio = (difference / denominator * Decimal("100.00")).quantize(Decimal("0.01"))
        reason = f"{amount_label}与银行流水金额差异 {difference_ratio}%"
    if date_difference is not None:
        if date_difference == 0:
            reason += "；银行流水日期与审批业务日期一致"
        else:
            reason += f"；银行流水日期与审批业务日期相差 {date_difference} 天"
    else:
        reason += "；缺少审批业务日期，未计入日期推荐度"
    return score, reason


def display_fields_for_instance(
    mappings_by_template: dict[str, list[TemplateFieldMapping]],
    approval_instance: ApprovalInstance | None,
) -> dict[str, object | None]:
    if approval_instance is None or not mappings_by_template.get(approval_instance.template_id):
        return {}
    payload = parse_raw_payload(approval_instance.raw_payload)
    fields: dict[str, object | None] = {}
    for mapping in mappings_by_template.get(approval_instance.template_id, []):
        label = mapping.display_label or mapping.source_field_name
        fields[label] = mapped_display_value(payload, mapping)
    return fields


def refresh_expense_payment_status(session: Session, expense_item: ExpenseItem) -> None:
    confirmed_amount = confirmed_expense_match_amount(session, expense_item.id)
    if confirmed_amount <= 0:
        expense_item.payment_status = ExpensePaymentStatus.UNPAID.value
    elif confirmed_amount >= Decimal(expense_item.amount):
        expense_item.payment_status = ExpensePaymentStatus.PAID.value
    else:
        expense_item.payment_status = ExpensePaymentStatus.PARTIAL_PAID.value


def refresh_bank_matched_amount(session: Session, bank_transaction: BankTransaction) -> None:
    total = session.scalar(
        select(func.coalesce(func.sum(ExpenseBankMatch.amount), Decimal("0.00"))).where(
            ExpenseBankMatch.bank_transaction_id == bank_transaction.id,
            ExpenseBankMatch.status == MatchStatus.CONFIRMED.value,
        )
    )
    bank_transaction.matched_amount = Decimal(total or 0)


def approval_expense_join_condition():
    return or_(
        ExpenseItem.approval_instance_id == ApprovalInstance.id,
        and_(
            ExpenseItem.approval_instance_id.is_(None),
            or_(
                ExpenseItem.source_document_id == ApprovalInstance.dingtalk_instance_id,
                ExpenseItem.source_document_id.like(ApprovalInstance.dingtalk_instance_id + ":%"),
            ),
        ),
    )


def is_approval_expense_item(expense_item: ExpenseItem) -> bool:
    return bool(
        expense_item.approval_instance_id
        or expense_item.source == "dingtalk"
        or expense_item.source_document_id
    )


def expense_category_exists(session: Session, category_l1: str | None, category_l2: str | None) -> bool:
    category_l1 = (category_l1 or "").strip()
    category_l2 = (category_l2 or "").strip()
    if category_l2 == category_l1:
        category_l2 = ""
    if not category_l1 or category_l1 == REVENUE_FEE_CATEGORY_L1:
        return False
    parent = session.scalar(
        select(ExpenseCategory).where(
            ExpenseCategory.name == category_l1,
            ExpenseCategory.parent_id.is_(None),
            ExpenseCategory.status == MasterDataStatus.ACTIVE.value,
        )
    )
    if parent is None:
        return False
    if not category_l2:
        return False
    return (
        session.scalar(
            select(ExpenseCategory.id).where(
                ExpenseCategory.name == category_l2,
                ExpenseCategory.parent_id == parent.id,
                ExpenseCategory.status == MasterDataStatus.ACTIVE.value,
            )
        )
        is not None
    )


def normalized_expense_category_payload(category_l1: str | None, category_l2: str | None) -> tuple[str | None, str | None]:
    normalized_l1 = (category_l1 or "").strip() or None
    normalized_l2 = (category_l2 or "").strip() or None
    if normalized_l2 == normalized_l1:
        normalized_l2 = None
    return normalized_l1, normalized_l2


def expense_category_was_user_selected(expense_item: ExpenseItem) -> bool:
    if not expense_item.user_edited_fields_json:
        return False
    try:
        decoded = json.loads(expense_item.user_edited_fields_json)
    except ValueError:
        return False
    return isinstance(decoded, list) and any(field in decoded for field in ("category_l1", "category_l2"))


def ensure_approval_expense_category_selected(session: Session, expense_item: ExpenseItem) -> None:
    if not is_approval_expense_item(expense_item):
        return
    if not expense_category_was_user_selected(expense_item) or not expense_category_exists(
        session,
        expense_item.category_l1,
        expense_item.category_l2,
    ):
        raise HTTPException(status_code=409, detail="请选择二级费用分类后再确认匹配，不能仅选择一级分类")


def approval_instance_response(
    approval: ApprovalInstance | None,
    stats: dict | None = None,
    *, compact: bool = False,
) -> ApprovalInstanceRead | None:
    if approval is None:
        return None
    current_stats = stats or approval_expense_stats([], [])
    return ApprovalInstanceRead(
        expense_scope=approval.expense_scope,
        id=approval.id,
        template_id=approval.template_id,
        dingtalk_instance_id=approval.dingtalk_instance_id,
        approval_no=approval.approval_no,
        store_id=approval.store_id,
        department_name=approval.department_name,
        applicant_name=approval.applicant_name,
        applicant_user_id=approval.applicant_user_id,
        approval_status=approval.approval_status,
        parse_status=approval.parse_status,
        parse_error=approval.parse_error,
        last_parsed_at=approval.last_parsed_at,
        submit_at=approval.submit_at,
        approved_at=approval.approved_at,
        raw_payload=None if compact else approval.raw_payload,
        synced_job_id=approval.synced_job_id,
        expense_item_count=current_stats["expense_item_count"],
        classified_expense_item_count=current_stats["classified_expense_item_count"],
        matched_expense_item_count=current_stats["matched_expense_item_count"],
        pending_expense_item_count=current_stats["pending_expense_item_count"],
        sync_conflict_expense_item_count=current_stats["sync_conflict_expense_item_count"],
        total_expense_amount=current_stats["total_expense_amount"],
        confirmed_match_amount=current_stats["confirmed_match_amount"],
        candidate_match_count=current_stats["candidate_match_count"],
        processing_status=current_stats["processing_status"],
        created_at=approval.created_at,
        updated_at=approval.updated_at,
    )


def real_approval_candidate_filter():
    return (
        ExpenseItem.source == "dingtalk",
        ApprovalInstance.id.is_not(None),
        or_(ApprovalInstance.approval_status.is_(None), ~func.lower(ApprovalInstance.approval_status).in_(["terminated", "canceled", "cancelled", "cancel", "withdrawn", "refuse", "reject", "rejected", "refused", "deny", "return", "returned", "退回", "撤销", "已撤销"])),
        ApprovalTemplate.is_enabled.is_(True),
        ~ApprovalInstance.dingtalk_instance_id.ilike("sample-%"),
        ~ApprovalInstance.dingtalk_instance_id.ilike("seed-instance-%"),
        or_(ApprovalInstance.approval_no.is_(None), ~ApprovalInstance.approval_no.ilike("SAMPLE-%")),
        or_(ApprovalInstance.approval_no.is_(None), ~ApprovalInstance.approval_no.ilike("SEED-%")),
    )


@router.get("", response_model=ApiEnvelope[Page[MatchRead]])
def list_matches(
    status: str | None = None,
    page: int = 1,
    page_size: int = 50,
    session: Session = Depends(get_session),
) -> ApiEnvelope[Page[MatchRead]]:
    query = select(ExpenseBankMatch).order_by(ExpenseBankMatch.created_at.desc())
    if status:
        query = query.where(ExpenseBankMatch.status == status, ExpenseBankMatch.expense_scope == "operating")
    items, total = paginate(session, query, page, page_size)
    return ApiEnvelope(data=Page(items=items, total=total, page=page, page_size=page_size))


@router.get("/revenue", response_model=ApiEnvelope[Page[RevenueMatchRead]])
def list_revenue_matches(
    status: str | None = None,
    store_id: str | None = None,
    ledger_period: str | None = None,
    page: int = 1,
    page_size: int = 50,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
    revenue_start: date | None = None,
    revenue_end: date | None = None,
) -> ApiEnvelope[Page[RevenueMatchRead]]:
    ensure_permission(session, current_user, "reconciliation.view")
    if revenue_start and revenue_end and revenue_start > revenue_end:
        raise HTTPException(status_code=422, detail="营业开始日期不能晚于结束日期")
    query = (
        select(RevenueBankMatch)
        .join(BankTransaction, RevenueBankMatch.bank_transaction_id == BankTransaction.id)
        .order_by(RevenueBankMatch.created_at.desc())
    )
    if status:
        query = query.where(RevenueBankMatch.status == status)
    if store_id:
        ensure_store_access(session, current_user, store_id)
        query = query.where(BankTransaction.store_id == store_id)
    else:
        query = query.where(scoped_store_condition(session, current_user, BankTransaction.store_id))
    if ledger_period:
        query = query.where(
            or_(
                RevenueBankMatch.accounting_period == ledger_period,
                RevenueBankMatch.accounting_period.is_(None)
                & (BankTransaction.ledger_period == ledger_period),
            )
        )
    if revenue_start or revenue_end:
        linked = select(RevenueBankMatchRecord.revenue_bank_match_id).join(
            RevenueRecord, RevenueRecord.id == RevenueBankMatchRecord.revenue_record_id)
        overlap = []
        if revenue_start:
            linked = linked.where(RevenueRecord.revenue_date >= revenue_start)
            overlap.append(RevenueBankMatch.revenue_end_date >= revenue_start)
        if revenue_end:
            linked = linked.where(RevenueRecord.revenue_date <= revenue_end)
            overlap.append(RevenueBankMatch.revenue_start_date <= revenue_end)
        query = query.where(or_(and_(*overlap), RevenueBankMatch.id.in_(linked)))
    items, total = paginate(session, query, page, page_size)
    record_ids_by_match = revenue_match_record_ids_map(session, [item.id for item in items])
    return ApiEnvelope(
        data=Page(
            items=[
                revenue_match_response(session, item, record_ids_by_match.get(item.id, []))
                for item in items
            ],
            total=total,
            page=page,
            page_size=page_size,
        )
    )


def revenue_match_record_ids_map(
    session: Session,
    match_ids: list[str],
) -> dict[str, list[str]]:
    if not match_ids:
        return {}
    rows = session.execute(
        select(
            RevenueBankMatchRecord.revenue_bank_match_id,
            RevenueBankMatchRecord.revenue_record_id,
        )
        .where(RevenueBankMatchRecord.revenue_bank_match_id.in_(match_ids))
        .order_by(RevenueBankMatchRecord.created_at.asc())
    ).all()
    result: dict[str, list[str]] = {}
    for match_id, record_id in rows:
        result.setdefault(match_id, []).append(record_id)
    return result


def revenue_match_response(
    session: Session,
    match: RevenueBankMatch,
    record_ids: list[str] | None = None,
) -> RevenueMatchRead:
    response = RevenueMatchRead.model_validate(match)
    return response.model_copy(
        update={
            "revenue_record_ids": record_ids
            if record_ids is not None
            else revenue_match_record_ids_map(session, [match.id]).get(match.id, []),
        }
    )


def revenue_records_for_match(
    session: Session,
    bank_transaction: BankTransaction,
    payload: RevenueMatchCreate,
) -> list[RevenueRecord]:
    if not bank_transaction.store_id or not bank_transaction.ledger_period:
        raise HTTPException(status_code=409, detail="Bank transaction has no store assignment")
    if payload.revenue_start_date > payload.revenue_end_date:
        raise HTTPException(status_code=422, detail="Revenue start date cannot be after end date")
    if not payload.revenue_record_ids:
        return list(
            session.scalars(
                select(RevenueRecord).where(RevenueRecord.is_bank_direct.is_(False),
                    RevenueRecord.store_id == bank_transaction.store_id,
                    RevenueRecord.channel == payload.channel,
                    RevenueRecord.revenue_date >= payload.revenue_start_date,
                    RevenueRecord.revenue_date <= payload.revenue_end_date,
                )
            )
        )
    if len(payload.revenue_record_ids) != len(set(payload.revenue_record_ids)):
        raise HTTPException(status_code=422, detail="Revenue record IDs must be unique")
    records = list(
        session.scalars(
            select(RevenueRecord).where(RevenueRecord.is_bank_direct.is_(False), RevenueRecord.id.in_(payload.revenue_record_ids))
        )
    )
    records_by_id = {record.id: record for record in records}
    if len(records_by_id) != len(payload.revenue_record_ids):
        raise HTTPException(status_code=404, detail="Revenue record not found")
    invalid_record = next(
        (
            record
            for record in records
            if record.store_id != bank_transaction.store_id
            or record.channel != payload.channel
        ),
        None,
    )
    if invalid_record is not None:
        raise HTTPException(status_code=409, detail="Revenue record does not belong to selected bank transaction")
    return [records_by_id[record_id] for record_id in payload.revenue_record_ids]


def overlapping_revenue_match(
    session: Session,
    bank_transaction: BankTransaction,
    payload: RevenueMatchCreate,
) -> RevenueBankMatch | None:
    common_filters = (
        BankTransaction.store_id == bank_transaction.store_id,
        RevenueBankMatch.channel == payload.channel,
        RevenueBankMatch.status != MatchStatus.REJECTED.value,
    )
    legacy_overlap = session.scalar(
        select(RevenueBankMatch)
        .join(BankTransaction, RevenueBankMatch.bank_transaction_id == BankTransaction.id)
        .where(
            *common_filters,
            RevenueBankMatch.revenue_start_date <= payload.revenue_end_date,
            RevenueBankMatch.revenue_end_date >= payload.revenue_start_date,
            ~select(RevenueBankMatchRecord.id)
            .where(RevenueBankMatchRecord.revenue_bank_match_id == RevenueBankMatch.id)
            .exists(),
        )
        .limit(1)
    )
    if legacy_overlap is not None:
        return legacy_overlap

    exact_query = (
        select(RevenueBankMatch)
        .join(BankTransaction, RevenueBankMatch.bank_transaction_id == BankTransaction.id)
        .join(
            RevenueBankMatchRecord,
            RevenueBankMatchRecord.revenue_bank_match_id == RevenueBankMatch.id,
        )
        .join(RevenueRecord, RevenueBankMatchRecord.revenue_record_id == RevenueRecord.id)
        .where(
            *common_filters,
            RevenueRecord.revenue_date >= payload.revenue_start_date,
            RevenueRecord.revenue_date <= payload.revenue_end_date,
        )
    )
    if payload.revenue_record_ids:
        exact_query = exact_query.where(
            RevenueBankMatchRecord.revenue_record_id.in_(payload.revenue_record_ids)
        )
    return session.scalar(exact_query.limit(1))


def revenue_range_total(session: Session, bank_transaction: BankTransaction, payload: RevenueMatchCreate) -> Decimal:
    if not bank_transaction.store_id or not bank_transaction.ledger_period:
        raise HTTPException(status_code=409, detail="Bank transaction has no store assignment")
    if payload.revenue_start_date > payload.revenue_end_date:
        raise HTTPException(status_code=422, detail="Revenue start date cannot be after end date")
    records = revenue_records_for_match(session, bank_transaction, payload)
    return sum((Decimal(record.net_amount) for record in records), Decimal("0.00"))


@router.post("/revenue", response_model=ApiEnvelope[RevenueMatchRead], status_code=201)
def create_revenue_match_candidate(
    payload: RevenueMatchCreate,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[RevenueMatchRead]:
    ensure_permission(session, current_user, "reconciliation.manage")
    mutation_lock(session)
    bank_transaction = session.get(BankTransaction, payload.bank_transaction_id)
    if bank_transaction is None:
        raise HTTPException(status_code=404, detail="Bank transaction not found")
    if not bank_transaction.store_id:
        raise HTTPException(status_code=409, detail="Bank transaction must belong to a store")
    ensure_store_access(session, current_user, bank_transaction.store_id)
    if bank_transaction.direction != "income":
        raise HTTPException(status_code=409, detail="Bank transaction is not income")
    protect_payment_bank(session, bank_transaction.id, matching=True)
    if bank_transaction.special_type is not None or bank_transaction.direct_posting_type is not None:
        raise HTTPException(status_code=409, detail="Special bank transactions cannot be matched")
    if bank_transaction.ledger_period:
        ledger = session.scalar(
            select(Ledger).where(
                Ledger.store_id == bank_transaction.store_id,
                Ledger.period == bank_transaction.ledger_period,
            )
        )
        if ledger is not None and ledger.status == LedgerStatus.CLOSED.value:
            raise HTTPException(status_code=409, detail="Ledger is closed")
    channel = session.scalar(select(RevenueChannel).where(RevenueChannel.name == payload.channel))
    if channel is None:
        raise HTTPException(status_code=404, detail="Revenue channel not found")
    if channel.status != MasterDataStatus.ACTIVE.value:
        raise HTTPException(status_code=409, detail="Revenue channel is inactive")

    records = revenue_records_for_match(session, bank_transaction, payload)
    total = sum((Decimal(record.net_amount) for record in records), Decimal("0.00"))
    if total <= 0:
        raise HTTPException(status_code=409, detail="Revenue records not found for selected range")
    remaining_bank_amount = Decimal(bank_transaction.amount) - Decimal(bank_transaction.matched_amount or 0)
    if payload.amount > remaining_bank_amount:
        raise HTTPException(status_code=409, detail="Match amount exceeds remaining bank amount")
    overlapping_match = overlapping_revenue_match(session, bank_transaction, payload)
    if overlapping_match is not None:
        raise HTTPException(status_code=409, detail="Revenue records already matched for selected range")

    match = RevenueBankMatch(
        **payload.model_dump(exclude={"revenue_record_ids"}),
        status=MatchStatus.CANDIDATE.value,
    )
    session.add(match)
    try:
        session.flush()
        if payload.revenue_record_ids:
            session.add_all(
                [
                    RevenueBankMatchRecord(
                        revenue_bank_match_id=match.id,
                        revenue_record_id=record.id,
                    )
                    for record in records
                ]
            )
            session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="Revenue bank match already exists") from exc
    write_audit_log(
        session,
        actor=audit_actor(current_user),
        action="revenue_match.create",
        resource_type="revenue_bank_match",
        resource_id=match.id,
        summary="创建收入流水匹配候选",
        metadata={
            "bank_transaction_id": match.bank_transaction_id,
            "channel": match.channel,
            "revenue_start_date": match.revenue_start_date,
            "revenue_end_date": match.revenue_end_date,
            "amount": match.amount,
        },
    )
    session.commit()
    session.refresh(match)
    return ApiEnvelope(data=revenue_match_response(session, match, payload.revenue_record_ids))


@router.post("/revenue/batch", response_model=ApiEnvelope[list[RevenueMatchRead]], status_code=201)
def create_revenue_match_batch(
    payload: RevenueMatchBatchCreate,
    operator: str = "admin",
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[list[RevenueMatchRead]]:
    return apply_revenue_match_batch(payload, operator, session, current_user)


def apply_revenue_match_batch(payload, operator, session, current_user, *, commit=True):
    """Confirm one bank transaction against revenue records from one or more channels.

    RevenueBankMatch keeps a single channel for reporting, so a cross-channel selection is
    persisted as one confirmed match per channel inside the same database transaction.
    """
    ensure_permission(session, current_user, "reconciliation.manage")
    mutation_lock(session)
    bank_transaction = session.scalar(
        select(BankTransaction)
        .where(BankTransaction.id == payload.bank_transaction_id)
        .with_for_update()
    )
    if bank_transaction is None:
        raise HTTPException(status_code=404, detail="Bank transaction not found")
    ensure_store_access(session, current_user, bank_transaction.store_id)
    if bank_transaction.direction != "income":
        raise HTTPException(status_code=409, detail="Bank transaction is not income")
    protect_payment_bank(session, bank_transaction.id, matching=True)
    if bank_transaction.special_type is not None or bank_transaction.direct_posting_type is not None:
        raise HTTPException(status_code=409, detail="Special bank transactions cannot be matched")
    if bank_transaction.ledger_period:
        ledger = session.scalar(
            select(Ledger).where(
                Ledger.store_id == bank_transaction.store_id,
                Ledger.period == bank_transaction.ledger_period,
            )
        )
        if ledger is not None and ledger.status == LedgerStatus.CLOSED.value:
            raise HTTPException(status_code=409, detail="Ledger is closed")
    existing_bank_match = session.scalar(
        select(RevenueBankMatch)
        .where(
            RevenueBankMatch.bank_transaction_id == bank_transaction.id,
            RevenueBankMatch.status != MatchStatus.REJECTED.value,
        )
        .limit(1)
    )
    if existing_bank_match is not None:
        raise HTTPException(status_code=409, detail="Bank transaction already matched")
    if len(payload.revenue_record_ids) != len(set(payload.revenue_record_ids)):
        raise HTTPException(status_code=422, detail="Revenue record IDs must be unique")

    records = list(
        session.scalars(
            select(RevenueRecord).where(RevenueRecord.is_bank_direct.is_(False), RevenueRecord.id.in_(payload.revenue_record_ids))
        )
    )
    records_by_id = {record.id: record for record in records}
    if len(records_by_id) != len(payload.revenue_record_ids):
        raise HTTPException(status_code=404, detail="Revenue record not found")
    invalid_record = next(
        (
            record
            for record in records
            if record.store_id != bank_transaction.store_id
        ),
        None,
    )
    if invalid_record is not None:
        raise HTTPException(status_code=409, detail="Revenue record does not belong to selected bank transaction")

    channel_names = {record.channel for record in records}
    channels = {
        channel.name: channel
        for channel in session.scalars(
            select(RevenueChannel).where(RevenueChannel.name.in_(channel_names))
        )
    }
    inactive_or_missing_channel = next(
        (
            channel_name
            for channel_name in channel_names
            if channel_name not in channels
            or channels[channel_name].status != MasterDataStatus.ACTIVE.value
        ),
        None,
    )
    if inactive_or_missing_channel is not None:
        raise HTTPException(status_code=409, detail="Revenue channel is missing or inactive")

    total = sum((Decimal(record.net_amount) for record in records), Decimal("0.00"))
    if total <= 0:
        raise HTTPException(status_code=409, detail="Revenue records not found for selected range")
    if len(channel_names) > 1 and payload.amount != total:
        raise HTTPException(status_code=409, detail="Match amount must equal selected revenue net amount")
    existing_record_match = session.scalar(
        select(RevenueBankMatchRecord)
        .join(RevenueBankMatch, RevenueBankMatchRecord.revenue_bank_match_id == RevenueBankMatch.id)
        .where(
            RevenueBankMatchRecord.revenue_record_id.in_(payload.revenue_record_ids),
            RevenueBankMatch.status != MatchStatus.REJECTED.value,
        )
        .limit(1)
    )
    if existing_record_match is not None:
        raise HTTPException(status_code=409, detail="Revenue records already matched")

    records_by_channel: dict[str, list[RevenueRecord]] = {}
    for record_id in payload.revenue_record_ids:
        record = records_by_id[record_id]
        records_by_channel.setdefault(record.channel, []).append(record)

    match_specs: list[tuple[str, list[RevenueRecord], Decimal, date, date]] = []
    for channel, channel_records in records_by_channel.items():
        start_date = min(record.revenue_date for record in channel_records)
        end_date = max(record.revenue_date for record in channel_records)
        revenue_amount = sum(
            (Decimal(record.net_amount) for record in channel_records),
            Decimal("0.00"),
        )
        match_amount = payload.amount if len(channel_names) == 1 else revenue_amount
        channel_payload = RevenueMatchCreate(
            bank_transaction_id=bank_transaction.id,
            channel=channel,
            revenue_start_date=start_date,
            revenue_end_date=end_date,
            amount=match_amount,
            accounting_period=payload.accounting_period or bank_transaction.ledger_period,
            revenue_record_ids=[record.id for record in channel_records],
            confidence=payload.confidence,
            reason=payload.reason,
        )
        if overlapping_revenue_match(session, bank_transaction, channel_payload) is not None:
            raise HTTPException(status_code=409, detail="Revenue records already matched for selected range")
        match_specs.append((channel, channel_records, match_amount, start_date, end_date))

    matches: list[RevenueBankMatch] = []
    for channel, channel_records, channel_amount, start_date, end_date in match_specs:
        # Reuse the revoked row: the unique range key also covers rejected matches.
        match = session.scalar(
            select(RevenueBankMatch).where(
                RevenueBankMatch.bank_transaction_id == bank_transaction.id,
                RevenueBankMatch.channel == channel,
                RevenueBankMatch.revenue_start_date == start_date,
                RevenueBankMatch.revenue_end_date == end_date,
                RevenueBankMatch.status == MatchStatus.REJECTED.value,
            ).with_for_update()
        )
        if match is not None:
            for link in session.scalars(select(RevenueBankMatchRecord).where(
                RevenueBankMatchRecord.revenue_bank_match_id == match.id
            )).all():
                session.delete(link)
            session.flush()
            match.amount = channel_amount
            match.accounting_period = payload.accounting_period or bank_transaction.ledger_period
            match.status = MatchStatus.CONFIRMED.value
            match.confidence = payload.confidence
            match.reason = payload.reason
            match.confirmed_by = operator
            match.confirmed_at = utc_now()
            matches.append(match)
            continue
        match = RevenueBankMatch(
            bank_transaction_id=bank_transaction.id,
            channel=channel,
            revenue_start_date=start_date,
            revenue_end_date=end_date,
            amount=channel_amount,
            accounting_period=payload.accounting_period or bank_transaction.ledger_period,
            status=MatchStatus.CONFIRMED.value,
            confidence=payload.confidence,
            reason=payload.reason,
            confirmed_by=operator,
            confirmed_at=utc_now(),
        )
        session.add(match)
        matches.append(match)

    try:
        session.flush()
        for match, (_, channel_records, _, _, _) in zip(matches, match_specs, strict=True):
            session.add_all(
                [
                    RevenueBankMatchRecord(
                        revenue_bank_match_id=match.id,
                        revenue_record_id=record.id,
                    )
                    for record in channel_records
                ]
            )
        session.flush()
        matched_amount = sum((match.amount for match in matches), Decimal("0.00"))
        bank_transaction.matched_amount = Decimal(bank_transaction.matched_amount or 0) + matched_amount
        for match in matches:
            write_audit_log(
                session,
                actor=audit_actor(current_user, operator),
                action="revenue_match.create",
                resource_type="revenue_bank_match",
                resource_id=match.id,
                summary="创建收入流水匹配",
                metadata={
                    "bank_transaction_id": match.bank_transaction_id,
                    "channel": match.channel,
                    "amount": match.amount,
                },
            )
            write_audit_log(
                session,
                actor=audit_actor(current_user, operator),
                action="revenue_match.confirm",
                resource_type="revenue_bank_match",
                resource_id=match.id,
                summary="确认收入流水匹配",
                metadata={
                    "bank_transaction_id": match.bank_transaction_id,
                    "channel": match.channel,
                    "amount": match.amount,
                },
            )
        if commit:
            session.commit()
        else:
            session.flush()
    except IntegrityError as exc:
        if commit:
            session.rollback()
        raise HTTPException(status_code=409, detail="Revenue bank match already exists") from exc

    for match in matches:
        session.refresh(match)
    record_ids_by_match = revenue_match_record_ids_map(session, [match.id for match in matches])
    return ApiEnvelope(
        data=[
            revenue_match_response(session, match, record_ids_by_match.get(match.id, []))
            for match in matches
        ]
    )


@router.post("/revenue/{match_id}/confirm", response_model=ApiEnvelope[RevenueMatchRead])
def confirm_revenue_match(
    match_id: str,
    operator: str = "system",
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[RevenueMatchRead]:
    ensure_permission(session, current_user, "reconciliation.manage")
    mutation_lock(session)
    match = session.get(RevenueBankMatch, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Revenue match not found")
    bank_transaction = session.get(BankTransaction, match.bank_transaction_id)
    if bank_transaction is None:
        raise HTTPException(status_code=409, detail="Matched bank transaction is missing")
    ensure_store_access(session, current_user, bank_transaction.store_id)
    if match.status == MatchStatus.CONFIRMED.value:
        return ApiEnvelope(data=match)
    if match.status == MatchStatus.REJECTED.value:
        raise HTTPException(status_code=409, detail="Rejected match cannot be confirmed")

    remaining_bank_amount = Decimal(bank_transaction.amount) - Decimal(bank_transaction.matched_amount or 0)
    if match.amount > remaining_bank_amount:
        raise HTTPException(status_code=409, detail="Match amount exceeds remaining bank amount")

    match.status = MatchStatus.CONFIRMED.value
    match.confirmed_by = operator
    match.confirmed_at = utc_now()
    bank_transaction.matched_amount = Decimal(bank_transaction.matched_amount or 0) + match.amount
    write_audit_log(
        session,
        actor=audit_actor(current_user, operator),
        action="revenue_match.confirm",
        resource_type="revenue_bank_match",
        resource_id=match.id,
        summary="确认收入流水匹配",
        metadata={
            "bank_transaction_id": match.bank_transaction_id,
            "channel": match.channel,
            "amount": match.amount,
        },
    )
    session.commit()
    session.refresh(match)
    return ApiEnvelope(data=revenue_match_response(session, match))


@router.post("/revenue/{match_id}/reject", response_model=ApiEnvelope[RevenueMatchRead])
def reject_revenue_match(
    match_id: str,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[RevenueMatchRead]:
    ensure_permission(session, current_user, "reconciliation.manage")
    mutation_lock(session)
    match = session.get(RevenueBankMatch, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Revenue match not found")
    bank_transaction = session.get(BankTransaction, match.bank_transaction_id)
    if bank_transaction is None:
        raise HTTPException(status_code=409, detail="Matched bank transaction is missing")
    ensure_store_access(session, current_user, bank_transaction.store_id)
    if match.status == MatchStatus.CONFIRMED.value:
        raise HTTPException(status_code=409, detail="Confirmed match cannot be rejected")
    match.status = MatchStatus.REJECTED.value
    write_audit_log(
        session,
        actor=audit_actor(current_user),
        action="revenue_match.reject",
        resource_type="revenue_bank_match",
        resource_id=match.id,
        summary="驳回收入流水匹配候选",
    )
    session.commit()
    session.refresh(match)
    return ApiEnvelope(data=revenue_match_response(session, match))


@router.post("/revenue/{match_id}/unmatch", response_model=ApiEnvelope[RevenueMatchRead])
def unmatch_revenue_match(
    match_id: str,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[RevenueMatchRead]:
    ensure_permission(session, current_user, "reconciliation.manage")
    mutation_lock(session)
    match = session.get(RevenueBankMatch, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Revenue match not found")
    bank_transaction = session.get(BankTransaction, match.bank_transaction_id)
    if bank_transaction is None:
        raise HTTPException(status_code=409, detail="Matched bank transaction is missing")
    ensure_store_access(session, current_user, bank_transaction.store_id)
    if match.status != MatchStatus.CONFIRMED.value:
        raise HTTPException(status_code=409, detail="Only confirmed match can be unmatched")

    bank_transaction.matched_amount = max(
        Decimal("0.00"),
        Decimal(bank_transaction.matched_amount or 0) - Decimal(match.amount or 0),
    )
    match.status = MatchStatus.REJECTED.value
    match.confirmed_by = None
    match.confirmed_at = None
    write_audit_log(
        session,
        actor=audit_actor(current_user),
        action="revenue_match.unmatch",
        resource_type="revenue_bank_match",
        resource_id=match.id,
        summary="解除收入流水匹配",
        metadata={
            "bank_transaction_id": match.bank_transaction_id,
            "channel": match.channel,
            "amount": match.amount,
        },
    )
    session.commit()
    session.refresh(match)
    return ApiEnvelope(data=revenue_match_response(session, match))


@router.get("/approval-accounting/{approval_id}")
def read_approval_accounting(approval_id: str, session: Session = Depends(get_session), current_user: User = Depends(get_current_user)):
    ensure_permission(session, current_user, "reconciliation.view")
    approval = session.get(ApprovalInstance, approval_id)
    if approval is None:
        raise HTTPException(404, "审批单不存在")
    ensure_store_access(session, current_user, approval.store_id)
    return ApiEnvelope(data=accounting.read_plan(session, approval_id))


@router.post("", response_model=ApiEnvelope[MatchRead], status_code=201)
def create_match_candidate(
    payload: MatchCreate,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[MatchRead]:
    return _create_match_candidate(payload, session, current_user)


def _create_match_candidate(
    payload: MatchCreate,
    session: Session,
    current_user: User,
    *, commit: bool = True,
) -> ApiEnvelope[MatchRead]:
    ensure_permission(session, current_user, "reconciliation.manage")
    expense_item = session.get(ExpenseItem, payload.expense_item_id)
    if expense_item is None:
        raise HTTPException(status_code=404, detail="Expense item not found")
    if expense_item.source == "bank_direct":
        raise HTTPException(status_code=409, detail="银行直接入账费用无需再次匹配")
    ensure_store_access(session, current_user, expense_item.store_id)
    bank_transaction = session.get(BankTransaction, payload.bank_transaction_id)
    if bank_transaction is None:
        raise HTTPException(status_code=404, detail="Bank transaction not found")
    mutation_lock(session)
    ensure_store_access(session, current_user, expense_item.store_id)
    ensure_store_access(session, current_user, bank_transaction.store_id)
    verify_approval_source(session, expense_item, audit_actor(current_user))
    from app.modules.preopening.service import ensure_operating
    ensure_operating(session, expense_item, bank_transaction)
    ensure_store_access(session, current_user, bank_transaction.store_id)
    if bank_transaction.direction != "expense":
        raise HTTPException(status_code=409, detail="Bank transaction is not expense")
    protect_payment_bank(session, bank_transaction.id, matching=True)
    if bank_transaction.special_type is not None or bank_transaction.direct_posting_type is not None:
        raise HTTPException(status_code=409, detail="Special bank transactions cannot be matched")
    if expense_item.store_id != bank_transaction.store_id:
        raise HTTPException(status_code=409, detail="Store mismatch")
    accounting.protect_expense_changes(session, expense_item, {key: value for key, value in {'category_l1': payload.category_l1, 'category_l2': payload.category_l2}.items() if value is not None})
    existing_match = session.scalar(
        select(ExpenseBankMatch).where(
            ExpenseBankMatch.expense_item_id == payload.expense_item_id,
            ExpenseBankMatch.bank_transaction_id == payload.bank_transaction_id,
        )
    )
    if existing_match is not None:
        if existing_match.status == MatchStatus.CONFIRMED.value:
            raise HTTPException(status_code=409, detail="This bank transaction is already matched to the approval")
        payload_category_l1, payload_category_l2 = normalized_expense_category_payload(
            payload.category_l1,
            payload.category_l2,
        )
        if payload.category_l1 is not None:
            expense_item.category_l1 = payload_category_l1
        if payload.category_l2 is not None:
            expense_item.category_l2 = payload_category_l2
        mark_expense_fields_user_edited(
            expense_item,
            {
                field
                for field, value in {
                    "category_l1": payload.category_l1,
                    "category_l2": payload.category_l2,
                }.items()
                if value is not None
            },
        )
        ensure_approval_expense_category_selected(session, expense_item)
        existing_match.accrual_coverage_json = payload.accrual_coverage.model_dump_json() if payload.accrual_coverage else None
        for key, value in payload.model_dump(exclude={"category_l1", "category_l2", "accounting_allocations", "accounting_version", "accrual_coverage"}).items():
            setattr(existing_match, key, value)
        accounting.prepare_candidate(session, existing_match, expense_item, payload.accounting_allocations, payload.accounting_version)
        existing_match.status = MatchStatus.CANDIDATE.value
        existing_match.confirmed_by = None
        existing_match.confirmed_at = None
        refresh_approval_processing_status(session, expense_item.approval_instance_id)
        if commit:
            session.commit()
        else:
            session.flush()
        session.refresh(existing_match)
        return ApiEnvelope(data=existing_match)

    # ✅ 允许入账账期与银行流水归属账期不一致（用户的会计判断）
    # 银行流水归属账期仍保留在 bank_transaction.ledger_period 字段中，可追溯
    # if payload.accounting_period and bank_transaction.ledger_period and payload.accounting_period != bank_transaction.ledger_period:
    #     raise HTTPException(status_code=409, detail="Accounting period does not match bank transaction period")
    payload_data = payload.model_dump(exclude={"category_l1", "category_l2", "accounting_allocations", "accounting_version", "accrual_coverage"})
    payload_category_l1, payload_category_l2 = normalized_expense_category_payload(
        payload.category_l1,
        payload.category_l2,
    )
    if payload.category_l1 is not None:
        expense_item.category_l1 = payload_category_l1
    if payload.category_l2 is not None:
        expense_item.category_l2 = payload_category_l2
    mark_expense_fields_user_edited(
        expense_item,
        {
            field
            for field, value in {
                "category_l1": payload.category_l1,
                "category_l2": payload.category_l2,
            }.items()
            if value is not None
        },
    )
    ensure_approval_expense_category_selected(session, expense_item)
    match = ExpenseBankMatch(**payload_data, status=MatchStatus.CANDIDATE.value)
    match.accrual_coverage_json = payload.accrual_coverage.model_dump_json() if payload.accrual_coverage else None
    accounting.prepare_candidate(session, match, expense_item, payload.accounting_allocations, payload.accounting_version)
    session.add(match)
    session.flush()
    refresh_approval_processing_status(session, expense_item.approval_instance_id)
    write_audit_log(
        session,
        actor=audit_actor(current_user),
        action="match.create",
        resource_type="expense_bank_match",
        resource_id=match.id,
        summary="创建流水匹配候选",
        metadata={
            "expense_item_id": match.expense_item_id,
            "bank_transaction_id": match.bank_transaction_id,
            "amount": match.amount,
        },
    )
    if commit:
        session.commit()
    else:
        session.flush()
    session.refresh(match)
    return ApiEnvelope(data=match)


@router.post("/auto-suggest", response_model=ApiEnvelope[AutoMatchResult], status_code=201)
def auto_suggest_matches(
    store_id: str | None = None,
    ledger_period: str | None = None,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[AutoMatchResult]:
    ensure_permission(session, current_user, "reconciliation.manage")
    mutation_lock(session)
    expense_query = select(ExpenseItem).where(ExpenseItem.source != "bank_direct",
        ExpenseItem.payment_status.in_(
            [ExpensePaymentStatus.UNPAID.value, ExpensePaymentStatus.PARTIAL_PAID.value]
        )
    )
    bank_query = select(BankTransaction).where(
        BankTransaction.direction == "expense",
        BankTransaction.special_type.is_(None),
        BankTransaction.is_archived.is_(False),
        BankTransaction.id.not_in(reserved_payment_bank_ids()),
        BankTransaction.direct_posting_type.is_(None),
    )
    if store_id:
        ensure_store_access(session, current_user, store_id)
        expense_query = expense_query.where(ExpenseItem.store_id == store_id)
        bank_query = bank_query.where(BankTransaction.store_id == store_id)
    else:
        expense_query = expense_query.where(scoped_store_condition(session, current_user, ExpenseItem.store_id))
        bank_query = bank_query.where(scoped_store_condition(session, current_user, BankTransaction.store_id))
    if ledger_period:
        expense_query = expense_query.where(ExpenseItem.ledger_period == ledger_period)
        bank_query = bank_query.where(BankTransaction.ledger_period == ledger_period)

    expense_query = expense_query.where(ExpenseItem.expense_scope == "operating")
    expenses = list(session.scalars(expense_query.order_by(ExpenseItem.created_at.asc())))
    bank_transactions = [
        transaction
        for transaction in session.scalars(bank_query.order_by(BankTransaction.occurred_at.asc()))
        if Decimal(transaction.amount) > Decimal(transaction.matched_amount or 0)
    ]
    existing_pairs = {
        (match.expense_item_id, match.bank_transaction_id)
        for match in session.scalars(select(ExpenseBankMatch))
    }

    created_matches: list[ExpenseBankMatch] = []
    used_expense_ids: set[str] = set()
    used_bank_ids: set[str] = set()
    skipped_count = 0

    for expense in expenses:
        if expense.id in used_expense_ids:
            continue
        for transaction in bank_transactions:
            if transaction.id in used_bank_ids:
                continue
            if (expense.id, transaction.id) in existing_pairs:
                skipped_count += 1
                continue
            if expense.store_id != transaction.store_id or expense.ledger_period != transaction.ledger_period:
                continue
            remaining_expense_amount = Decimal(expense.amount) - confirmed_expense_match_amount(session, expense.id)
            remaining_bank_amount = Decimal(transaction.amount) - Decimal(transaction.matched_amount or 0)
            if remaining_expense_amount <= 0 or remaining_expense_amount != remaining_bank_amount:
                continue

            confidence = Decimal("98.00") if expense.supplier_name and expense.supplier_name == transaction.counterparty_name else Decimal("92.00")
            reason = "金额、门店和账期一致"
            if confidence == Decimal("98.00"):
                reason = "金额、门店、账期和供应商一致"
            match = ExpenseBankMatch(
                expense_item_id=expense.id,
                bank_transaction_id=transaction.id,
                amount=remaining_expense_amount,
                status=MatchStatus.CANDIDATE.value,
                confidence=confidence,
                reason=reason,
            )
            session.add(match)
            created_matches.append(match)
            existing_pairs.add((expense.id, transaction.id))
            used_expense_ids.add(expense.id)
            used_bank_ids.add(transaction.id)
            break

    if created_matches:
        session.flush()
    write_audit_log(
        session,
        actor=audit_actor(current_user),
        action="match.auto_suggest",
        resource_type="expense_bank_match",
        summary=f"自动生成匹配候选：{len(created_matches)} 条",
        metadata={"store_id": store_id, "ledger_period": ledger_period, "skipped_count": skipped_count},
    )
    session.commit()
    for match in created_matches:
        session.refresh(match)
    return ApiEnvelope(
        data=AutoMatchResult(
            created_count=len(created_matches),
            skipped_count=skipped_count,
            matches=created_matches,
        )
    )


@router.get(
    "/reconciliation/candidates",
    response_model=ApiEnvelope[ReconciliationCandidateResult],
)
def list_reconciliation_candidates(
    bank_transaction_id: str | None = Query(default=None),
    template_id: str | None = Query(default=None),
    store_id: str | None = Query(default=None),
    ledger_period: str | None = Query(default=None),
    approval_no: str | None = Query(default=None),
    exclude_match_id: str | None = Query(default=None),
    approval_only: bool = Query(default=False),
    compact: bool = Query(default=False),
    page_size: int = Query(default=50, ge=1, le=100),
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[ReconciliationCandidateResult]:
    ensure_permission(session, current_user, "reconciliation.view")
    approval_search = approval_no.strip() if approval_no and approval_no.strip() else None
    bank_transaction = session.get(BankTransaction, bank_transaction_id) if bank_transaction_id else None
    if bank_transaction_id and bank_transaction is None:
        raise HTTPException(status_code=404, detail="Bank transaction not found")
    if bank_transaction is not None:
        if not bank_transaction.store_id:
            raise HTTPException(status_code=409, detail="Bank transaction must belong to a store")
        ensure_store_access(session, current_user, bank_transaction.store_id)
    ensure_store_access(session, current_user, store_id)
    if bank_transaction is not None and bank_transaction.direction != "expense":
        raise HTTPException(status_code=409, detail="Only expense bank transactions can match approvals")
    if bank_transaction is not None and store_id and bank_transaction.store_id != store_id:
        raise HTTPException(status_code=409, detail="Bank transaction belongs to another store")

    excluded_match = session.get(ExpenseBankMatch, exclude_match_id) if exclude_match_id else None
    if excluded_match and bank_transaction is None:
        raise HTTPException(status_code=409, detail="Exclude match requires bank transaction")
    if excluded_match and bank_transaction is not None and excluded_match.bank_transaction_id != bank_transaction.id:
        raise HTTPException(status_code=409, detail="Excluded match belongs to another bank transaction")
    remaining_bank_amount = Decimal("0.00")
    if bank_transaction is not None:
        remaining_bank_amount = Decimal(bank_transaction.amount) - active_bank_match_amount(
            session,
            bank_transaction.id,
            exclude_match_id=exclude_match_id,
        )

    query = (
        select(ExpenseItem, ApprovalInstance, ApprovalTemplate)
        .where(canonical_expense_condition())
        .options(defer(ApprovalInstance.raw_payload))
        .outerjoin(ApprovalInstance, approval_expense_join_condition())
        .outerjoin(ApprovalTemplate, ApprovalInstance.template_id == ApprovalTemplate.id)
        .where(
            or_(
                ExpenseItem.source != "dingtalk",
                ApprovalTemplate.is_enabled.is_(True),
            )
        )
        .where(ExpenseItem.source.notin_(["revenue_fee", "accrual"]))
        .where(or_(ApprovalInstance.approval_status.is_(None), ~func.lower(ApprovalInstance.approval_status).in_(["terminated", "canceled", "cancelled", "cancel", "withdrawn", "refuse", "reject", "rejected", "refused", "deny", "return", "returned", "退回", "撤销", "已撤销"])))
        .where(ExpenseItem.amount > 0)
    )
    from app.modules.preopening.eligibility import dual_unclaimed
    query = query.where(or_(ExpenseItem.expense_scope == "operating", dual_unclaimed()))
    if not approval_search:
        query = query.where(
            or_(ApprovalInstance.id.is_not(None), ExpenseItem.payment_status.in_(
                [ExpensePaymentStatus.UNPAID.value, ExpensePaymentStatus.PARTIAL_PAID.value]
            ))
        )
    if template_id:
        query = query.where(ApprovalInstance.template_id == template_id)
    if approval_only:
        query = query.where(*real_approval_candidate_filter())
    target_store_id = store_id or (bank_transaction.store_id if bank_transaction is not None else None)
    if target_store_id:
        query = query.where(ExpenseItem.store_id == target_store_id)
    else:
        query = query.where(scoped_store_condition(session, current_user, ExpenseItem.store_id))
    if ledger_period and not approval_search:
        query = query.where(ExpenseItem.ledger_period == ledger_period)
    if approval_search:
        like = f"%{approval_search}%"
        query = query.where(
            (ApprovalInstance.approval_no.ilike(like))
            | (ApprovalInstance.dingtalk_instance_id.ilike(like))
            | (ExpenseItem.source_document_id.ilike(like))
        )

    rows = session.execute(query.order_by(ExpenseItem.expense_date.desc(), ExpenseItem.created_at.desc())).all()
    line_document_ids = {
        expense.source_document_id.split(":", 1)[0]
        for expense, _approval, _template in rows
        if expense.source == "dingtalk" and expense.source_document_id and ":" in expense.source_document_id
    }
    template_ids = {approval.template_id for _, approval, _ in rows if approval is not None}
    mappings_by_template: dict[str, list[TemplateFieldMapping]] = {}
    if template_ids:
        for mapping in session.scalars(
            select(TemplateFieldMapping).where(
                TemplateFieldMapping.template_id.in_(template_ids),
                TemplateFieldMapping.show_in_list.is_(True),
            ).order_by(TemplateFieldMapping.sort_order.asc(), TemplateFieldMapping.created_at.asc())
        ):
            mappings_by_template.setdefault(mapping.template_id, []).append(mapping)
    expense_ids = [expense.id for expense, _, _ in rows]
    confirmed_query = select(ExpenseBankMatch.expense_item_id, func.sum(ExpenseBankMatch.amount)).where(
        ExpenseBankMatch.expense_item_id.in_(expense_ids),
        ExpenseBankMatch.status == MatchStatus.CONFIRMED.value,
    )
    if exclude_match_id:
        confirmed_query = confirmed_query.where(ExpenseBankMatch.id != exclude_match_id)
    confirmed_amounts = dict(session.execute(confirmed_query.group_by(ExpenseBankMatch.expense_item_id)).all()) if expense_ids else {}
    display_fields_cache: dict[str, dict] = {}
    approval_response_cache: dict[str, ApprovalInstanceRead] = {}
    approval_stats = approval_expense_stats_map(
        session,
        list({approval.id for _, approval, _ in rows if approval is not None}),
        exclude_match_id=exclude_match_id,
    )

    candidates_by_approval_id: dict[str, ReconciliationExpenseCandidate] = {}
    candidates_without_approval: list[ReconciliationExpenseCandidate] = []
    active_expense_ids = {
        match.expense_item_id
        for match in session.scalars(
            select(ExpenseBankMatch).where(
                ExpenseBankMatch.expense_item_id.in_(expense_ids),
                ExpenseBankMatch.status == MatchStatus.CANDIDATE.value,
                ExpenseBankMatch.id != exclude_match_id,
            )
        )
    }
    for expense, approval, template in rows:
        if not approval_search and approval is not None:
            stats = approval_stats.get(approval.id, {})
            if approval.processing_status == "manual_matched" or Decimal(stats.get("remaining_match_amount", 0)) <= 0:
                continue
        if (
            expense.source == "dingtalk"
            and expense.source_document_id
            and ":" not in expense.source_document_id
            and expense.source_document_id in line_document_ids
        ):
            continue
        # An explicit approval lookup must remain searchable even when another
        # bank has an unconfirmed suggestion. This does not confirm that match.
        if expense.id in active_expense_ids and not approval_search:
            continue
        remaining_expense_amount = Decimal(expense.amount) - Decimal(confirmed_amounts.get(expense.id) or 0)
        if approval is not None:
            remaining_expense_amount = Decimal(approval_stats.get(approval.id, {}).get("remaining_match_amount", 0))
        if remaining_expense_amount <= 0 and not approval_search:
            continue
        approval_total_amount = (
            Decimal(str(approval_stats[approval.id]["total_expense_amount"]))
            if approval is not None and approval.id in approval_stats
            else None
        )
        score, reason = candidate_score(
            bank_transaction,
            expense,
            remaining_expense_amount,
            approval_total_amount=approval_total_amount,
        )
        candidate = ReconciliationExpenseCandidate(
            expense_item=expense,
            approval_instance=None,
            template_name=template.name if template else None,
            display_fields={},
            remaining_amount=remaining_expense_amount,
            score=score,
            reason=reason,
        )
        if approval is None:
            candidates_without_approval.append(candidate)
            continue
        existing = candidates_by_approval_id.get(approval.id)
        if existing is None:
            candidates_by_approval_id[approval.id] = candidate
            continue
        if candidate.score > existing.score or (
            candidate.score == existing.score
            and candidate.expense_item.created_at > existing.expense_item.created_at
        ):
            candidates_by_approval_id[approval.id] = candidate

    candidates = list(candidates_by_approval_id.values()) + candidates_without_approval
    candidates.sort(
        key=lambda item: (
            item.score,
            item.expense_item.expense_date or item.expense_item.created_at.date(),
            item.expense_item.created_at,
        ),
        reverse=True,
    )
    selected_candidates = candidates[: min(page_size, 100)]
    approvals_by_expense = {expense.id: approval for expense, approval, _ in rows}
    selected_approvals = {approval.id: approval for candidate in selected_candidates
                          if (approval := approvals_by_expense.get(candidate.expense_item.id)) is not None}
    payload_ids = [approval.id for approval in selected_approvals.values()
                   if not compact or mappings_by_template.get(approval.template_id)]
    if payload_ids:
        # Rank first; large original forms are loaded only for displayed approvals.
        session.scalars(select(ApprovalInstance).where(ApprovalInstance.id.in_(payload_ids))).all()
    for candidate in selected_candidates:
        approval = approvals_by_expense.get(candidate.expense_item.id)
        if approval is None:
            continue
        if approval.id not in approval_response_cache:
            approval_response_cache[approval.id] = approval_instance_response(
                approval, approval_stats.get(approval.id), compact=compact)
            display_fields_cache[approval.id] = display_fields_for_instance(mappings_by_template, approval)
        candidate.approval_instance = approval_response_cache[approval.id]
        candidate.display_fields = display_fields_cache[approval.id]
    return ApiEnvelope(
        data=ReconciliationCandidateResult(
            bank_transaction=bank_transaction,
            remaining_amount=remaining_bank_amount,
            candidates=selected_candidates,
        )
    )


from pydantic import BaseModel, Field


class PaidAccountingUpdate(BaseModel):
    enabled: bool


@router.put("/reconciliation/approvals/{approval_id}/paid-accounting")
def set_paid_accounting(approval_id: str, payload: PaidAccountingUpdate,
    session: Session = Depends(get_session), current_user: User = Depends(get_current_user)):
    from app.models import ApprovalPaidAccounting
    from app.modules.accrual_accounting import ensure_approval_open
    ensure_permission(session, current_user, "reconciliation.manage")
    mutation_lock(session)
    approval = session.scalar(select(ApprovalInstance).where(ApprovalInstance.id == approval_id).with_for_update())
    if approval is None:
        raise HTTPException(404, "审批单不存在")
    ensure_store_access(session, current_user, approval.store_id)
    ensure_approval_open(session, approval)
    existing = session.get(ApprovalPaidAccounting, approval_id)
    if existing:
        if session.scalar(select(Ledger.id).where(Ledger.store_id == approval.store_id,
                Ledger.period == existing.period, Ledger.status == "closed").with_for_update()):
            raise HTTPException(409, f"{existing.period} 已封账，不能改变实付入账方式")
    if payload.enabled:
        accounting.enable_paid_accounting(session, approval, audit_actor(current_user))
    elif existing:
        session.delete(existing)
    if not payload.enabled:
        write_audit_log(session, actor=audit_actor(current_user), action="approval.paid_accounting.update",
            resource_type="approval_instance", resource_id=approval_id, summary="恢复审批金额入账",
            metadata={"before": existing is not None, "after": False, "period": existing.period if existing else None})
    session.commit()
    return ApiEnvelope(data={"enabled": payload.enabled})


@router.get("/reconciliation/partial-approvals")
def list_partial_approvals(
    store_id: str,
    keyword: str | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    ensure_permission(session, current_user, "reconciliation.view")
    ensure_store_access(session, current_user, store_id)
    confirmed_ids = select(ApprovalInstance.id).join(ExpenseItem, approval_expense_join_condition()).join(
        ExpenseBankMatch, ExpenseBankMatch.expense_item_id == ExpenseItem.id).where(
        ExpenseItem.store_id == store_id, ExpenseBankMatch.status == "confirmed",
        ExpenseBankMatch.expense_scope == "operating", ApprovalInstance.expense_scope == "operating")
    query = select(ApprovalInstance, ApprovalTemplate.name).options(defer(ApprovalInstance.raw_payload)).join(
        ApprovalTemplate, ApprovalTemplate.id == ApprovalInstance.template_id).where(ApprovalInstance.id.in_(confirmed_ids))
    if keyword and keyword.strip():
        query = query.where(or_(ApprovalInstance.approval_no.contains(keyword.strip(), autoescape=True),
            ApprovalInstance.applicant_name.contains(keyword.strip(), autoescape=True)))
    rows = session.execute(query.order_by(ApprovalInstance.submit_at.desc().nullslast(), ApprovalInstance.id)).all()
    stats = approval_expense_stats_map(session, [approval.id for approval, _ in rows])
    partials = [(approval, name, stats[approval.id]) for approval, name in rows
        if Decimal(stats[approval.id]["confirmed_match_amount"]) > 0 and Decimal(stats[approval.id]["remaining_match_amount"]) > 0]
    selected = partials[(page - 1) * page_size:page * page_size]
    paid_ids = set(session.scalars(select(ApprovalPaidAccounting.approval_id).where(
        ApprovalPaidAccounting.approval_id.in_([approval.id for approval, _, _ in selected])))) if selected else set()
    items = [{"approval_id": approval.id, "approval_no": approval.approval_no or approval.dingtalk_instance_id,
        "applicant_name": approval.applicant_name, "template_name": name, "approval_status": approval.approval_status,
        "processing_status": "partial_matched", "total_amount": stat["total_expense_amount"],
        "matched_amount": stat["confirmed_match_amount"], "remaining_amount": stat["remaining_match_amount"],
        "confirmed_payment_count": stat["confirmed_payment_count"],
        "sync_conflict_count": stat["sync_conflict_expense_item_count"],
        "paid_accounting": approval.id in paid_ids} for approval, name, stat in selected]
    return ApiEnvelope(data={"items": items, "total": len(partials), "page": page, "page_size": page_size})


@router.get(
    "/reconciliation/records",
    response_model=ApiEnvelope[Page[ReconciliationRecord]],
)
def list_reconciliation_records(
    status: str = MatchStatus.CONFIRMED.value,
    accounting_period: str | None = None,
    store_id: str | None = None,
    amount: Decimal | None = Query(default=None, ge=0),
    approval_no: str | None = None,
    occurred_start: date | None = None,
    occurred_end: date | None = None,
    page: int = 1,
    page_size: int = 50,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[Page[ReconciliationRecord]]:
    ensure_permission(session, current_user, "reconciliation.view")
    if occurred_start and occurred_end and occurred_start > occurred_end:
        raise HTTPException(status_code=422, detail="开始日期不能晚于结束日期")
    query = (
        select(ExpenseBankMatch, BankTransaction, ExpenseItem, ApprovalInstance, ApprovalTemplate)
        .join(BankTransaction, ExpenseBankMatch.bank_transaction_id == BankTransaction.id)
        .join(ExpenseItem, ExpenseBankMatch.expense_item_id == ExpenseItem.id)
        .outerjoin(ApprovalInstance, approval_expense_join_condition())
        .outerjoin(ApprovalTemplate, ApprovalInstance.template_id == ApprovalTemplate.id)
        .where(ExpenseBankMatch.status == status, ExpenseBankMatch.expense_scope == "operating")
        .order_by(ExpenseBankMatch.confirmed_at.desc().nullslast(), ExpenseBankMatch.created_at.desc())
    )
    if accounting_period:
        # A match may intentionally be posted to a period different from either
        # source record's ledger period. Keep it visible from any related period.
        query = query.where(
            or_(
                ExpenseBankMatch.accounting_period == accounting_period,
                ExpenseItem.approval_instance_id.in_(select(accounting.ApprovalAccountingAllocation.approval_id).where(accounting.ApprovalAccountingAllocation.period == accounting_period)),
                BankTransaction.ledger_period == accounting_period,
                ExpenseItem.ledger_period == accounting_period,
            )
        )
    if store_id:
        ensure_store_access(session, current_user, store_id)
        query = query.where(ExpenseItem.store_id == store_id)
    else:
        query = query.where(scoped_store_condition(session, current_user, ExpenseItem.store_id))

    if amount is not None:
        query = query.where(ExpenseBankMatch.amount == amount)
    if approval_no and approval_no.strip():
        query = query.where(ApprovalInstance.approval_no.contains(approval_no.strip(), autoescape=True))
    if occurred_start or occurred_end:
        from app.models import BankPaymentSettlement, BankPaymentSettlementLink
        real = aliased(BankTransaction)
        settled_ids = select(BankPaymentSettlement.source_bank_transaction_id).where(BankPaymentSettlement.status == "completed")
        real_sources = select(BankPaymentSettlement.source_bank_transaction_id).join(
            BankPaymentSettlementLink, BankPaymentSettlementLink.settlement_id == BankPaymentSettlement.id).join(
            real, real.id == BankPaymentSettlementLink.bank_transaction_id).where(BankPaymentSettlement.status == "completed")
        ordinary = [BankTransaction.id.not_in(settled_ids)]
        if occurred_start:
            since = datetime.combine(occurred_start, datetime.min.time())
            ordinary.append(BankTransaction.occurred_at >= since)
            real_sources = real_sources.where(real.occurred_at >= since)
        if occurred_end:
            until = datetime.combine(occurred_end, datetime.min.time()) + timedelta(days=1)
            ordinary.append(BankTransaction.occurred_at < until)
            real_sources = real_sources.where(real.occurred_at < until)
        query = query.where(or_(and_(*ordinary), BankTransaction.id.in_(real_sources)))

    page = max(page, 1)
    page_size = min(max(page_size, 1), 200)
    total = session.scalar(select(func.count()).select_from(query.subquery())) or 0
    rows = session.execute(query.offset((page - 1) * page_size).limit(page_size)).all()
    template_ids = {approval.template_id for _, _, _, approval, _ in rows if approval is not None}
    approval_stats = approval_expense_stats_map(
        session,
        list({approval.id for _, _, _, approval, _ in rows if approval is not None}),
    )
    mappings_by_template: dict[str, list[TemplateFieldMapping]] = {
        current_template_id: list(
            session.scalars(
                select(TemplateFieldMapping)
                .where(
                    TemplateFieldMapping.template_id == current_template_id,
                    TemplateFieldMapping.show_in_list.is_(True),
                )
                .order_by(TemplateFieldMapping.sort_order.asc(), TemplateFieldMapping.created_at.asc())
            )
        )
        for current_template_id in template_ids
    }
    settled = completed_payments(session, [bank.id for _, bank, _, _, _ in rows])
    from app.models import ApprovalChangeNotice
    pending_approvals = set(session.execute(select(ApprovalChangeNotice.approval_id, ApprovalChangeNotice.store_id).where(
        ApprovalChangeNotice.approval_id.in_([a.id for _, _, _, a, _ in rows if a]), ApprovalChangeNotice.status == "pending")).all())
    accounting.annotate_matches(session, [row[0] for row in rows])
    records = [
        ReconciliationRecord(
            approval_change_pending=bool(approval and (approval.id, expense.store_id) in pending_approvals),
            match=match,
            settled_bank_transactions=settled.get(bank_transaction.id, []),
            bank_transaction=bank_transaction,
            expense_item=expense,
            approval_instance=approval_instance_response(
                approval,
                approval_stats.get(approval.id) if approval is not None else None,
            ),
            template_name=template.name if template else None,
            display_fields=display_fields_for_instance(mappings_by_template, approval),
        )
        for match, bank_transaction, expense, approval, template in rows
    ]
    return ApiEnvelope(data=Page(items=records, total=total, page=page, page_size=page_size))


@router.patch(
    "/reconciliation/records/{match_id}",
    response_model=ApiEnvelope[MatchRead],
)
def update_reconciliation_record(
    match_id: str,
    payload: ReconciliationRecordUpdate,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[MatchRead]:
    ensure_permission(session, current_user, "reconciliation.manage")
    match = session.get(ExpenseBankMatch, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found")
    protect_payment_bank(session, match.bank_transaction_id, matching=True)
    if match.expense_scope != "operating":
        raise HTTPException(409, "筹建记录请在筹建费用页面操作")
    if match.status != MatchStatus.CONFIRMED.value:
        raise HTTPException(status_code=409, detail="Only confirmed reconciliation records can be edited")

    bank_transaction = session.get(BankTransaction, match.bank_transaction_id)
    old_expense = session.get(ExpenseItem, match.expense_item_id)
    if bank_transaction is None or old_expense is None:
        raise HTTPException(status_code=409, detail="Matched source record is missing")
    ensure_store_access(session, current_user, bank_transaction.store_id)
    ensure_store_access(session, current_user, old_expense.store_id)

    updates = payload.model_dump(exclude_unset=True)
    target_expense = old_expense
    if "expense_item_id" in updates and updates["expense_item_id"] != match.expense_item_id:
        target_expense = session.get(ExpenseItem, updates["expense_item_id"])
        if target_expense is None:
            raise HTTPException(status_code=404, detail="Expense item not found")
        ensure_store_access(session, current_user, target_expense.store_id)

    from app.modules.preopening.service import ensure_operating
    mutation_lock(session)
    verify_approval_source(session, target_expense, audit_actor(current_user))
    ensure_operating(session, target_expense, bank_transaction)
    session.refresh(match, with_for_update=True)
    if match.status != MatchStatus.CONFIRMED.value:
        raise HTTPException(409, "匹配记录状态已变化，请刷新后重试")
    target_amount = updates.get("amount", match.amount)
    target_period = updates.get("accounting_period", match.accounting_period) or target_expense.ledger_period
    other_expense_store_ids = {
        expense.store_id
        for expense in session.scalars(
            select(ExpenseItem)
            .join(ExpenseBankMatch, ExpenseBankMatch.expense_item_id == ExpenseItem.id)
            .where(
                ExpenseBankMatch.bank_transaction_id == bank_transaction.id,
                ExpenseBankMatch.status == MatchStatus.CONFIRMED.value,
                ExpenseBankMatch.id != match.id,
            )
        )
    }
    if other_expense_store_ids and other_expense_store_ids != {target_expense.store_id}:
        raise HTTPException(status_code=409, detail="Bank transaction already matched to another store")
    accounting.ensure_periods_open(session, old_expense, [match.accounting_period] if match.accounting_period else [])
    accounting.prepare_candidate(session, match, target_expense, payload.accounting_allocations, payload.accounting_version)
    if payload.accounting_allocations is None and payload.accounting_period and payload.accounting_period != match.accounting_period:
        approval = accounting.approval_for_item(session, target_expense)
        if approval and accounting.read_plan(session, approval.id)['configured']:
            raise HTTPException(409, "审批单使用账期分配，请在入账方案中修改各月份和金额")
    accounting.apply_plan(session, match, target_expense, audit_actor(current_user), allow_paid_period_change=True)
    match.expense_item_id = target_expense.id
    match.amount = target_amount
    match.accounting_period = target_period
    accounting.sync_paid_accounting_period(session, target_expense, target_period, audit_actor(current_user))
    if "bank_occurred" in updates:
        match.bank_occurred = updates["bank_occurred"]
    if "reason" in updates:
        match.reason = updates["reason"]
    if "category_l1" in updates:
        target_expense.category_l1 = updates["category_l1"]
    if "category_l2" in updates:
        target_expense.category_l2 = updates["category_l2"]
    mark_expense_fields_user_edited(
        target_expense,
        {field for field in ("category_l1", "category_l2") if field in updates},
    )

    bank_transaction.store_id = target_expense.store_id

    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="Expense bank match already exists") from exc

    refresh_bank_matched_amount(session, bank_transaction)
    refresh_expense_payment_status(session, old_expense)
    if target_expense.id != old_expense.id:
        refresh_expense_payment_status(session, target_expense)
    refresh_approval_processing_status(session, old_expense.approval_instance_id)
    if target_expense.id != old_expense.id:
        refresh_approval_processing_status(session, target_expense.approval_instance_id)

    write_audit_log(
        session,
        actor=audit_actor(current_user),
        action="match.reconciliation.update",
        resource_type="expense_bank_match",
        resource_id=match.id,
        summary="更新对账记录",
        metadata={
            "expense_item_id": match.expense_item_id,
            "bank_transaction_id": match.bank_transaction_id,
            "amount": match.amount,
            "accounting_period": match.accounting_period,
            "bank_occurred": match.bank_occurred,
        },
    )
    session.commit()
    session.refresh(match)
    accounting.annotate_matches(session, [match])
    return ApiEnvelope(data=match)


@router.post(
    "/reconciliation/records/{match_id}/unmatch",
    response_model=ApiEnvelope[MatchRead],
)
def unmatch_reconciliation_record(
    match_id: str,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[MatchRead]:
    mutation_lock(session)
    ensure_permission(session, current_user, "reconciliation.manage")
    match = session.get(ExpenseBankMatch, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found")
    if match.expense_scope != "operating":
        raise HTTPException(409, "筹建记录请在筹建费用页面操作")
    if match.status != MatchStatus.CONFIRMED.value:
        raise HTTPException(status_code=409, detail="Only confirmed reconciliation records can be unmatched")

    bank_transaction = session.get(BankTransaction, match.bank_transaction_id)
    expense_item = session.get(ExpenseItem, match.expense_item_id)
    if bank_transaction is None or expense_item is None:
        raise HTTPException(status_code=409, detail="Matched source record is missing")
    ensure_store_access(session, current_user, bank_transaction.store_id)
    ensure_store_access(session, current_user, expense_item.store_id)

    accounting.ensure_periods_open(session, expense_item, [match.accounting_period] if match.accounting_period else [])
    match.status = MatchStatus.REJECTED.value
    match.reason = f"{match.reason}\n解除匹配" if match.reason else "解除匹配"

    session.flush()
    from app.modules.accrual_accounting import release_unmatched_coverage
    release_unmatched_coverage(session, expense_item, audit_actor(current_user))
    refresh_bank_matched_amount(session, bank_transaction)
    refresh_expense_payment_status(session, expense_item)
    refresh_approval_processing_status(session, expense_item.approval_instance_id)

    write_audit_log(
        session,
        actor=audit_actor(current_user),
        action="match.reconciliation.unmatch",
        resource_type="expense_bank_match",
        resource_id=match.id,
        summary="解除对账匹配",
        metadata={
            "expense_item_id": match.expense_item_id,
            "bank_transaction_id": match.bank_transaction_id,
            "amount": match.amount,
            "accounting_period": match.accounting_period,
        },
    )
    session.commit()
    session.refresh(match)
    return ApiEnvelope(data=match)


@router.post("/finalize", response_model=ApiEnvelope[MatchRead], status_code=201)
def finalize_match(
    payload: MatchFinalize,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    ensure_permission(session, current_user, "reconciliation.manage")
    try:
        # Source verification runs inside create, before any business changes.
        # Its independent source refresh may commit and abort, but no candidate
        # or category edit has been written at that point.
        match = _create_match_candidate(
            MatchCreate.model_validate(payload.model_dump()), session, current_user, commit=False,
        ).data
        source = session.get(ExpenseItem, match.expense_item_id)
        approval = accounting.approval_for_item(session, source)
        from app.modules.expense.router import apply_expense_item_update
        for detail in payload.detail_categories:
            item = session.get(ExpenseItem, detail.expense_item_id)
            if item is None:
                raise HTTPException(404, "费用明细不存在")
            ensure_store_access(session, current_user, item.store_id)
            target = accounting.approval_for_item(session, item)
            if not approval or not target or target.id != approval.id or item.store_id != source.store_id:
                raise HTTPException(409, "费用明细不属于当前审批单")
            apply_expense_item_update(item.id, ExpenseItemUpdate(**detail.model_dump(
                exclude={"expense_item_id"}, exclude_unset=True)), session, current_user, commit=False)
        result = _confirm_match(match.id, "admin", payload.paid_accounting, session,
                                current_user, commit=False, source_verified=True)
        session.commit()
        return result
    except Exception:
        session.rollback()
        raise


@router.post("/{match_id}/confirm", response_model=ApiEnvelope[MatchRead])
def confirm_match(
    match_id: str,
    operator: str = "system",
    paid_accounting: bool = False,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[MatchRead]:
    return _confirm_match(match_id, operator, paid_accounting, session, current_user)


def _confirm_match(
    match_id: str,
    operator: str,
    paid_accounting: bool,
    session: Session,
    current_user: User,
    *, commit: bool = True, source_verified: bool = False,
) -> ApiEnvelope[MatchRead]:
    ensure_permission(session, current_user, "reconciliation.manage")
    match = session.get(ExpenseBankMatch, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found")
    protect_payment_bank(session, match.bank_transaction_id, matching=True)
    if match.expense_scope != "operating":
        raise HTTPException(409, "筹建记录请在筹建费用页面操作")
    expense_item = session.get(ExpenseItem, match.expense_item_id)
    bank_transaction = session.get(BankTransaction, match.bank_transaction_id)
    if expense_item is None or bank_transaction is None:
        raise HTTPException(status_code=409, detail="Matched source record is missing")
    from app.modules.preopening.service import ensure_operating
    ensure_operating(session, expense_item, bank_transaction)
    if not bank_transaction.store_id:
        raise HTTPException(status_code=409, detail="Bank transaction must belong to a store")
    ensure_store_access(session, current_user, expense_item.store_id)
    ensure_store_access(session, current_user, bank_transaction.store_id)
    if expense_item.store_id != bank_transaction.store_id:
        raise HTTPException(status_code=409, detail="Store mismatch")
    if match.status == MatchStatus.CONFIRMED.value:
        if paid_accounting:
            approval = accounting.approval_for_item(session, expense_item)
            if not approval or not session.get(ApprovalPaidAccounting, approval.id):
                raise HTTPException(409, "该匹配已确认；请通过审批单实付入账设置调整，或重新核对匹配")
        return ApiEnvelope(data=match)
    if match.status == MatchStatus.REJECTED.value:
        raise HTTPException(status_code=409, detail="Rejected match cannot be confirmed")
    if not source_verified:
        verify_approval_source(session, expense_item, audit_actor(current_user, operator))
    session.refresh(match, with_for_update=True)
    if match.status != MatchStatus.CANDIDATE.value:
        raise HTTPException(409, "匹配候选已失效，请刷新后重新匹配")
    confirmed_expense_amount = confirmed_expense_match_amount(session, expense_item.id, exclude_match_id=match.id)
    confirmed_bank_amount = confirmed_bank_match_amount(session, bank_transaction.id, exclude_match_id=match.id)
    if match.amount > Decimal(bank_transaction.amount) - confirmed_bank_amount:
        raise HTTPException(409, "匹配金额超过银行流水剩余可匹配金额，请刷新后核对")
    ensure_approval_expense_category_selected(session, expense_item)
    accounting.apply_plan(session, match, expense_item, audit_actor(current_user, operator))
    match.status = MatchStatus.CONFIRMED.value
    match.confirmed_by = operator
    match.confirmed_at = utc_now()
    if match.accrual_coverage_json:
        from app.modules.accruals import LinkCreate, apply_link
        from uuid import uuid4
        approval = accounting.approval_for_item(session, expense_item)
        if approval is None:
            raise HTTPException(409, "计提覆盖必须关联审批单")
        session.flush()
        try:
            apply_link(LinkCreate(**json.loads(match.accrual_coverage_json), approval_id=approval.id,
                request_key=f"{match.id}:{uuid4().hex[:20]}"), session, current_user)
        except Exception:
            session.rollback()
            raise
    if paid_accounting:
        session.flush()
        approval = accounting.approval_for_item(session, expense_item)
        try:
            if approval is None:
                raise HTTPException(422, "以实付金额入账需要关联审批单")
            accounting.enable_paid_accounting(session, approval, audit_actor(current_user, operator), requested_period=match.accounting_period)
        except Exception:
            session.rollback()
            raise
    if not match.accounting_period:
        match.accounting_period = bank_transaction.ledger_period or expense_item.ledger_period
    bank_transaction.matched_amount = confirmed_bank_amount + match.amount
    if confirmed_expense_amount + match.amount >= Decimal(expense_item.amount):
        expense_item.payment_status = ExpensePaymentStatus.PAID.value
    else:
        expense_item.payment_status = ExpensePaymentStatus.PARTIAL_PAID.value
    refresh_approval_processing_status(session, expense_item.approval_instance_id)
    write_audit_log(
        session,
        actor=audit_actor(current_user, operator),
        action="match.confirm",
        resource_type="expense_bank_match",
        resource_id=match.id,
        summary="确认流水匹配",
        metadata={
            "expense_item_id": match.expense_item_id,
            "bank_transaction_id": match.bank_transaction_id,
            "amount": match.amount,
            "paid_accounting_requested": paid_accounting,
        },
    )
    if commit:
        session.commit()
    else:
        session.flush()
    session.refresh(match)
    accounting.annotate_matches(session, [match])
    return ApiEnvelope(data=match)


@router.post("/{match_id}/reject", response_model=ApiEnvelope[MatchRead])
def reject_match(
    match_id: str,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
) -> ApiEnvelope[MatchRead]:
    ensure_permission(session, current_user, "reconciliation.manage")
    match = session.get(ExpenseBankMatch, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found")
    protect_payment_bank(session, match.bank_transaction_id, matching=True)
    if match.expense_scope != "operating":
        raise HTTPException(409, "筹建记录请在筹建费用页面操作")
    expense_item = session.get(ExpenseItem, match.expense_item_id)
    bank_transaction = session.get(BankTransaction, match.bank_transaction_id)
    if expense_item is None or bank_transaction is None:
        raise HTTPException(status_code=409, detail="Matched source record is missing")
    ensure_store_access(session, current_user, expense_item.store_id)
    ensure_store_access(session, current_user, bank_transaction.store_id)
    if match.status == MatchStatus.CONFIRMED.value:
        raise HTTPException(status_code=409, detail="Confirmed match cannot be rejected")
    match.status = MatchStatus.REJECTED.value
    write_audit_log(
        session,
        actor=audit_actor(current_user),
        action="match.reject",
        resource_type="expense_bank_match",
        resource_id=match.id,
        summary="驳回流水匹配候选",
    )
    session.commit()
    session.refresh(match)
    return ApiEnvelope(data=match)


class RevenueAutoPreview(BaseModel):
    store_id: str
    channel: str
    start_date: date
    end_date: date
    bank_transaction_ids: list[str] | None = Field(default=None, min_length=1, max_length=1000)


@router.post("/revenue/auto-preview")
def preview_revenue_rules(payload: RevenueAutoPreview,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)):
    """Discover unmatched banks from the store/date scope; never write on preview."""
    from app.modules.matching.revenue_rules import recommend, RULES
    ensure_permission(session, current_user, "reconciliation.view")
    ensure_store_access(session, current_user, payload.store_id)
    if payload.channel not in RULES:
        raise HTTPException(422, "仅支持抖音团购、扫码收款、美团团购和一键买单尾款")
    active_channel = session.scalar(select(RevenueChannel.id).where(RevenueChannel.name == payload.channel, RevenueChannel.status == MasterDataStatus.ACTIVE.value))
    if not active_channel:
        raise HTTPException(409, "收入渠道不存在或已停用")
    if not 0 <= (payload.end_date - payload.start_date).days <= 31:
        raise HTTPException(422, "请选择不超过32个自然日的营业日期范围")
    if payload.bank_transaction_ids is not None and len(set(payload.bank_transaction_ids)) != len(payload.bank_transaction_ids):
        raise HTTPException(422, "银行流水不能重复选择")
    if payload.bank_transaction_ids is not None:
        banks = list(session.scalars(select(BankTransaction).where(
            BankTransaction.store_id == payload.store_id,
            BankTransaction.id.in_(payload.bank_transaction_ids))))
        if len(banks) != len(payload.bank_transaction_ids):
            raise HTTPException(409, "所选流水不存在或不属于当前门店")
    else:
        banks = list(session.scalars(select(BankTransaction).where(
            BankTransaction.store_id == payload.store_id,
            BankTransaction.occurred_at >= datetime.combine(payload.start_date, datetime.min.time()),
            BankTransaction.occurred_at < datetime.combine(payload.end_date + timedelta(days=7), datetime.min.time()),
            BankTransaction.direction == "income", BankTransaction.amount > 0,
            BankTransaction.matched_amount == 0, BankTransaction.is_archived.is_(False),
            BankTransaction.payment_status == "paid", BankTransaction.special_type.is_(None),
            BankTransaction.direct_posting_type.is_(None),
            ~BankTransaction.id.in_(select(RevenueBankMatch.bank_transaction_id).where(RevenueBankMatch.status != MatchStatus.REJECTED.value)),
            ~BankTransaction.id.in_(select(ExpenseBankMatch.bank_transaction_id).where(ExpenseBankMatch.status != MatchStatus.REJECTED.value)),
        ).order_by(BankTransaction.occurred_at, BankTransaction.id).limit(5001)))
        if len(banks) > 5000:
            raise HTTPException(422, "日期范围内流水超过5000笔，请缩小营业日期范围")
    records = list(session.scalars(select(RevenueRecord).where(
        RevenueRecord.store_id == payload.store_id,
        RevenueRecord.channel.in_(list(RULES)),
        RevenueRecord.revenue_date >= payload.start_date,
        RevenueRecord.revenue_date <= payload.end_date).limit(1001)))
    if len(records) > 1000:
        raise HTTPException(422, "营业收入记录过多，请缩小日期范围")
    matches = list(session.scalars(select(RevenueBankMatch).join(BankTransaction,
        RevenueBankMatch.bank_transaction_id == BankTransaction.id).where(
        BankTransaction.store_id == payload.store_id,
        RevenueBankMatch.status != MatchStatus.REJECTED.value)))
    exact = revenue_match_record_ids_map(session, [m.id for m in matches])
    occupied = {rid for ids in exact.values() for rid in ids}
    for match in matches:
        if not exact.get(match.id):
            occupied.update(r.id for r in records if r.channel == match.channel and match.revenue_start_date <= r.revenue_date <= match.revenue_end_date)
    eligible = {bank.id for bank in banks}
    result = recommend(records, banks, payload.channel, occupied_record_ids=occupied,
        occupied_bank_ids={m.bank_transaction_id for m in matches})
    bank_map = {bank.id: bank for bank in banks}
    for proposal in result["proposals"]:
        bank = bank_map[proposal["bank_transaction_id"]]
        proposal.update(counterparty_name=bank.counterparty_name, summary=bank.summary,
            channel_reason="仅按同店金额与日期校验，账号户名摘要仅供核对")
    return ApiEnvelope(data={**result, "preview_only": True,
        "channel_scope": "amount_date",
        "record_count": sum(r.channel == payload.channel for r in records),
        "available_record_count": sum(r.channel == payload.channel and r.id not in occupied and not r.is_bank_direct and r.net_amount > 0 for r in records),
        "scanned_bank_count": len(banks),
        "channel_bank_count": len(eligible),
        "unrecommended_channel_bank_count": len(eligible - {p['bank_transaction_id'] for p in result['proposals']} - set(result['ambiguous_bank_ids'])),
        "unidentified_bank_count": 0})


class RevenueAutoConfirm(RevenueAutoPreview):
    request_key: str = Field(min_length=1, max_length=64)
    proposals: list[dict] = Field(min_length=1, max_length=1000)


@router.post("/revenue/auto-confirm")
def confirm_revenue_rules(payload: RevenueAutoConfirm,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)):
    import hashlib
    from app.models import AuditLog
    ensure_permission(session, current_user, "reconciliation.manage")
    ensure_store_access(session, current_user, payload.store_id)
    mutation_lock(session)
    fingerprint = hashlib.sha256(json.dumps(payload.model_dump(mode="json"), sort_keys=True).encode()).hexdigest()
    previous = session.scalar(select(AuditLog).where(AuditLog.action == "revenue.auto_confirm",
        AuditLog.resource_id == payload.request_key))
    if previous:
        metadata = json.loads(previous.metadata_json)
        if metadata["fingerprint"] != fingerprint or previous.actor != audit_actor(current_user):
            raise HTTPException(409, "请求标识已被其他参数或用户使用，请重新预览")
        matches = [session.get(RevenueBankMatch, mid) for mid in metadata["match_ids"]]
        if any(not match or match.status != "confirmed" for match in matches):
            raise HTTPException(409, "原确认结果已被修改或解除，请重新预览")
        return ApiEnvelope(data={"match_ids": metadata["match_ids"], "skipped": metadata.get("skipped", []), "confirmed_bank_ids": metadata.get("confirmed_bank_ids") or sorted({match.bank_transaction_id for match in matches}), "replayed": True})
    for proposal in payload.proposals:
        ids = proposal.get("revenue_record_ids")
        if not isinstance(proposal.get("bank_transaction_id"), str) or not isinstance(ids, list) or not ids or any(not isinstance(rid, str) for rid in ids):
            raise HTTPException(422, "预览方案格式无效，请重新生成")
    # Stabilize selected source rows against ordinary UPDATE/DELETE operations too.
    bank_ids = sorted({p.get("bank_transaction_id", "") for p in payload.proposals})
    revenue_ids = sorted({rid for p in payload.proposals for rid in p.get("revenue_record_ids", [])})
    session.scalars(select(BankTransaction).where(BankTransaction.store_id == payload.store_id,
        BankTransaction.id.in_(bank_ids)).order_by(BankTransaction.id).with_for_update()).all()
    session.scalars(select(RevenueRecord).where(RevenueRecord.store_id == payload.store_id,
        RevenueRecord.id.in_(revenue_ids)).order_by(RevenueRecord.id).with_for_update()).all()
    fresh = preview_revenue_rules(payload, session, current_user).data["proposals"]
    available = {p["bank_transaction_id"]: p for p in fresh}
    selected = payload.proposals
    if len({p.get("bank_transaction_id") for p in selected}) != len(selected):
        raise HTTPException(422, "不能重复选择同一银行流水")
    financial_fields = ("bank_transaction_id", "revenue_record_ids", "channel", "amount",
                        "revenue_dates", "bank_date", "revenue_total", "revenue_details")
    skipped, valid = [], []
    for proposal in selected:
        current = available.get(proposal['bank_transaction_id'])
        if not current or any(current.get(key) != proposal.get(key) for key in financial_fields):
            skipped.append({'bank_transaction_id': proposal['bank_transaction_id'],
                'revenue_dates': proposal.get('revenue_dates', []), 'amount': proposal.get('amount'),
                'reason': '方案已变化、金额日期不符、被占用或有冲突，请重新推荐或人工核对'})
        else:
            valid.append(current)
    match_ids, confirmed_bank_ids = [], []
    try:
        for proposal in sorted(valid, key=lambda p: p['bank_transaction_id']):
            try:
                # Roll back just this bank group on a business validation error.
                # Unexpected/server/permission errors still abort the transaction.
                with session.begin_nested():
                    result = apply_revenue_match_batch(RevenueMatchBatchCreate(
                        bank_transaction_id=proposal['bank_transaction_id'],
                        revenue_record_ids=proposal['revenue_record_ids'], amount=proposal['amount'],
                        accounting_period=min(proposal['revenue_dates'])[:7],
                        confidence=Decimal('100'), reason='收入规则预览经财务确认'),
                        'admin', session, current_user, commit=False)
                    ids = [match.id for match in result.data]
                match_ids.extend(ids)
                confirmed_bank_ids.append(proposal['bank_transaction_id'])
            except HTTPException as error:
                if error.status_code not in (404, 409, 422):
                    raise
                skipped.append({'bank_transaction_id': proposal['bank_transaction_id'],
                    'revenue_dates': proposal['revenue_dates'], 'amount': proposal['amount'],
                    'reason': {'Ledger is closed': '到账流水所属账期已封账，请核对账期后再处理'}.get(str(error.detail), str(error.detail))})
        if not match_ids:
            raise HTTPException(409, {'message': '本次方案均未通过校验，请重新推荐；没有保存匹配', 'skipped': skipped})
        write_audit_log(session, actor=audit_actor(current_user), action='revenue.auto_confirm',
            resource_type='revenue_auto_batch', resource_id=payload.request_key,
            summary='确认收入规则批次', metadata={'fingerprint': fingerprint, 'match_ids': match_ids,
                'confirmed_bank_ids': confirmed_bank_ids, 'skipped': skipped})
        session.commit()
    except Exception:
        session.rollback()
        raise
    return ApiEnvelope(data={'match_ids': match_ids, 'confirmed_bank_ids': confirmed_bank_ids,
        'skipped': skipped, 'replayed': False})
