"""Read-only proposals. Callers must filter permissions/occupancy and revalidate on confirm."""
from collections import Counter, defaultdict
from datetime import timedelta
from decimal import Decimal
import re
import unicodedata

RULES = {
    "抖音团购": ({1, 2}, False),
    "扫码收款": ({1}, False),
    "美团团购": ({3}, True),
    "美团点评买单": ({3}, True),
    "一键买单（尾款）": ({3}, True),
}

CHANNEL_FAMILIES = {
    "抖音团购": "douyin", "扫码收款": "scan", "美团团购": "meituan_group",
    "美团点评买单": "meituan_tail", "一键买单（尾款）": "meituan_tail",
}


def normalized(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", value or "")).lower()


def channel_signature(bank):
    # Dates/merchant numbers vary, but account, counterparty and descriptive words
    # must remain the same. Generic payment-company names alone are not evidence.
    return (bank.store_id, normalized(bank.counterparty_name),
        normalized(bank.counterparty_account), re.sub(r"\d+", "#", normalized(bank.summary)))


def channel_evidence(banks, history):
    learned = defaultdict(set)
    for bank, channel in history:
        learned[channel_signature(bank)].add(CHANNEL_FAMILIES.get(channel, "other:" + channel))
    result = {}
    markers = {
        "douyin": ("抖音", "所见所得"),
        "scan": ("扫码", "微信收款", "支付宝收款", "收钱吧"),
        "meituan_group": ("美团团购",),
        "meituan_tail": ("美团买单", "点评买单", "一键买单"),
    }
    for bank in banks:
        signature = channel_signature(bank)
        text = normalized(bank.counterparty_name) + " " + normalized(bank.summary)
        hints = {family for family, words in markers.items() if any(word in text for word in words)}
        prior = learned.get(signature, set())
        evidence = hints | prior
        if len(evidence) == 1 and (hints or any(signature[1:])):
            family = next(iter(evidence))
            if family in CHANNEL_FAMILIES.values():
                result[bank.id] = (family, "渠道摘要识别" if hints else "同店已确认流水特征一致")
    return result


def propose(records, banks, channel, *, bank_ids=None, occupied_record_ids=(), occupied_bank_ids=()):
    """Exact cents and unique groups only; no arbitrary subset-sum or date fallback.

    bank_ids is a server-classified channel scope (or legacy finance selection).
    Without a validated scope, do not infer platform identity by amount alone.
    """
    if channel not in RULES:
        raise ValueError("仅支持配置的四类收入渠道")
    if bank_ids is None:
        return {"proposals": [], "ambiguous_bank_ids": [], "reason": "请先确认该渠道的银行流水范围"}
    offsets, combine = RULES[channel]
    occupied_records, occupied_banks = set(occupied_record_ids), set(occupied_bank_ids)
    available = [r for r in records if r.channel == channel and r.id not in occupied_records
                 and not r.is_bank_direct and Decimal(r.net_amount) > 0]
    by_day = defaultdict(lambda: defaultdict(list))
    for record in available:
        by_day[(record.store_id, record.revenue_date)][Decimal(record.net_amount)].append(record)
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
        count, chosen, involved = 0, None, set()
        for offset in sorted(offsets):
            singles = by_day.get((bank.store_id, day - timedelta(days=offset)), {}).get(amount, [])
            if singles:
                count += len(singles); chosen = (singles[0],)
                involved.update(r.id for r in singles)
            if combine and 0 <= offset + 1 < 7:
                first = by_day.get((bank.store_id, day - timedelta(days=offset + 1)), {})
                second = by_day.get((bank.store_id, day - timedelta(days=offset)), {})
                for value, left in first.items():
                    right = second.get(amount - value, [])
                    if right:
                        count += len(left) * len(right); chosen = (left[0], right[0])
                        involved.update(r.id for r in left)
                        involved.update(r.id for r in right)
        record_counts.update(involved)
        if count > 1:
            ambiguous.add(bank.id)
        elif count == 1:
            candidates.append({"bank_transaction_id": bank.id,
                "revenue_record_ids": [r.id for r in chosen], "channel": channel,
                "amount": f"{amount:.2f}", "revenue_dates": [r.revenue_date.isoformat() for r in chosen],
                "bank_date": day.isoformat(), "reason": "实收金额相等，渠道日期规则吻合"})
    safe = []
    for row in candidates:
        if any(record_counts[rid] != 1 for rid in row["revenue_record_ids"]):
            ambiguous.add(row["bank_transaction_id"])
        else:
            safe.append(row)
    return {"proposals": safe, "ambiguous_bank_ids": sorted(ambiguous), "reason": None}
