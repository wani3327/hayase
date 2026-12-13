"""Link credits to charges. A group has an effective date, never a shared category."""

import re
from collections import defaultdict
from datetime import date

from .classify import GENERIC, PERSON
from .model import EXPENSE, REFUND, category_map, validate_kind


def merchant(text):
    text = re.sub(r"결제취소|카드취소|부분취소|환불|취소|환급|캐시백|승인", "", text)
    return re.sub(r"[^a-z0-9가-힣]", "", text.lower())


def candidates(rows, credit, *, all_dates=False):
    """Rank individual charges but calculate remaining capacity across the group."""
    if credit.amount_krw <= 0:
        return []
    totals = defaultdict(int)
    for row in rows:
        if row.id != credit.id and row.group_id and row.confirmed:
            totals[row.group_id] -= row.amount_krw
    options = []
    name = merchant(credit.description)
    cashback = re.search(
        "환급|캐시백|캐쉬백|페이백", credit.description + credit.raw_type + credit.memo
    )
    split = re.search("정산|더치|나눠", credit.description + credit.memo)
    for charge in rows:
        if charge.type != EXPENSE or not charge.confirmed:
            continue
        days = (credit.day - charge.day).days
        # Same-day later charges can be selected manually, never auto-linked.
        in_order = 0 <= days <= 60 and not (
            days == 0 and charge.time and credit.time and charge.time > credit.time
        )
        if not all_dates and not in_order:
            continue
        original, value = -charge.amount_krw, credit.amount_krw
        remaining = totals[charge.group_id] if charge.group_id else original
        if value > remaining:
            continue
        store_hint = re.search("서점|식당|카페|마트|버스|영화", name)
        same = (
            len(name) >= 2
            and name == merchant(charge.description)
            and charge.description not in GENERIC
            and (not PERSON.fullmatch(name) or bool(store_hint))
        )
        full = value == original
        common = charge.category == credit.category
        rate = None
        if cashback and days <= 30:
            rates = []
            if re.search("국군복지|PX", charge.description, re.I):
                rates = [30, 20]
            elif re.search("시외|고속버스", charge.description):
                rates = [20]
            rate = next((p for p in rates if original * p == value * 100), None)
        window = (
            3
            if charge.category in ("식비", "카페·간식", "교통")
            else 60
            if charge.category.startswith("여행")
            else 30
        )
        if not all_dates and not (full or same or rate or days <= window):
            continue
        fraction = next((n for n in range(2, 9) if value * n == original), None)
        evidence = []
        if same:
            evidence.append("가맹점 일치")
        if full:
            evidence.append("전액 일치")
        if rate:
            evidence.append(f"카드 혜택 {rate}%")
        if fraction:
            evidence.append(f"{fraction}인 균등 분할")
        if common:
            evidence.append("같은 분류")
        evidence.append(
            f"{days}일 전" if days > 0 else ("같은 날" if days == 0 else f"{-days}일 후")
        )
        score = (
            100 * same
            + 90 * bool(rate)
            + 30 * common
            + 25 * full
            + (50 if split else 15) * bool(fraction)
            - abs(days)
        )
        options.append(
            dict(
                id=charge.id,
                score=score,
                remaining=remaining,
                strong=bool((same and full or rate) and not split and in_order),
                reason=" · ".join(evidence),
            )
        )
    return sorted(options, key=lambda o: -o["score"])


def attach(credit, charge):
    if not charge.group_id:
        charge.group_id = "g" + charge.id
        charge.group_name = charge.description
        charge.group_date = charge.event_date or charge.date
    credit.group_id, credit.group_name = charge.group_id, charge.group_name
    credit.group_date = charge.group_date
    credit.link = charge.id


def reconcile(rows, fresh):
    index = {r.id: r for r in rows}
    for credit in sorted(fresh, key=lambda r: (r.date, r.time)):
        if credit.type != REFUND or credit.link or credit.group_id:
            continue
        matches = [c for c in candidates(rows, credit) if c["strong"]]
        if len(matches) == 1 and not credit.question:
            choice = matches[0]
            charge = index[choice["id"]]
            # A generic cashback placeholder can take the original budget.
            if not credit.category or credit.category in ("카드 환급", charge.category):
                credit.category = charge.category
                credit.custom_budget = charge.custom_budget
                attach(credit, charge)
                credit.reason = choice["reason"]
                continue
        credit.question = credit.question or (
            "조건이 같은 결제가 여러 건입니다. 어떤 결제와 묶을까요?"
            if len(matches) > 1
            else "어떤 결제에서 돌려받았나요? 원결제가 없으면 단독으로 남겨 주세요."
        )


def decide(rows, row_id, kind, category, link="", event_date=""):
    index = {r.id: r for r in rows}
    row = index.get(row_id)
    if not row:
        raise ValueError("거래를 찾지 못했습니다.")
    categories = category_map(rows)
    if event_date:
        event_date = date.fromisoformat(event_date).isoformat()
    if kind != REFUND and link:
        raise ValueError("환불·정산만 결제에 연결할 수 있습니다.")
    if row.group_id and row.type == EXPENSE and kind != EXPENSE:
        raise ValueError("먼저 연결된 환불·정산을 해제하세요.")
    target = None
    if kind == REFUND:
        if not link:
            raise ValueError("원결제 또는 단독 기록을 선택하세요.")
        if link != "solo":
            if not any(o["id"] == link for o in candidates(rows, row, all_dates=True)):
                raise ValueError("확정된 지출과 남은 결제 금액을 확인하세요.")
            target = index[link]
            category = category or target.category
    cat = validate_kind(kind, category, row.amount_krw, categories)
    same_group = bool(target and row.group_id and target.group_id == row.group_id)
    if row.group_id and row.type == REFUND and not same_group:
        others = [r for r in rows if r.group_id == row.group_id and r.id != row.id]
        if len(others) == 1:
            others[0].group_id = others[0].group_date = others[0].group_name = ""
        row.group_id = row.group_date = row.group_name = ""
    if row.type == EXPENSE and row.group_id and event_date != row.event_date:
        for member in rows:
            if member.group_id == row.group_id:
                member.group_date = event_date or row.date
    row.type, row.category, row.link, row.event_date = kind, cat, link, event_date
    row.source, row.reason, row.question = "user", "직접 확인", ""
    row.custom_budget = categories.get(cat, "")
    if target:
        attach(row, target)
