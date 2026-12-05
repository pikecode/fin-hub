from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any, Generic, TypeVar

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models import (
    AttachmentStatus,
    ExpensePaymentStatus,
    LedgerStatus,
    MasterDataStatus,
    MatchStatus,
    ShareholderGrantStatus,
    StoreStatus,
)

T = TypeVar("T")


class ApiEnvelope(BaseModel, Generic[T]):
    data: T


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=120)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=120)
    new_password: str = Field(min_length=8, max_length=120)


class CurrentUser(BaseModel):
    id: str
    username: str
    display_name: str
    role: str
    permissions: list[str] = []
    store_ids: list[str] = []
    store_group_ids: list[str] = []


class UserCreate(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    display_name: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=8, max_length=120)
    role: str = Field(default="finance", min_length=1, max_length=24)
    store_ids: list[str] = []
    store_group_ids: list[str] = []


class UserUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=80)
    password: str | None = Field(default=None, min_length=8, max_length=120)
    role: str | None = Field(default=None, min_length=1, max_length=24)
    status: str | None = Field(default=None, pattern=r"^(active|disabled)$")
    store_ids: list[str] | None = None
    store_group_ids: list[str] | None = None


class UserRead(BaseModel):
    id: str
    username: str
    display_name: str
    role: str
    status: str
    last_login_at: datetime | None
    created_at: datetime
    updated_at: datetime
    permissions: list[str] = []
    store_ids: list[str] = []
    store_group_ids: list[str] = []


class RolePermissionRead(BaseModel):
    role: str
    permissions: list[str] = []


class RolePermissionUpdate(BaseModel):
    permissions: list[str] = []


class RoleCreate(BaseModel):
    key: str = Field(min_length=1, max_length=24)
    name: str = Field(min_length=1, max_length=80)
    sort_order: int = 0


class RoleUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    sort_order: int | None = None


class RoleRead(BaseModel):
    id: str
    key: str
    name: str
    sort_order: int
    is_system: bool
    is_admin: bool = False
    permissions: list[str] = []
    created_at: datetime
    updated_at: datetime


class ShareholderAccessGrantCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    access_code: str = Field(min_length=6, max_length=120)
    store_ids: list[str] = Field(min_length=1)
    expires_at: datetime | None = None


class ShareholderAccessGrantUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    access_code: str | None = Field(default=None, min_length=6, max_length=120)
    store_ids: list[str] | None = None
    status: ShareholderGrantStatus | None = None
    expires_at: datetime | None = None


class ShareholderAccessGrantRead(BaseModel):
    id: str
    name: str
    store_ids: list[str]
    status: ShareholderGrantStatus
    expires_at: datetime | None
    last_login_at: datetime | None
    created_at: datetime
    updated_at: datetime


class ShareholderLoginRequest(BaseModel):
    access_code: str = Field(min_length=1, max_length=120)


class ShareholderLoginResponse(BaseModel):
    token: str
    grant: ShareholderAccessGrantRead


class StoreCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    group_id: str | None = None
    dingtalk_dept_id: str | None = None
    contact_person: str | None = None
    phone: str | None = None
    address: str | None = None


class StoreUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    group_id: str | None = None
    dingtalk_dept_id: str | None = None
    contact_person: str | None = None
    phone: str | None = None
    address: str | None = None
    status: StoreStatus | None = None


class StoreRead(StoreCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    status: StoreStatus
    created_at: datetime
    updated_at: datetime


class StoreGroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    sort_order: int = 0


class StoreGroupUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    sort_order: int | None = None


class StoreGroupRead(StoreGroupCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    store_count: int = 0
    created_at: datetime
    updated_at: datetime


class LedgerCreate(BaseModel):
    store_id: str
    period: str = Field(pattern=r"^\d{4}-\d{2}$")


class LedgerRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    store_id: str
    period: str
    status: LedgerStatus
    version: int
    closed_at: datetime | None
    closed_by: str | None
    reopened_at: datetime | None
    reopened_by: str | None
    created_at: datetime
    updated_at: datetime


class LedgerStatusChange(BaseModel):
    operator: str = Field(default="system", max_length=80)


class LedgerCloseCheck(BaseModel):
    can_close: bool
    unpaid_expense_count: int
    unmatched_bank_transaction_count: int
    candidate_match_count: int
    revenue_record_count: int = 0
    unmatched_revenue_record_count: int = 0
    unmatched_revenue_amount: Decimal = Decimal("0.00")
    issues: list[str]


class DividendShareholderCreate(BaseModel):
    store_id: str
    name: str = Field(min_length=1, max_length=80)
    holding_ratio: Decimal = Field(ge=0, le=100)
    remark: str | None = Field(default=None, max_length=240)


class DividendShareholderUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    holding_ratio: Decimal | None = Field(default=None, ge=0, le=100)
    status: MasterDataStatus | None = None
    remark: str | None = Field(default=None, max_length=240)


class DividendShareholderRead(DividendShareholderCreate):
    model_config = ConfigDict(from_attributes=True)
    id: str
    status: MasterDataStatus
    created_at: datetime
    updated_at: datetime


class DividendEntryInput(BaseModel):
    shareholder_id: str | None = None
    amount: Decimal = Field(ge=0)
    remark: str | None = Field(default=None, max_length=240)


class DividendEntryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    entry_type: str
    shareholder_id: str | None
    shareholder_name: str
    holding_ratio: Decimal
    amount: Decimal
    remark: str | None
    created_at: datetime
    updated_at: datetime


class DividendMonthUpdate(BaseModel):
    manual_net_profit: Decimal | None = None
    manual_remaining_undistributed: Decimal | None = None
    reference_ratio: Decimal | None = Field(default=None, ge=0, le=100)
    distribution: list[DividendEntryInput] | None = None
    capital: list[DividendEntryInput] | None = None
    preopening_coverage: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    preopening_coverage_remark: str | None = Field(default=None, max_length=240)
    no_distribution: bool | None = None
    no_capital: bool | None = None


class DividendOpeningUpdate(BaseModel):
    historical_preopening_coverage: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=2)
    start_period: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    opening_remaining: Decimal = Field(max_digits=14, decimal_places=2)
    historical_profit: Decimal = Field(max_digits=14, decimal_places=2)
    historical_distribution: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    operating_capital: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    preopening_investment: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    preopening_expense_override: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    version: int = Field(ge=0)
    reason: str = Field(min_length=1, max_length=1000)


class DividendOpeningRead(BaseModel):
    historical_preopening_coverage: Decimal = Decimal("0.00")
    configured: bool
    start_period: str | None = None
    opening_remaining: Decimal | None = None
    historical_profit: Decimal | None = None
    historical_distribution: Decimal | None = None
    operating_capital: Decimal | None = None
    preopening_investment: Decimal = Decimal("0.00")
    preopening_expense_override: Decimal | None = None
    preopening_expense_amount: Decimal = Decimal("0.00")
    preopening_expense_source: str = "report"
    version: int = 0
    reason: str | None = None
    updated_by: str | None = None
    updated_at: datetime | None = None


class DividendMonthRead(BaseModel):
    id: str
    store_id: str
    period: str
    net_profit: Decimal
    available_profit: Decimal | None = None
    excluded_from_calculation: bool = False
    manual_net_profit: Decimal | None = None
    manual_remaining_undistributed: Decimal | None = None
    profit_source: str
    distribution_amount: Decimal
    preopening_coverage_amount: Decimal = Decimal("0.00")
    cumulative_preopening_coverage: Decimal = Decimal("0.00")
    capital_amount: Decimal
    historical_profit: Decimal
    historical_distribution: Decimal
    remaining_undistributed: Decimal | None
    cumulative_capital: Decimal
    reference_ratio: Decimal
    suggested_distribution: Decimal
    no_distribution: bool
    no_capital: bool
    locked: bool
    entries: list[DividendEntryRead]


class DividendWorkspaceRead(BaseModel):
    store: StoreRead
    period: str
    available_periods: list[str] = Field(default_factory=list)
    shareholders: list[DividendShareholderRead]
    current: DividendMonthRead
    history: list[DividendMonthRead]
    opening: DividendOpeningRead | None = None
    funding: dict[str, str | None] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)


class DatabaseBackupStatus(BaseModel):
    supported: bool
    backend: str
    database_path: str | None = None
    message: str


class SystemReadinessCheck(BaseModel):
    key: str
    name: str
    status: str
    detail: str


class SystemReadinessReport(BaseModel):
    environment: str
    ready: bool
    checks: list[SystemReadinessCheck]


class RevenueRecordCreate(BaseModel):
    store_id: str
    ledger_period: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    revenue_date: date
    channel: str = Field(min_length=1, max_length=80)
    gross_amount: Decimal = Field(ge=0)
    net_amount: Decimal = Field(ge=0)
    fee_amount: Decimal = Field(default=Decimal("0.00"), ge=0)
    remark: str | None = None


class RevenueRecordUpdate(BaseModel):
    store_id: str | None = None
    ledger_period: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    revenue_date: date | None = None
    channel: str | None = Field(default=None, min_length=1, max_length=80)
    gross_amount: Decimal | None = Field(default=None, ge=0)
    net_amount: Decimal | None = Field(default=None, ge=0)
    fee_amount: Decimal | None = Field(default=None, ge=0)
    remark: str | None = None


class RevenueRecordRead(RevenueRecordCreate):
    is_bank_direct: bool = False
    model_config = ConfigDict(from_attributes=True)

    id: str
    created_at: datetime
    updated_at: datetime


class RevenueChannelCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    sort_order: int = 0
    requires_bank_match: bool = True
    scope_mode: str = Field(default="all_stores", pattern=r"^(all_stores|selected_stores)$")
    store_ids: list[str] = []


class RevenueChannelUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    sort_order: int | None = None
    requires_bank_match: bool | None = None
    scope_mode: str | None = Field(default=None, pattern=r"^(all_stores|selected_stores)$")
    store_ids: list[str] | None = None
    status: MasterDataStatus | None = None


class RevenueChannelRead(RevenueChannelCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    status: MasterDataStatus
    store_ids: list[str] = []
    deleted_at: datetime | None = None
    deleted_by: str | None = None
    created_at: datetime
    updated_at: datetime


class ExpenseCategoryCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    parent_id: str | None = None
    sort_order: int = 0


class ExpenseCategoryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    parent_id: str | None = None
    sort_order: int | None = None
    status: MasterDataStatus | None = None


class ExpenseCategoryRead(ExpenseCategoryCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    status: MasterDataStatus
    created_at: datetime
    updated_at: datetime


class SupplierCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    bank_account: str | None = None
    contact_name: str | None = None
    phone: str | None = None
    remark: str | None = None


class SupplierUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    bank_account: str | None = None
    contact_name: str | None = None
    phone: str | None = None
    remark: str | None = None
    status: MasterDataStatus | None = None


class SupplierRead(SupplierCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    status: MasterDataStatus
    created_at: datetime
    updated_at: datetime


class AuditLogRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    actor: str
    action: str
    resource_type: str
    resource_id: str | None
    summary: str | None
    metadata_json: str | None
    created_at: datetime


class ExpenseItemCreate(BaseModel):
    store_id: str
    ledger_period: str = Field(pattern=r"^\d{4}-\d{2}$")
    expense_date: date | None = None
    description: str = Field(min_length=1)
    amount: Decimal = Field(gt=0)
    category_l1: str | None = None
    category_l2: str | None = None
    supplier_name: str | None = None
    payee_account: str | None = None
    remark: str | None = None


class ExpenseItemUpdate(BaseModel):
    expense_date: date | None = None
    description: str | None = Field(default=None, min_length=1)
    amount: Decimal | None = Field(default=None, gt=0)
    category_l1: str | None = None
    category_l2: str | None = None
    supplier_name: str | None = None
    payee_account: str | None = None
    remark: str | None = None


class KuailvPurchaseCreate(BaseModel):
    store_id: str
    ledger_period: str = Field(pattern=r"^\d{4}-\d{2}$")
    purchase_date: date
    amount: Decimal = Field(gt=0)
    remark: str | None = None


class KuailvPurchaseUpdate(BaseModel):
    ledger_period: str = Field(pattern=r"^\d{4}-\d{2}$")
    purchase_date: date
    amount: Decimal = Field(gt=0)
    remark: str | None = None


class MajorExpenseVoucherCreate(BaseModel):
    store_id: str
    ledger_period: str = Field(pattern=r"^\d{4}-\d{2}$")
    expense_name: str = Field(min_length=1, max_length=120)
    display_amount: Decimal = Field(ge=0)
    remark: str | None = None


class MajorExpenseVoucherUpdate(BaseModel):
    ledger_period: str = Field(pattern=r"^\d{4}-\d{2}$")
    expense_name: str = Field(min_length=1, max_length=120)
    display_amount: Decimal = Field(ge=0)
    remark: str | None = None


class MajorExpenseVoucherRead(BaseModel):
    id: str
    store_id: str
    ledger_period: str
    expense_name: str
    display_amount: Decimal
    remark: str | None = None
    attachment_count: int = 0
    created_at: datetime
    updated_at: datetime


class ExpenseItemRead(ExpenseItemCreate):
    # Reports include signed accrual reversals; write schemas still require positive amounts.
    amount: Decimal
    expense_scope: str = "operating"
    preopening_category_id: str | None = None
    preopening_category_l1: str | None = None
    preopening_category_l2: str | None = None
    model_config = ConfigDict(from_attributes=True)

    id: str
    approval_instance_id: str | None
    approval_line_no: int | None
    approval_line_key: str | None
    approval_line_source_type: str | None
    parse_status: str | None
    source_sync_hash: str | None
    source_snapshot_json: str | None
    user_edited_fields_json: str | None
    sync_conflict_status: str | None
    voucher_count: int = 0
    payee_name: str | None
    payee_bank_name: str | None
    payee_bank_branch: str | None
    payee_account_no: str | None
    payee_account_type: str | None
    payee_account_verify_status: str | None
    payee_account_snapshot_json: str | None
    payment_status: ExpensePaymentStatus
    source: str
    source_document_id: str | None
    created_at: datetime
    updated_at: datetime


class KuailvPurchaseRead(BaseModel):
    id: str
    store_id: str
    ledger_period: str
    purchase_date: date | None
    amount: Decimal
    remark: str | None = None
    attachment_count: int = 0
    created_at: datetime
    updated_at: datetime


class AttachmentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    resource_type: str
    resource_id: str
    file_name: str
    content_type: str | None
    file_size: int | None
    file_hash: str | None
    source: str
    external_file_id: str | None
    download_status: AttachmentStatus
    created_at: datetime
    updated_at: datetime


class AttachmentAccessUrl(BaseModel):
    url: str
    file_name: str
    expires_in: int | None = None


class BankTransactionCreate(BaseModel):
    store_id: str
    ledger_period: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    occurred_at: datetime
    direction: str = Field(pattern=r"^(income|expense)$")
    amount: Decimal = Field(gt=0)
    counterparty_name: str | None = None
    counterparty_account: str | None = None
    summary: str | None = None
    bank_serial_no: str | None = None
    payment_status: str = Field(default="paid", pattern=r"^(paid|unpaid|unreceived)$")
    direct_posting_type: str | None = Field(default=None, pattern=r"^(bank_interest|other_income|bank_fee|bank_sms_fee|bank_other_expense)$")
    special_type: str | None = Field(default=None, pattern=r"^(current_account|shareholder_dividend|shareholder_capital|other_income_expense|counter_refund|loan_repayment)$")
    allow_duplicates: bool = Field(default=False, exclude=True)


class BankTransactionBatchCreateRequest(BaseModel):
    items: list[BankTransactionCreate] = Field(min_length=1)


class BankTransactionBatchCreateResult(BaseModel):
    created_count: int


class BankTransactionDuplicateCheckResult(BaseModel):
    duplicate_details: list[dict[str, Any]] = Field(default_factory=list)
    duplicate_indices: list[int]
    duplicate_count: int


class BankTransactionSummaryRead(BaseModel):
    income_amount: Decimal
    expense_amount: Decimal
    net_amount: Decimal
    income_count: int
    expense_count: int
    transaction_count: int


class BankTransactionUpdate(BaseModel):
    store_id: str | None = None
    ledger_period: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    occurred_at: datetime | None = None
    direction: str | None = Field(default=None, pattern=r"^(income|expense)$")
    amount: Decimal | None = Field(default=None, gt=0)
    counterparty_name: str | None = None
    counterparty_account: str | None = None
    summary: str | None = None
    bank_serial_no: str | None = None
    payment_status: str | None = Field(default=None, pattern=r"^(paid|unpaid|unreceived)$")
    direct_posting_type: str | None = Field(default=None, pattern=r"^(bank_interest|other_income|bank_fee|bank_sms_fee|bank_other_expense)$")
    special_type: str | None = Field(default=None, pattern=r"^(current_account|shareholder_dividend|shareholder_capital|other_income_expense|counter_refund|loan_repayment)$")
    allow_duplicates: bool = Field(default=False, exclude=True)


class BankTransactionRead(BankTransactionCreate):
    accounting_periods: list[str] = Field(default_factory=list)
    is_archived: bool = False
    payment_settlement_status: str | None = None
    model_config = ConfigDict(from_attributes=True)

    id: str
    ledger_period: str
    matched_amount: Decimal
    running_balance: Decimal | None = None
    import_job_id: str | None = None
    created_at: datetime
    updated_at: datetime


class BankBusinessExpenseRead(BaseModel):
    expense_item_id: str
    amount: Decimal
    approval_total_amount: Decimal
    expense_date: date | None
    description: str
    category_l1: str | None
    category_l2: str | None
    supplier_name: str | None
    payee_name: str | None
    payment_status: str
    approval_no: str | None
    applicant_name: str | None
    submit_at: datetime | None
    approved_at: datetime | None
    template_name: str | None
    attachments: list["AttachmentRead"] = Field(default_factory=list)


class BankBusinessRevenueRecordRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    revenue_date: date
    channel: str
    gross_amount: Decimal
    net_amount: Decimal
    fee_amount: Decimal


class BankBusinessRevenueRead(BaseModel):
    match_id: str
    channel: str
    revenue_start_date: date
    revenue_end_date: date
    amount: Decimal
    records: list[BankBusinessRevenueRecordRead] = Field(default_factory=list)


class BankTransactionBusinessDetailRead(BaseModel):
    transaction: BankTransactionRead
    special_label: str | None = None
    remark: str | None = None
    expenses: list[BankBusinessExpenseRead] = Field(default_factory=list)
    revenues: list[BankBusinessRevenueRead] = Field(default_factory=list)


class BankBalanceCorrectionCreate(BaseModel):
    store_id: str
    correction_date: date
    balance_amount: Decimal = Field(ge=0)
    remark: str = Field(min_length=1, max_length=500)
    password: str = Field(min_length=1)


class BankBalanceCorrectionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    store_id: str
    correction_date: date
    balance_amount: Decimal
    remark: str
    created_by: str
    created_at: datetime
    updated_at: datetime


class BankBalanceRead(BaseModel):
    balance_amount: Decimal | None = None
    base_balance_amount: Decimal | None = None
    base_correction_date: date | None = None
    income_after_base: Decimal = Decimal("0.00")
    expense_after_base: Decimal = Decimal("0.00")
    has_correction: bool = False


class BankTransactionBatchDeleteRequest(BaseModel):
    ids: list[str] = Field(min_length=1)


class BankTransactionBatchDeleteResult(BaseModel):
    deleted_count: int


class AccountingAllocationInput(BaseModel):
    period: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2)


class AccrualCoverageInput(BaseModel):
    original_id: str
    amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    remark: str = Field(min_length=1, max_length=2000)
    confirm_category_difference: bool = False


class MatchCreate(BaseModel):
    accrual_coverage: AccrualCoverageInput | None = None
    expense_item_id: str
    bank_transaction_id: str
    amount: Decimal = Field(gt=0)
    accounting_allocations: list[AccountingAllocationInput] | None = Field(default=None, min_length=1, max_length=60)
    accounting_version: int | None = Field(default=None, ge=0)
    accounting_period: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    bank_occurred: bool = True
    category_l1: str | None = None
    category_l2: str | None = None
    confidence: Decimal | None = None
    reason: str | None = None


class MatchDetailCategory(BaseModel):
    expense_item_id: str
    category_l1: str | None = None
    category_l2: str | None = None


class MatchFinalize(MatchCreate):
    detail_categories: list[MatchDetailCategory] = Field(default_factory=list, max_length=500)
    paid_accounting: bool = False


class MatchRead(MatchCreate):
    accrual_covered_amount: Decimal = Decimal(0)
    model_config = ConfigDict(from_attributes=True)

    id: str
    status: MatchStatus
    confirmed_by: str | None
    confirmed_at: datetime | None
    created_at: datetime
    updated_at: datetime


class AutoMatchResult(BaseModel):
    created_count: int
    skipped_count: int
    matches: list[MatchRead]


class RevenueMatchCreate(BaseModel):
    bank_transaction_id: str
    channel: str
    revenue_start_date: date
    revenue_end_date: date
    amount: Decimal = Field(gt=0)
    accounting_period: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    revenue_record_ids: list[str] = Field(default_factory=list)
    confidence: Decimal | None = None
    reason: str | None = None


class RevenueMatchBatchCreate(BaseModel):
    bank_transaction_id: str
    revenue_record_ids: list[str] = Field(min_length=1)
    amount: Decimal = Field(gt=0)
    accounting_period: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    confidence: Decimal | None = None
    reason: str | None = None


class RevenueMatchRead(RevenueMatchCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    status: MatchStatus
    confirmed_by: str | None
    confirmed_at: datetime | None
    created_at: datetime
    updated_at: datetime


class DingTalkConfigRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    corp_id: str | None
    app_key: str | None
    app_secret_configured: bool
    admin_user_id: str | None
    drive_union_id: str | None
    status: str
    last_template_sync_at: datetime | None
    last_instance_sync_at: datetime | None


class DingTalkConfigUpdate(BaseModel):
    corp_id: str | None = None
    app_key: str | None = None
    app_secret: str | None = None
    admin_user_id: str | None = None
    drive_union_id: str | None = None


class DingTalkAutoSyncSettingRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    enabled: bool
    scheduled_time: str
    interval_minutes: int
    window_days: int
    approval_overlap_days: int
    root_dept_id: str
    max_depth: int
    page_size: int
    max_pages: int
    skip_existing: bool
    sync_departments: bool
    sync_templates: bool
    sync_approvals: bool
    paused: bool
    next_run_at: datetime | None
    last_run_at: datetime | None
    approval_watermark_at: datetime | None
    last_job_id: str | None
    last_status: str | None
    last_error: str | None
    created_at: datetime
    updated_at: datetime


class DingTalkAutoSyncSettingUpdate(BaseModel):
    enabled: bool | None = None
    scheduled_time: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    sync_departments: bool | None = None
    sync_templates: bool | None = None
    sync_approvals: bool | None = None
    paused: bool | None = None
    skip_existing: bool | None = None
    interval_minutes: int | None = Field(default=None, ge=1, le=1440)
    window_days: int | None = Field(default=None, ge=1, le=730)
    approval_overlap_days: int | None = Field(default=None, ge=0, le=30)
    root_dept_id: str | None = Field(default=None, min_length=1, max_length=120)
    max_depth: int | None = Field(default=None, ge=1, le=20)
    page_size: int | None = Field(default=None, ge=1, le=100)
    max_pages: int | None = Field(default=None, ge=1, le=5000)


class ApprovalTemplateCreate(BaseModel):
    allow_dual_reconciliation: bool = False
    is_preopening_expense: bool = False
    process_code: str = Field(min_length=1, max_length=160)
    name: str = Field(min_length=1, max_length=160)
    is_enabled: bool = True


class ApprovalTemplateUpdate(BaseModel):
    allow_dual_reconciliation: bool | None = None
    is_preopening_expense: bool | None = None
    name: str | None = Field(default=None, min_length=1, max_length=160)
    is_enabled: bool | None = None


class ApprovalTemplateRead(ApprovalTemplateCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    mapping_status: str
    last_sync_at: datetime | None
    raw_snapshot: str | None
    created_at: datetime
    updated_at: datetime


class TemplateFieldMappingCreate(BaseModel):
    standard_field: str = Field(min_length=1, max_length=80)
    display_label: str | None = Field(default=None, max_length=120)
    source_field_id: str | None = None
    source_field_name: str = Field(min_length=1, max_length=120)
    source_path: str | None = None
    field_type: str | None = None
    show_in_list: bool = False
    show_in_detail: bool = True
    is_required: bool = False
    sort_order: int = 0


class TemplateFieldMappingRead(TemplateFieldMappingCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    template_id: str
    created_at: datetime
    updated_at: datetime


class TemplateFieldMappingReorderItem(BaseModel):
    id: str
    sort_order: int


class TemplateFieldMappingReorderRequest(BaseModel):
    items: list[TemplateFieldMappingReorderItem]


class ApprovalTemplateNodeCreate(BaseModel):
    activity_id: str = Field(min_length=1, max_length=120)
    node_name: str = Field(min_length=1, max_length=160)
    node_type: str | None = Field(default=None, max_length=60)
    sort_order: int = 0
    is_active: bool = True


class ApprovalTemplateNodeUpdate(BaseModel):
    activity_id: str | None = Field(default=None, min_length=1, max_length=120)
    node_name: str | None = Field(default=None, min_length=1, max_length=160)
    node_type: str | None = Field(default=None, max_length=60)
    sort_order: int | None = None
    is_active: bool | None = None


class ApprovalTemplateNodeRead(ApprovalTemplateNodeCreate):
    model_config = ConfigDict(from_attributes=True)

    id: str
    template_id: str
    created_at: datetime
    updated_at: datetime


class TemplateFieldCandidate(BaseModel):
    source_field_id: str | None = None
    source_field_name: str
    source_path: str | None = None
    field_type: str | None = None
    sample_value: object | None = None


class DingTalkDepartmentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    dept_id: str
    name: str
    parent_id: str | None = None
    path: str
    depth: int
    is_store_candidate: bool
    store_id: str | None = None
    store_name: str | None = None
    is_active: bool = True
    last_seen_at: datetime | None = None
    last_synced_at: datetime | None = None


class DingTalkDepartmentPullResult(BaseModel):
    departments: list[DingTalkDepartmentRead]
    pulled_count: int
    created_count: int
    updated_count: int
    deactivated_count: int
    candidate_count: int


class DingTalkDepartmentSyncPreview(BaseModel):
    departments: list[DingTalkDepartmentRead]
    candidate_count: int
    existing_count: int
    create_count: int
    update_count: int


class DingTalkDepartmentSyncResult(BaseModel):
    created_count: int
    updated_count: int
    skipped_count: int
    stores: list[StoreRead]


class DingTalkSyncReadiness(BaseModel):
    sync_mode: str
    config_ready: bool
    department_ready: bool
    store_mapping_ready: bool
    template_ready: bool
    approval_sync_ready: bool
    department_count: int
    store_candidate_count: int
    mapped_store_count: int
    template_count: int
    enabled_template_count: int
    configured_enabled_template_count: int
    unconfigured_enabled_templates: list[str] = []
    blockers: list[str] = []
    warnings: list[str] = []


class LedgerReportSummary(BaseModel):
    store_id: str
    store_name: str
    period: str
    ledger_status: LedgerStatus
    income_amount: Decimal
    expense_amount: Decimal
    profit_amount: Decimal
    pending_expense_count: int
    pending_bank_transaction_count: int


class StoreReportSummary(LedgerReportSummary):
    ledger_id: str


class LedgerPeriodOption(BaseModel):
    ledger_id: str
    store_id: str
    period: str
    ledger_status: LedgerStatus


class ReportPeriodOption(BaseModel):
    period: str
    store_count: int


class ExpenseBreakdownItem(BaseModel):
    name: str
    amount: Decimal
    item_count: int


class RevenueChannelBreakdownItem(BaseModel):
    channel: str
    gross_amount: Decimal
    net_amount: Decimal
    fee_amount: Decimal
    fee_rate: Decimal
    matched_amount: Decimal
    unmatched_amount: Decimal
    reconciliation_rate: Decimal
    record_count: int


class RevenueChannelMonthlyBreakdownItem(BaseModel):
    period: str
    channel: str
    gross_amount: Decimal
    net_amount: Decimal
    record_count: int


class LedgerReportDetail(BaseModel):
    summary: LedgerReportSummary
    revenue_records: list[RevenueRecordRead]
    revenue_channel_breakdown: list[RevenueChannelBreakdownItem] = Field(default_factory=list)
    category_breakdown: list[ExpenseBreakdownItem]
    supplier_breakdown: list[ExpenseBreakdownItem]
    pending_expense_items: list[ExpenseItemRead]
    pending_bank_transactions: list[BankTransactionRead]


class LedgerTrend(BaseModel):
    store_id: str
    store_name: str
    items: list[LedgerReportSummary]


class StoreComparisonReport(BaseModel):
    period: str
    items: list[LedgerReportSummary]
    total_income_amount: Decimal
    total_expense_amount: Decimal
    total_profit_amount: Decimal


class StoreLedgerWorkspaceMetrics(BaseModel):
    revenue_record_count: int
    revenue_income_amount: Decimal = Decimal("0.00")
    revenue_net_amount: Decimal = Decimal("0.00")
    income_amount: Decimal
    expense_amount: Decimal
    food_cost_amount: Decimal = Decimal("0.00")
    gross_profit_amount: Decimal = Decimal("0.00")
    net_income_amount: Decimal
    fee_amount: Decimal
    income_year_over_year: Decimal | None = None
    income_month_over_month: Decimal | None = None
    approval_amount: Decimal = Decimal("0.00")
    approval_accounting_amount: Decimal = Decimal("0.00")
    labor_cost_amount: Decimal = Decimal("0.00")
    rent_cost_amount: Decimal = Decimal("0.00")
    operation_expense_amount: Decimal = Decimal("0.00")
    food_cost_rate: Decimal | None = None
    labor_cost_rate: Decimal | None = None
    rent_cost_rate: Decimal | None = None
    operation_expense_rate: Decimal | None = None
    chicken_cost_amount: Decimal = Decimal("0.00")
    mushroom_cost_amount: Decimal = Decimal("0.00")
    chicken_cost_rate: Decimal | None = None
    mushroom_cost_rate: Decimal | None = None
    bank_transaction_count: int
    matched_bank_amount: Decimal = Decimal("0.00")
    unmatched_bank_transaction_count: int
    approval_count: int
    matched_approval_count: int
    unmatched_approval_count: int
    pending_approval_count: int
    revenue_match_count: int
    pending_revenue_match_count: int
    expense_category_summary: list[ExpenseBreakdownItem] = []
    revenue_channel_summary: list[RevenueChannelBreakdownItem] = []
    revenue_channel_monthly_summary: list[RevenueChannelMonthlyBreakdownItem] = []
    approval_template_summary: list["StoreLedgerApprovalTemplateSummaryItem"] = []


class StoreLedgerWorkspaceRead(BaseModel):
    store: StoreRead
    period: str
    ledgers: list[LedgerRead]
    selected_ledger: LedgerRead | None
    close_check: LedgerCloseCheck | None = None
    metrics: StoreLedgerWorkspaceMetrics
    bank_transactions: list[BankTransactionRead]
    revenue_records: list[RevenueRecordRead]
    approval_instances: list["ApprovalInstanceRead"]
    revenue_matches: list["RevenueMatchRead"]


class StoreLedgerApprovalTemplateSummaryItem(BaseModel):
    template_id: str
    template_name: str
    approval_count: int
    matched_count: int
    unmatched_count: int
    total_amount: Decimal = Decimal("0.00")


class FinancialAnalyticsMetrics(BaseModel):
    store_count: int
    period_count: int
    total_income_amount: Decimal
    total_net_income_amount: Decimal
    total_fee_amount: Decimal
    approval_month_amount: Decimal
    total_expense_amount: Decimal
    total_profit_amount: Decimal
    bank_expense_amount: Decimal
    matched_expense_amount: Decimal
    unmatched_bank_amount: Decimal
    unmatched_bank_count: int
    pending_expense_amount: Decimal
    pending_expense_count: int
    confirmed_match_count: int
    pending_match_count: int
    bank_not_occurred_count: int


class FinancialAnalyticsTrendItem(BaseModel):
    period: str
    income_amount: Decimal
    expense_amount: Decimal
    profit_amount: Decimal
    bank_expense_amount: Decimal
    matched_expense_amount: Decimal
    unmatched_bank_amount: Decimal
    bank_transaction_count: int


class FinancialAnalyticsStoreItem(BaseModel):
    store_id: str
    store_name: str
    income_amount: Decimal
    expense_amount: Decimal
    profit_amount: Decimal
    bank_expense_amount: Decimal
    matched_expense_amount: Decimal
    unmatched_bank_amount: Decimal
    unmatched_bank_count: int
    pending_expense_amount: Decimal
    pending_expense_count: int


class FinancialAnalyticsCategoryItem(BaseModel):
    category_l1: str
    category_l2: str | None = None
    amount: Decimal
    item_count: int


class FinancialAnalyticsTemplateItem(BaseModel):
    template_id: str
    template_name: str
    approval_count: int
    expense_amount: Decimal
    matched_amount: Decimal


class FinancialAnalyticsReconciliationItem(BaseModel):
    status: str
    count: int
    amount: Decimal


class FinancialAnalyticsApprovalStatusItem(BaseModel):
    status: str
    count: int
    amount: Decimal


class FinancialAnalyticsReport(BaseModel):
    metrics: FinancialAnalyticsMetrics
    trends: list[FinancialAnalyticsTrendItem]
    stores: list[FinancialAnalyticsStoreItem]
    revenue_channels: list[RevenueChannelBreakdownItem] = []
    revenue_channel_monthly_summary: list[RevenueChannelMonthlyBreakdownItem] = []
    approval_status_summary: list[FinancialAnalyticsApprovalStatusItem] = []
    categories: list[FinancialAnalyticsCategoryItem]
    templates: list[FinancialAnalyticsTemplateItem]
    reconciliation: list[FinancialAnalyticsReconciliationItem]


class StartApprovalSyncRequest(BaseModel):
    template_id: str | None = None
    started_by: str = Field(default="system", max_length=80)
    start_at: datetime | None = None
    end_at: datetime | None = None
    page_size: int = Field(default=10, ge=1, le=10)
    max_pages: int = Field(default=500, ge=1, le=500)
    skip_existing: bool = True
    run_async: bool = False

    @model_validator(mode="after")
    def validate_time_range(self) -> "StartApprovalSyncRequest":
        start_at = (
            self.start_at.astimezone(UTC).replace(tzinfo=None)
            if self.start_at and self.start_at.tzinfo
            else self.start_at
        )
        end_at = (
            self.end_at.astimezone(UTC).replace(tzinfo=None)
            if self.end_at and self.end_at.tzinfo
            else self.end_at
        )
        if start_at and end_at and end_at < start_at:
            raise ValueError("结束时间不能早于开始时间")
        return self


class StartStoreApprovalSyncRequest(BaseModel):
    store_id: str = Field(min_length=1, max_length=32)
    ledger_period: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    template_id: str | None = None
    started_by: str = Field(default="system", max_length=80)
    start_at: datetime | None = None
    end_at: datetime | None = None
    skip_existing: bool = True

    @model_validator(mode="after")
    def validate_time_range(self) -> "StartStoreApprovalSyncRequest":
        if (self.start_at is None) != (self.end_at is None):
            raise ValueError("开始时间和结束时间必须同时提供")
        start_at = (
            self.start_at.astimezone(UTC).replace(tzinfo=None)
            if self.start_at and self.start_at.tzinfo
            else self.start_at
        )
        end_at = (
            self.end_at.astimezone(UTC).replace(tzinfo=None)
            if self.end_at and self.end_at.tzinfo
            else self.end_at
        )
        if start_at and end_at and end_at <= start_at:
            raise ValueError("结束时间必须晚于开始时间")
        return self


class ResumeApprovalSyncRequest(BaseModel):
    started_by: str = Field(default="system", max_length=80)
    page_size: int = Field(default=10, ge=1, le=10)
    max_pages: int = Field(default=500, ge=1, le=500)
    skip_existing: bool = True
    run_async: bool = False


class SyncJobRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    job_type: str
    status: str
    started_by: str | None
    started_at: datetime | None
    finished_at: datetime | None
    request_start_at: datetime | None
    request_end_at: datetime | None
    next_cursor: str | None
    processed_count: int
    success_count: int
    failed_count: int
    error_message: str | None
    raw_summary: str | None
    created_at: datetime
    updated_at: datetime


class StoreApprovalSyncResult(BaseModel):
    job: SyncJobRead
    store_id: str
    ledger_period: str
    scanned_count: int
    matched_count: int
    outside_scope_count: int
    unresolved_store_count: int


class DingTalkAutoSyncRunResult(BaseModel):
    job: SyncJobRead
    setting: DingTalkAutoSyncSettingRead
    department_pull: DingTalkDepartmentPullResult | None = None
    department_sync: DingTalkDepartmentSyncResult | None = None
    template_sync: dict[str, int] | None = None
    approval_sync: SyncJobRead | None = None


class ApprovalParseExpenseRow(BaseModel):
    description: str
    amount: Decimal
    category_l1: str | None = None
    category_l2: str | None = None
    supplier_name: str | None = None
    payee_account: str | None = None


class ApprovalParsePreview(BaseModel):
    template_id: str
    approval_instance_id: str
    dingtalk_instance_id: str
    approval_no: str | None = None
    store_id: str | None = None
    store_name: str | None = None
    store_text: str | None = None
    originator_dept_id: str | None = None
    originator_dept_name: str | None = None
    expense_date: datetime | None = None
    expense_row_count: int
    rows: list[ApprovalParseExpenseRow]
    voucher_count: int
    missing_fields: list[str]
    can_create_expense: bool


class ApprovalReparseRequest(BaseModel):
    instance_id: str | None = None
    limit: int = Field(default=100, ge=1, le=500)
    started_by: str = "system"


class ApprovalReparseResult(BaseModel):
    processed_count: int
    reparsed_count: int
    skipped_count: int
    created_expense_count: int
    job: SyncJobRead


class ApprovalDiagnosisItem(BaseModel):
    approval_no: str
    found: bool
    approval_instance_id: str | None = None
    dingtalk_instance_id: str | None = None
    template_id: str | None = None
    template_name: str | None = None
    store_id: str | None = None
    parse_status: str | None = None
    processing_status: str | None = None
    approval_status: str | None = None
    submit_at: datetime | None = None
    dingtalk_modified_at: datetime | None = None
    matched_expense_item_count: int = 0
    pending_expense_item_count: int = 0
    total_expense_amount: Decimal = Decimal("0.00")


class ApprovalDiagnosisResult(BaseModel):
    items: list[ApprovalDiagnosisItem]


class ApprovalModifiedResyncRequest(BaseModel):
    start_at: datetime | None = None
    end_at: datetime | None = None
    template_id: str | None = None
    store_id: str | None = None
    limit: int = Field(default=200, ge=1, le=1000)
    started_by: str = "system"

    @model_validator(mode="after")
    def validate_time_range(self) -> "ApprovalModifiedResyncRequest":
        if (self.start_at is None) != (self.end_at is None):
            raise ValueError("开始时间和结束时间必须同时提供")
        if self.start_at and self.end_at and self.end_at < self.start_at:
            raise ValueError("结束时间不能早于开始时间")
        return self


class ApprovalModifiedResyncResult(BaseModel):
    processed_count: int
    updated_count: int
    skipped_count: int
    failed_count: int
    job: SyncJobRead


class ApprovalStoreUpdate(BaseModel):
    store_id: str | None = None
    reason: str = Field(min_length=1, max_length=1000)


class ApprovalInstanceRead(BaseModel):
    mapped_total_amount: Decimal | None = None
    store_issue: str | None = None
    title: str | None = None
    expense_scope: str = "operating"
    model_config = ConfigDict(from_attributes=True)

    id: str
    template_id: str
    dingtalk_instance_id: str
    approval_no: str | None
    store_id: str | None
    manual_store_id: str | None = None
    store_override_reason: str | None = None
    department_name: str | None = None
    applicant_name: str | None
    applicant_user_id: str | None
    approval_status: str
    parse_status: str = "unparsed"
    parse_error: str | None = None
    last_parsed_at: datetime | None = None
    submit_at: datetime | None
    approved_at: datetime | None
    dingtalk_modified_at: datetime | None = None
    raw_payload: str | None
    synced_job_id: str | None
    node_name_map: dict[str, str] = Field(default_factory=dict)
    expense_item_count: int = 0
    classified_expense_item_count: int = 0
    matched_expense_item_count: int = 0
    pending_expense_item_count: int = 0
    sync_conflict_expense_item_count: int = 0
    total_expense_amount: Decimal = Decimal("0.00")
    confirmed_match_amount: Decimal = Decimal("0.00")
    candidate_match_count: int = 0
    processing_status: str = "unparsed"
    created_at: datetime
    updated_at: datetime


class ReconciliationExpenseCandidate(BaseModel):
    expense_item: ExpenseItemRead
    approval_instance: ApprovalInstanceRead | None = None
    template_name: str | None = None
    display_fields: dict[str, object | None] = Field(default_factory=dict)
    remaining_amount: Decimal
    score: Decimal
    reason: str


class ReconciliationCandidateResult(BaseModel):
    bank_transaction: BankTransactionRead | None = None
    remaining_amount: Decimal
    candidates: list[ReconciliationExpenseCandidate]


class ReconciliationRecord(BaseModel):
    approval_change_pending: bool = False
    settled_bank_transactions: list[BankTransactionRead] = Field(default_factory=list)
    match: MatchRead
    bank_transaction: BankTransactionRead
    expense_item: ExpenseItemRead
    approval_instance: ApprovalInstanceRead | None = None
    template_name: str | None = None
    display_fields: dict[str, object | None] = Field(default_factory=dict)


class ReconciliationRecordUpdate(BaseModel):
    expense_item_id: str | None = None
    amount: Decimal | None = Field(default=None, gt=0)
    accounting_allocations: list[AccountingAllocationInput] | None = Field(default=None, min_length=1, max_length=60)
    accounting_version: int | None = Field(default=None, ge=0)
    accounting_period: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    bank_occurred: bool | None = None
    category_l1: str | None = None
    category_l2: str | None = None
    reason: str | None = None


class FinancialAnalyticsDetailReport(BaseModel):
    title: str
    expense_items: list[ExpenseItemRead] = Field(default_factory=list)
    bank_transactions: list[BankTransactionRead] = Field(default_factory=list)
    approval_instances: list[ApprovalInstanceRead] = Field(default_factory=list)
    reconciliation_records: list[ReconciliationRecord] = Field(default_factory=list)


class TemplateSampleApprovalResult(BaseModel):
    instance: ApprovalInstanceRead | None = None
    field_candidates: list[TemplateFieldCandidate]
    pulled_count: int


class TemplateFieldCandidateSampleRequest(BaseModel):
    approval_instance_id: str


class BankImportRowError(BaseModel):
    row_number: int
    message: str


class BankImportResult(BaseModel):
    job: SyncJobRead
    created_count: int
    skipped_count: int
    row_errors: list[BankImportRowError] = Field(default_factory=list)


class BankImportRollbackResult(BaseModel):
    job: SyncJobRead
    deleted_count: int


class BankImportPreviewRow(BaseModel):
    row_number: int
    occurred_at: datetime
    direction: str
    amount: Decimal
    counterparty_name: str | None
    counterparty_account: str | None
    summary: str | None
    bank_serial_no: str | None
    duplicate: bool


class BankImportPreviewResult(BaseModel):
    valid_count: int
    duplicate_count: int
    error_count: int
    preview_rows: list[BankImportPreviewRow] = Field(default_factory=list)
    row_errors: list[BankImportRowError] = Field(default_factory=list)
