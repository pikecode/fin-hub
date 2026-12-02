"""Read-only proposals. Callers must filter permissions/occupancy and revalidate on confirm."""
from collections import Counter, defaultdict
from datetime import timedelta
from decimal import Decimal

RULES = {
    "抖音团购": ({1, 2}, False),
    "扫码收款": ({1}, False),
    "美团团购": ({3}, True),
    "美团点评买单": ({3}, True),
    "一键买单（尾款）": ({3}, True),
}


def propose(records, banks, channel, *, bank_ids=None, occupied_record_ids=(), occupied_bank_ids=()):
    """Exact cents and unique groups only; no arbitrary subset-sum or date fallback.

    bank_ids is an explicitly validated channel-specific bank selection. Without
    one, return no proposals rather than match unrelated platforms by amount alone.
    """
    if channel not in RULES:
        raise ValueError("仅支持配置的四类收入渠道")
    if bank_ids is None:
        return {"proposals": [], "ambiguous_bank_ids": [], "reason": "请先确认该渠道的银行流水范围"}
    offsets, combine = RULES[channel]
    occupied_records, occupied_banks = set(occupied_record_ids), set(occupied_bank_ids)
    available = [r for r in records if r.channel == channel and r.id not in occupied_records
                 and not r.is_bank_direct and Decimal(r.net_amount) > 0]
    by_store = defaultdict(list)
    for record in available:
        by_store[record.store_id].append(record)
    candidates = []
    for bank in sorted(banks, key=lambda b: b.id):
        if bank.id not in bank_ids or bank.id in occupied_banks or bank.direction != "income":
            continue
        if bank.is_archived or bank.special_type or bank.direct_posting_type or Decimal(bank.matched_amount or 0) != 0:
            continue
        amount = Decimal(bank.amount)
        if amount <= 0:
            continue
        rows = sorted(by_store[bank.store_id], key=lambda r: (r.revenue_date, r.id))
        day = bank.occurred_at.date()
        groups = [(r,) for r in rows if (day-r.revenue_date).days in offsets]
        if combine:
            # Adjacent calendar days only. Both dates must satisfy the hard <7-day window.
            for first in rows:
                for second in rows:
                    if second.revenue_date == first.revenue_date + timedelta(days=1) and (day-second.revenue_date).days in offsets and 0 <= (day-first.revenue_date).days < 7:
                        groups.append((first, second))
        for group in groups:
            if sum((Decimal(r.net_amount) for r in group), Decimal(0)) == amount:
                candidates.append({"bank_transaction_id": bank.id,
                    "revenue_record_ids": [r.id for r in group], "channel": channel,
                    "amount": f"{amount:.2f}", "revenue_dates": [r.revenue_date.isoformat() for r in group],
                    "bank_date": day.isoformat(), "reason": "实收金额相等，渠道日期规则吻合"})
    bank_counts = Counter(row["bank_transaction_id"] for row in candidates)
    record_counts = Counter(rid for row in candidates for rid in row["revenue_record_ids"])
    safe, ambiguous = [], set()
    for row in candidates:
        if bank_counts[row["bank_transaction_id"]] != 1 or any(record_counts[rid] != 1 for rid in row["revenue_record_ids"]):
            ambiguous.add(row["bank_transaction_id"])
        else:
            safe.append(row)
    return {"proposals": safe, "ambiguous_bank_ids": sorted(ambiguous), "reason": None}
