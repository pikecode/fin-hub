from uuid import uuid4
import re
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_session
from app.modules.report_reads import scoped_report_read
from app.models import (
    DividendOpeningBalance,
    DividendEntry,
    DividendMonth,
    DividendShareholder,
    Ledger,
    MasterDataStatus,
    Store,
    StoreStatus,
    User,
    UserRole,
    new_id,
    utc_now,
)
from app.modules.auth.permissions import ensure_permission, ensure_store_access
from app.modules.auth.router import audit_actor, get_current_user, require_roles
from app.modules.audit.service import write_audit_log
from app.modules.store_ledgers.router import calculate_store_ledger_profit, calculate_store_ledger_profits
from app.schemas import (
    ApiEnvelope,
    DividendEntryRead,
    DividendMonthRead,
    DividendMonthUpdate,
    DividendShareholderCreate,
    DividendShareholderRead,
    DividendShareholderUpdate,
    DividendWorkspaceRead,
)

from app.modules.dividend.opening import configured_history, opening_read, ensure_month_mutable, lock_store as lock_dividend_store, valid_period

router = APIRouter(prefix="/dividends", tags=["dividends"])
MONEY = Decimal("0.01")


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != UserRole.ADMIN.value:
        raise HTTPException(status_code=403, detail="仅管理员可操作分红管理")
    return current_user


def ensure_store(session: Session, store_id: str, user: User) -> Store:
    ensure_permission(session, user, "stores.view")
    ensure_store_access(session, user, store_id)
    store = session.get(Store, store_id)
    if store is None or store.status != StoreStatus.ACTIVE.value:
        raise HTTPException(status_code=404, detail="Store not found")
    return store


def month_row(session: Session, store: Store, period: str) -> DividendMonth:
    month = session.scalar(select(DividendMonth).where(DividendMonth.store_id == store.id, DividendMonth.period == period))
    if month is None:
        month = DividendMonth(store_id=store.id, period=period)
        session.add(month)
        session.flush()
    return month


def net_profit(session: Session, store: Store, period: str, month: DividendMonth | None = None) -> Decimal:
    if period < "2026-10":
        return Decimal(month.manual_net_profit or 0).quantize(MONEY) if month else Decimal("0.00")
    return calculate_store_ledger_profit(session, store.id, period).quantize(MONEY)


def month_read(session: Session, store: Store, month: DividendMonth, historical_profit: Decimal, historical_distribution: Decimal, cumulative_capital: Decimal, *, preloaded_entries=None, report_profit=None) -> DividendMonthRead:
    entries = preloaded_entries if preloaded_entries is not None else list(session.scalars(select(DividendEntry).where(DividendEntry.month_id == month.id).order_by(DividendEntry.created_at.asc())))
    distribution = sum((Decimal(item.amount) for item in entries if item.entry_type == "distribution"), Decimal("0.00"))
    capital = sum((Decimal(item.amount) for item in entries if item.entry_type == "capital"), Decimal("0.00"))
    profit = net_profit(session, store, month.period, month) if month.period < "2026-10" or report_profit is None else Decimal(report_profit).quantize(MONEY)
    total_profit = historical_profit + profit
    total_distribution = historical_distribution + distribution
    total_capital = cumulative_capital + capital
    return DividendMonthRead(
        id=month.id, store_id=store.id, period=month.period, net_profit=profit,
        manual_net_profit=month.manual_net_profit,
        manual_remaining_undistributed=month.manual_remaining_undistributed,
        profit_source="manual" if month.period < "2026-10" else "report",
        distribution_amount=distribution, capital_amount=capital,
        preopening_coverage_amount=sum((Decimal(e.amount) for e in entries if e.entry_type == "preopening_coverage"), Decimal(0)),
        historical_profit=total_profit, historical_distribution=total_distribution,
        remaining_undistributed=month.manual_remaining_undistributed if month.period <= "2026-10" else None,
        cumulative_capital=total_capital, reference_ratio=month.reference_ratio,
        suggested_distribution=(max(Decimal("0.00"), profit) * Decimal(month.reference_ratio) / Decimal("100")) if month.period >= "2026-10" else Decimal("0.00"),
        no_distribution=month.no_distribution, no_capital=month.no_capital,
        locked=month.locked,
        entries=[DividendEntryRead.model_validate(item) for item in entries],
    )


def available_periods(session: Session, store: Store, selected_period: str) -> list[str]:
    periods = set(session.scalars(select(Ledger.period).where(Ledger.store_id == store.id)).all())
    periods.update(session.scalars(select(DividendMonth.period).where(DividendMonth.store_id == store.id)).all())
    opening = session.get(DividendOpeningBalance, store.id)
    if opening:
        periods.add(opening.start_period)
    periods.add(selected_period)
    return sorted(periods, reverse=True)


def history_rows(session: Session, store: Store, selected_period: str, create_missing: bool = True) -> list[DividendMonthRead]:
    ordered = sorted(available_periods(session, store, selected_period))
    months = {month.period: month for month in session.scalars(select(DividendMonth).where(DividendMonth.store_id == store.id)).all()}
    for period in ordered:
        if period not in months:
            months[period] = DividendMonth(id=uuid4().hex, store_id=store.id, period=period, reference_ratio=60, no_distribution=False, no_capital=False, locked=False)
            if create_missing:
                session.add(months[period])
    if create_missing:
        session.flush()
    profits = calculate_store_ledger_profits(session, store.id, [period for period in ordered if period >= "2026-10"])
    entries_by_month = {}
    for entry in session.scalars(select(DividendEntry).where(
        DividendEntry.month_id.in_([month.id for month in months.values()])
    ).order_by(DividendEntry.created_at.asc())):
        entries_by_month.setdefault(entry.month_id, []).append(entry)
    result: list[DividendMonthRead] = []
    total_profit = total_distribution = total_capital = Decimal("0.00")
    remaining = None
    total_coverage = Decimal(0)
    for period in ordered:
        month = months[period]
        row = month_read(session, store, month, total_profit, total_distribution, total_capital, preloaded_entries=entries_by_month.get(month.id, []), report_profit=profits.get(period))
        total_coverage += row.preopening_coverage_amount
        row.cumulative_preopening_coverage = total_coverage
        if period <= "2026-10":
            row.remaining_undistributed = month.manual_remaining_undistributed
            if period == "2026-10":
                remaining = month.manual_remaining_undistributed
        else:
            if remaining is not None:
                remaining = (Decimal(remaining) + row.net_profit - row.distribution_amount - row.preopening_coverage_amount).quantize(MONEY)
            row.remaining_undistributed = remaining
        total_profit = row.historical_profit
        total_distribution = row.historical_distribution
        total_capital = row.cumulative_capital
        result.append(row)
    selected_index = next((index for index, row in enumerate(result) if row.period == selected_period), len(result) - 1)
    # 展示期初连续 12 个月，再加当前查看月份；手工补录的历史月份始终保留，累计值仍基于完整历史计算。
    start_index = max(0, selected_index - 12)
    visible = set(range(start_index, selected_index + 1))
    visible.update(
        index for index, row in enumerate(result)
        if index <= selected_index and (row.manual_net_profit is not None or row.manual_remaining_undistributed is not None)
    )
    return [result[index] for index in sorted(visible, reverse=True)]


@router.get("/workspace", response_model=ApiEnvelope[DividendWorkspaceRead])
@scoped_report_read
def read_workspace(store_id: str, period: str, session: Session = Depends(get_session), current_user: User = Depends(get_current_user)) -> ApiEnvelope[DividendWorkspaceRead]:
    store = ensure_store(session, store_id, current_user)
    shareholders = list(session.scalars(select(DividendShareholder).where(DividendShareholder.store_id == store_id).order_by(DividendShareholder.status.asc(), DividendShareholder.created_at.asc())))
    valid_period(period)
    opening = opening_read(session, store_id)
    history = configured_history(session, store_id, period) if opening.configured else None
    if history is None:
        month_row(session, store, period)
        history = history_rows(session, store, period)
        session.commit()
    current = next(row for row in history if row.period == period)
    warnings = []
    if not opening.configured:
        warnings.append("尚未确认期初数据，暂沿用原有历史口径；请通过录入历史数据选择起始月份。")
    elif current.excluded_from_calculation:
        warnings.append(f"当前月份早于数据隔离月份 {opening.start_period}，记录仅供查看，不参与累计计算。")
    funding = opening.model_dump(mode="json")
    from app.modules.dividend.coverage import construction_metrics
    funding.update(construction_metrics(funding, current.cumulative_preopening_coverage))
    return ApiEnvelope(data=DividendWorkspaceRead(
        store=store, period=period,
        shareholders=[DividendShareholderRead.model_validate(item) for item in shareholders],
        current=current, history=sorted(history, key=lambda item: item.period, reverse=True),
        available_periods=sorted(set(available_periods(session, store, period)) | {row.period for row in history}, reverse=True),
        opening=opening, funding={field: funding[field] for field in ("preopening_investment", "preopening_expense_override", "preopening_expense_amount", "preopening_expense_source", "preopening_balance", "preopening_profit_covered", "preopening_uncovered")}, warnings=warnings,
    ))


@router.get("/shareholders", response_model=ApiEnvelope[list[DividendShareholderRead]])
def list_shareholders(store_id: str, session: Session = Depends(get_session), current_user: User = Depends(get_current_user)) -> ApiEnvelope[list[DividendShareholderRead]]:
    ensure_store(session, store_id, current_user)
    items = session.scalars(select(DividendShareholder).where(DividendShareholder.store_id == store_id).order_by(DividendShareholder.status.asc(), DividendShareholder.created_at.asc())).all()
    return ApiEnvelope(data=[DividendShareholderRead.model_validate(item) for item in items])


@router.post("/shareholders", response_model=ApiEnvelope[DividendShareholderRead], status_code=201)
def create_shareholder(payload: DividendShareholderCreate, session: Session = Depends(get_session), current_user: User = Depends(require_admin)) -> ApiEnvelope[DividendShareholderRead]:
    store = ensure_store(session, payload.store_id, current_user)
    existing_ratio = sum((Decimal(item.holding_ratio) for item in session.scalars(select(DividendShareholder).where(DividendShareholder.store_id == store.id, DividendShareholder.status == MasterDataStatus.ACTIVE.value))), Decimal("0"))
    if existing_ratio + payload.holding_ratio > 100:
        raise HTTPException(status_code=422, detail="启用股东持股比例不能超过100%")
    item = DividendShareholder(**payload.model_dump())
    session.add(item)
    write_audit_log(session, actor=audit_actor(current_user), action="dividend_shareholder.create", resource_type="dividend_shareholder", resource_id=item.id, summary=f"新增股东：{item.name}")
    session.commit()
    session.refresh(item)
    return ApiEnvelope(data=DividendShareholderRead.model_validate(item))


@router.patch("/shareholders/{shareholder_id}", response_model=ApiEnvelope[DividendShareholderRead])
def update_shareholder(shareholder_id: str, payload: DividendShareholderUpdate, session: Session = Depends(get_session), current_user: User = Depends(require_admin)) -> ApiEnvelope[DividendShareholderRead]:
    item = session.get(DividendShareholder, shareholder_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Shareholder not found")
    ensure_store(session, item.store_id, current_user)
    changes = payload.model_dump(exclude_unset=True)
    if "holding_ratio" in changes and item.status == MasterDataStatus.ACTIVE.value:
        other = sum((Decimal(row.holding_ratio) for row in session.scalars(select(DividendShareholder).where(DividendShareholder.store_id == item.store_id, DividendShareholder.id != item.id, DividendShareholder.status == MasterDataStatus.ACTIVE.value))), Decimal("0"))
        if other + changes["holding_ratio"] > 100:
            raise HTTPException(status_code=422, detail="启用股东持股比例不能超过100%")
    for field, value in changes.items():
        setattr(item, field, value)
    write_audit_log(session, actor=audit_actor(current_user), action="dividend_shareholder.update", resource_type="dividend_shareholder", resource_id=item.id, summary=f"更新股东：{item.name}", metadata=changes)
    session.commit()
    session.refresh(item)
    return ApiEnvelope(data=DividendShareholderRead.model_validate(item))


@router.put("/months/{store_id}/{period}", response_model=ApiEnvelope[DividendWorkspaceRead])
def update_month(store_id: str, period: str, payload: DividendMonthUpdate, session: Session = Depends(get_session), current_user: User = Depends(require_admin)) -> ApiEnvelope[DividendWorkspaceRead]:
    store = ensure_store(session, store_id, current_user)
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", period):
        raise HTTPException(status_code=422, detail="月份格式必须为YYYY-MM")
    opening = ensure_month_mutable(session, store_id, period)
    changes = payload.model_dump(exclude_unset=True)
    if opening and any(field in changes for field in ("manual_net_profit", "manual_remaining_undistributed")):
        raise HTTPException(422, "已设置期初数据，净利润由报表计算；历史余额请从期初入口维护")
    if "manual_net_profit" in changes and period >= "2026-10":
        raise HTTPException(status_code=422, detail="2026年10月起净利润由财务报表计算，不支持人工录入")
    if "manual_remaining_undistributed" in changes and period > "2026-10":
        raise HTTPException(status_code=422, detail="2026年11月起剩余未分配利润使用公式计算，不支持人工录入")
    month = month_row(session, store, period)
    if month.locked:
        raise HTTPException(status_code=409, detail="月份已锁定，请先解锁")
    for field in ("manual_net_profit", "manual_remaining_undistributed"):
        if field in changes:
            value = changes.pop(field)
            if value is None or not value.is_finite():
                raise HTTPException(status_code=422, detail="请输入有效金额")
            previous = getattr(month, field)
            setattr(month, field, value.quantize(MONEY, rounding=ROUND_HALF_UP))
            write_audit_log(
                session, actor=audit_actor(current_user), action="dividend_month.manual_amount",
                resource_type="dividend_month", resource_id=month.id,
                summary=f"录入{period}手工{'净利润' if field == 'manual_net_profit' else '期末剩余未分配利润'}",
                metadata={"field": field, "before": str(previous) if previous is not None else None, "after": str(getattr(month, field))},
            )
    for field in ("reference_ratio", "no_distribution", "no_capital"):
        if field in changes:
            setattr(month, field, changes[field])
    if any(field in changes for field in ("reference_ratio", "no_distribution", "no_capital")):
        write_audit_log(
            session,
            actor=audit_actor(current_user),
            action="dividend_month.update",
            resource_type="dividend_month",
            resource_id=month.id,
            summary=f"更新分红月份：{period}",
            metadata={field: changes[field] for field in ("reference_ratio", "no_distribution", "no_capital") if field in changes},
        )
    shareholders = {item.id: item for item in session.scalars(select(DividendShareholder).where(DividendShareholder.store_id == store_id, DividendShareholder.status == MasterDataStatus.ACTIVE.value))}
    if (payload.distribution is not None or payload.capital is not None) and shareholders and sum((Decimal(item.holding_ratio) for item in shareholders.values()), Decimal("0")) != Decimal("100"):
        raise HTTPException(status_code=422, detail="启用股东持股比例合计必须等于100%")
    for entry_type, rows in (("distribution", payload.distribution), ("capital", payload.capital)):
        if rows is None:
            continue
        total = sum((row.amount for row in rows), Decimal("0.00")).quantize(MONEY, rounding=ROUND_HALF_UP)
        session.query(DividendEntry).filter(DividendEntry.month_id == month.id, DividendEntry.entry_type == entry_type).delete(synchronize_session=False)
        for row in rows:
            shareholder = shareholders.get(row.shareholder_id or "")
            if shareholder is None:
                raise HTTPException(status_code=422, detail="股东不存在或已停用")
            session.add(DividendEntry(month_id=month.id, entry_type=entry_type, shareholder_id=shareholder.id, shareholder_name=shareholder.name, holding_ratio=shareholder.holding_ratio, amount=row.amount, remark=row.remark))
        write_audit_log(session, actor=audit_actor(current_user), action=f"dividend_{entry_type}.save", resource_type="dividend_month", resource_id=month.id, summary=f"保存{period}{entry_type}：{total}")
    if payload.preopening_coverage is not None:
        if not opening:
            raise HTTPException(422, "请先设置期初数据，再分配筹建超支")
        previous = list(session.scalars(select(DividendEntry).where(
            DividendEntry.month_id == month.id,
            DividendEntry.entry_type == "preopening_coverage",
        )))
        before = [{"amount": str(row.amount), "remark": row.remark} for row in previous]
        session.query(DividendEntry).filter(
            DividendEntry.month_id == month.id,
            DividendEntry.entry_type == "preopening_coverage",
        ).delete(synchronize_session=False)
        if payload.preopening_coverage > 0:
            month.no_distribution = False
            session.add(DividendEntry(
                month_id=month.id, entry_type="preopening_coverage",
                shareholder_name="补充筹建超支", holding_ratio=0,
                amount=payload.preopening_coverage, remark=payload.preopening_coverage_remark,
            ))
        write_audit_log(
            session, actor=audit_actor(current_user), action="dividend_preopening_coverage.save",
            resource_type="dividend_month", resource_id=month.id,
            summary=f"保存{period}补充筹建超支：{payload.preopening_coverage}",
            metadata={"before": before, "amount": str(payload.preopening_coverage),
                      "remark": payload.preopening_coverage_remark},
        )
    if opening and any(key in changes for key in ("distribution", "preopening_coverage")):
        affected = session.scalar(select(DividendMonth).where(DividendMonth.store_id == store_id, DividendMonth.period > period, DividendMonth.locked.is_(True)))
        closed = session.scalar(select(Ledger).where(Ledger.store_id == store_id, Ledger.period >= period, Ledger.status == "closed"))
        if affected or closed:
            raise HTTPException(409, "受影响的后续月份已锁定或账期已封账，请先解锁")
        session.flush()
        from app.modules.dividend.coverage import validate_allocations
        validate_allocations(session, store_id)
    session.commit()
    return read_workspace(store_id, period, session, current_user)


@router.post("/months/{store_id}/{period}/lock", response_model=ApiEnvelope[DividendWorkspaceRead])
def lock_month(store_id: str, period: str, session: Session = Depends(get_session), current_user: User = Depends(require_admin)) -> ApiEnvelope[DividendWorkspaceRead]:
    store = ensure_store(session, store_id, current_user)
    ensure_month_mutable(session, store_id, period)
    month = month_row(session, store, period)
    month.locked = True
    month.locked_at = utc_now()
    month.locked_by = audit_actor(current_user)
    write_audit_log(session, actor=audit_actor(current_user), action="dividend_month.lock", resource_type="dividend_month", resource_id=month.id, summary=f"锁定分红月份：{period}")
    session.commit()
    return read_workspace(store_id, period, session, current_user)


@router.post("/months/{store_id}/{period}/unlock", response_model=ApiEnvelope[DividendWorkspaceRead])
def unlock_month(store_id: str, period: str, reason: str, session: Session = Depends(get_session), current_user: User = Depends(require_admin)) -> ApiEnvelope[DividendWorkspaceRead]:
    if not reason.strip():
        raise HTTPException(status_code=422, detail="解锁原因不能为空")
    store = ensure_store(session, store_id, current_user)
    valid_period(period)
    lock_dividend_store(session, store_id)
    month = month_row(session, store, period)
    month.locked = False
    write_audit_log(session, actor=audit_actor(current_user), action="dividend_month.unlock", resource_type="dividend_month", resource_id=month.id, summary=f"解锁分红月份：{period}", metadata={"reason": reason})
    session.commit()
    return read_workspace(store_id, period, session, current_user)
