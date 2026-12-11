"""Read-only proposals. Callers must filter permissions/occupancy and revalidate on confirm."""
from collections import Counter, defaultdict
from datetime import timedelta
from decimal import Decimal

# All channels share the user-confirmed 1..6 day arrival window.
RULES = {
    "抖音团购": (set(range(1, 7)), False),
    "扫码收款": (set(range(1, 7)), False),
    "美团团购": (set(range(1, 7)), True),
    "美团点评买单": (set(range(1, 7)), True),
    "一键买单（尾款）": (set(range(1, 7)), True),
}
MAX_SETTLEMENT_DAYS = 15


def recommend(records, banks, channel, *, occupied_record_ids=(), occupied_bank_ids=(), offsets_by_channel=None):
    """Recommend independent, unique amount/date groups across channels."""
    all_rows, conflicts = [], set()
    selected_conflicts = set()
    for candidate_channel in RULES:
        eligible = {bank.id for bank in banks}
        found = propose(records, banks, candidate_channel, bank_ids=eligible,
            occupied_record_ids=occupied_record_ids, occupied_bank_ids=occupied_bank_ids,
            settlement_offsets=(offsets_by_channel or {}).get(candidate_channel))
        all_rows.extend(found['proposals']); conflicts.update(found['ambiguous_bank_ids'])
        if candidate_channel == channel:
            selected_conflicts.update(found['ambiguous_bank_ids'])
    counts = Counter(p['bank_transaction_id'] for p in all_rows)
    conflicts.update(bid for bid, count in counts.items() if count > 1)
    selected = [p for p in all_rows if p['channel'] == channel]
    selected_conflicts.update(p['bank_transaction_id'] for p in selected if p['bank_transaction_id'] in conflicts)
    return {'proposals': [p for p in selected if p['bank_transaction_id'] not in conflicts],
        'ambiguous_bank_ids': sorted(selected_conflicts), 'reason': None}


def propose(records, banks, channel, *, bank_ids=None, occupied_record_ids=(), occupied_bank_ids=(), settlement_offsets=None):
    """Exact cents and unique groups only; no arbitrary subset-sum or date fallback.

    Counterparty identities are display metadata, never matching conditions.
    The caller checks permissions and provides the store/date scope.
    """
    if channel not in RULES:
        raise ValueError("仅支持配置的四类收入渠道")
    if bank_ids is None:
        bank_ids = {bank.id for bank in banks}
    offsets, combine = RULES[channel]
    offsets = set(settlement_offsets) if settlement_offsets else offsets
    if any(not 0 < offset < 7 for offset in offsets):
        raise ValueError('到账间隔须为最后营业日后1至6天')
    occupied_records, occupied_banks = set(occupied_record_ids), set(occupied_bank_ids)
    available = [r for r in records if r.channel == channel and r.id not in occupied_records
                 and not r.is_bank_direct and Decimal(r.net_amount) >= 0]
    by_day = defaultdict(list)
    for record in available:
        by_day[(record.store_id, record.revenue_date)].append(record)
    candidates, ambiguous, record_counts = [], set(), Counter()
    for bank in sorted(banks, key=lambda b: b.id):
        if bank.id not in bank_ids or bank.id in occupied_banks or bank.direction != "income":
            continue
        if bank.is_archived or bank.special_type or bank.direct_posting_type or Decimal(bank.matched_amount or 0) != 0:
            continue
        if getattr(bank, "payment_status", "paid") != "paid":
            continue
        amount = Decimal(bank.amount)
        if amount <= 0:
            continue
        day = bank.occurred_at.date()
        count, chosen, involved, seen = 0, None, set(), set()
        for offset in sorted(offsets):
            end = day - timedelta(days=offset)
            low, high, duplicate = Decimal(0), Decimal(0), False
            sequence, possible_ids = [], set()
            for length in range(1, (MAX_SETTLEMENT_DAYS if combine else 1) + 1):
                rows = by_day.get((bank.store_id, end - timedelta(days=length - 1)), [])
                if not rows:
                    break  # Missing or already-occupied dates are never assumed to be zero.
                values = [Decimal(r.net_amount) for r in rows]
                low += min(values); high += max(values); duplicate |= len(rows) != 1
                possible_ids.update(r.id for r in rows); sequence.append(rows[0])
                if low > amount:
                    break
                if duplicate:
                    # Duplicate daily data is a source anomaly, not permission to
                    # pick arbitrary subsets. Conservatively send feasible ranges to review.
                    if low <= amount <= high:
                        count += 2; involved.update(possible_ids)
                elif low == amount and values[0] > 0:
                    # Ignore equivalent boundaries created by leading zero days.
                    group = tuple(reversed(sequence))
                    cash_ids = tuple(r.id for r in group if Decimal(r.net_amount) > 0)
                    if cash_ids not in seen:
                        seen.add(cash_ids); count += 1; chosen = group
                    involved.update(possible_ids)
        record_counts.update(involved)
        if count > 1:
            ambiguous.add(bank.id)
        elif count == 1:
            candidates.append({"bank_transaction_id": bank.id,
                "revenue_record_ids": [r.id for r in chosen], "channel": channel,
                "amount": f"{amount:.2f}", "revenue_dates": [r.revenue_date.isoformat() for r in chosen],
                "revenue_total": f"{sum((Decimal(r.net_amount) for r in chosen), Decimal(0)):.2f}",
                "revenue_details": [{"id": r.id, "revenue_date": r.revenue_date.isoformat(),
                    "net_amount": f"{Decimal(r.net_amount):.2f}"} for r in chosen],
                "bank_date": day.isoformat(), "reason": f"实收金额相等，连续{len(chosen)}天结算，最后营业日后{(day - chosen[-1].revenue_date).days}天到账"})
    safe = []
    for row in candidates:
        if any(record_counts[rid] != 1 for rid in row["revenue_record_ids"]):
            ambiguous.add(row["bank_transaction_id"])
        else:
            safe.append(row)
    return {"proposals": safe, "ambiguous_bank_ids": sorted(ambiguous), "reason": None}
