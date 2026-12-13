"""원본 금액과 사용자 판단을 별도로 보관한다."""

from dataclasses import dataclass
from datetime import date
from typing import Literal

BUDGETS = {
    "식비·카페": ["식비", "카페·간식"],
    "생활": ["노래방"],
    "게임·구독": ["게임", "유튜브 멤버십", "스포티파이", "IT·클라우드"],
    "굿즈·동인": ["굿즈", "온라인 동인·후원"],
    "공연·원정": ["라이브 공연", "여행"],
    "기타": [
        "교육",
        "기타",
        "기타 문화",
        "도서",
        "여행-기타(국내)",
        "영화",
        "온라인쇼핑(미확인)",
        "의료",
        "카드 환급",
        "통신",
        "패션",
    ],
    "통제불가 필수비용": ["교통", "생활(PX·편의점)", "미용"],
}
BUDGET = {c: b for b, cats in BUDGETS.items() for c in cats}
EXPENSE = "expense"
REFUND = "refund_or_settlement"
INCOME = "income"
EXCLUDED = "excluded"
Kind = Literal["expense", "refund_or_settlement", "income", "excluded"]
SPECIAL = {INCOME: "수입", EXCLUDED: "제외"}


@dataclass
class Row:
    id: str
    date: str
    amount_krw: int
    description: str
    memo: str = ""
    time: str = ""
    custom_budget: str = ""
    raw_type: str = ""
    major: str = ""
    minor: str = ""
    method: str = ""
    type: str = ""
    category: str = ""
    event_date: str = ""
    group_id: str = ""
    group_name: str = ""
    group_date: str = ""
    source: str = "local"
    question: str = ""
    reason: str = ""
    confidence: float = 0
    # An empty string needs a decision. "solo" means intentionally ungrouped.
    link: str = ""

    @property
    def counted_month(self):
        return (self.group_date or self.event_date or self.date)[:7]

    @property
    def confirmed(self):
        return bool(
            self.type
            and self.category
            and not self.question
            and (self.type != REFUND or self.link or self.group_id)
        )

    @property
    def day(self):
        return date.fromisoformat(self.date)


def validate_kind(kind, category, amount, categories=BUDGET):
    if kind not in (EXPENSE, REFUND, INCOME, EXCLUDED):
        raise ValueError("거래 종류를 선택해 주세요.")
    if (kind == EXPENSE and amount >= 0) or (kind in (REFUND, INCOME) and amount <= 0):
        raise ValueError("금액 부호와 거래 종류가 맞지 않습니다.")
    if kind in SPECIAL:
        return SPECIAL[kind]
    if category not in categories:
        raise ValueError("가계부 분류를 선택해 주세요.")
    return category


def category_map(rows):
    return BUDGET | {r.category: r.custom_budget for r in rows if r.custom_budget and r.category}
