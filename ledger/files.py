"""뱅크샐러드 CSV/TSV 읽기 및 가계부 내보내기."""

import csv
import hashlib
import io
import json
import re
from collections import Counter
from datetime import datetime, date

from .model import BUDGET, Row, REFUND, validate_kind

FIELDS = "date,counted_month,amount_krw,type,category,budget,description,memo,group_name,group_date,group_id".split(
    ","
)
COLUMNS = {
    "date": "날짜",
    "time": "시간",
    "raw_type": "타입",
    "major": "대분류",
    "minor": "소분류",
    "description": "내용",
    "amount_krw": "금액",
    "currency": "화폐",
    "method": "결제수단",
    "memo": "메모",
}


def decode(raw: bytes):
    for codec in ("utf-8-sig", "cp949"):
        try:
            return raw.decode(codec)
        except UnicodeDecodeError:
            continue
    raise ValueError("UTF-8 또는 CP949로 저장한 CSV를 선택해 주세요.")


def table(raw):
    text = decode(raw)
    first = text.lstrip().split("\n", 1)[0]
    delim = "\t" if "\t" in first else ","
    reader = csv.reader(io.StringIO(text.lstrip(), newline=""), delimiter=delim, strict=True)
    header = [h.strip() for h in next(reader, [])]
    if not header or len(set(header)) != len(header):
        raise ValueError("파일이 비었거나 열 이름이 중복됩니다.")
    return header, reader


def won(value):
    s = re.sub(r"[\s₩원]", "", value).replace("−", "-")
    if not re.fullmatch(r"[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.0+)?", s):
        raise ValueError("금액은 정수 원 단위여야 합니다.")
    number = int(s.split(".")[0].replace(",", ""))
    if not 0 < abs(number) <= 10**13:
        raise ValueError("금액이 0이거나 너무 큽니다.")
    return number


def identifier(parts, seen):
    key = hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[:24]
    seen[key] += 1
    return f"{key}-{seen[key]}"


def parse_bank(raw, mapping=None, signs="auto"):
    header, reader = table(raw)
    columns = COLUMNS | (mapping or {})
    for key in ["date", "description", "amount_krw"]:
        if columns[key] not in header:
            raise ValueError(f"'{COLUMNS[key]}' 열을 지정해 주세요.")
    chosen = [h for h in columns.values() if h in header]
    if len(chosen) != len(set(chosen)):
        raise ValueError("같은 열을 두 번 지정했습니다.")
    if signs not in ("auto", "signed", "absolute"):
        raise ValueError("금액 표기 방식을 선택해 주세요.")
    rows = []
    seen = Counter()
    for cells in reader:
        if not any(s.strip() for s in cells):
            continue
        try:
            if len(cells) != len(header):
                raise ValueError(
                    "열 수가 맞지 않습니다. 금액의 쉼표에 따옴표가 필요할 수 있습니다."
                )
            data = dict(zip(header, (s.strip() for s in cells)))
            fields = {k: data.get(columns[k], "") for k in COLUMNS}
            if fields.pop("currency").upper() not in ("", "KRW", "원", "₩", "대한민국 원"):
                raise ValueError("외화는 원화로 환산한 뒤 불러오세요.")
            day = fields["date"].replace(".", "-").replace("/", "-").rstrip("-")
            fields["date"] = datetime.strptime(day, "%Y-%m-%d").date().isoformat()
            if fields["time"]:
                clock = fields["time"]
                fmt = "%H:%M:%S" if clock.count(":") == 2 else "%H:%M"
                fields["time"] = datetime.strptime(clock, fmt).strftime("%H:%M:%S")
            fields["amount_krw"] = won(fields["amount_krw"])
            fields["description"] = fields["description"] or "(내용 없음)"
            rows.append(fields)
        except ValueError as exc:
            raise ValueError(f"{reader.line_num}행을 확인하세요. {exc}") from None
    if not rows:
        raise ValueError("거래 행이 없습니다.")
    # Signed exports can contain positive expense reversals. Don't negate them twice.
    signed = signs == "signed" or (
        signs == "auto"
        and any(r["raw_type"] in ("지출", "출금") and r["amount_krw"] < 0 for r in rows)
    )
    result = []
    for f in rows:
        typ = f["raw_type"]
        if not signed and typ in ("지출", "출금"):
            f["amount_krw"] = -abs(f["amount_krw"])
        if typ in ("환불", "취소", "환급", "결제취소"):
            f["amount_krw"] = abs(f["amount_krw"])
        key = [f[k] for k in ("date", "time", "description", "amount_krw", "method")]
        result.append(Row(identifier(key, seen), **f))
    return result


def parse_history(raw):
    """Read completed rows locally. The markdown doesn't include exact solo event dates."""
    text = decode(raw)
    start = text.find(",".join(FIELDS))
    if start < 0:
        raise ValueError("가계부 내보내기 파일의 열 이름을 확인하세요.")
    block = text[start:].split("\n" + chr(96) * 3, 1)[0]
    result = []
    seen = Counter()
    for data in csv.DictReader(io.StringIO(block, newline=""), strict=True):
        try:
            day = date.fromisoformat(data["date"]).isoformat()
            month = data["counted_month"]
            date.fromisoformat(month + "-01")
            amount = won(data["amount_krw"])
            kind = data["type"]
            if not data["category"] or None in data or any(v is None for v in data.values()):
                raise ValueError
            cat = validate_kind(kind, data["category"], amount, [data["category"]])
            if data["group_date"]:
                date.fromisoformat(data["group_date"])
            if bool(data["group_id"]) != bool(data["group_date"]) or (
                data["group_date"] and data["group_date"][:7] != month
            ):
                raise ValueError
            key = identifier([day, data["description"], amount], seen)
            result.append(
                Row(
                    "h" + key,
                    day,
                    amount,
                    data["description"],
                    data["memo"],
                    type=kind,
                    category=cat,
                    source="history",
                    custom_budget=data["budget"],
                    group_id=data["group_id"],
                    group_date=data["group_date"],
                    group_name=data["group_name"],
                    link="solo" if kind == REFUND and not data["group_id"] else "",
                    event_date=month + "-01" if month != day[:7] and not data["group_id"] else "",
                )
            )
        except (KeyError, ValueError, TypeError, AttributeError):
            raise ValueError(
                f"기존 가계부의 {len(result) + 1}번째 거래 형식을 확인하세요."
            ) from None
    if not result:
        raise ValueError("기존 가계부 내역이 비어 있습니다.")
    return result


def safe(value):
    if isinstance(value, str) and value.lstrip().startswith(
        ("=", "+", "-", "@", "＝", "＋", "－", "＠")
    ):
        return "'" + value
    return value


def export_csv(rows):
    buf = io.StringIO(newline="")
    writer = csv.writer(buf)
    writer.writerow(FIELDS)
    for r in rows:
        data = vars(r) | {
            "counted_month": r.counted_month,
            "budget": r.custom_budget or BUDGET.get(r.category, ""),
        }
        writer.writerow(safe(data[k]) for k in FIELDS)
    return buf.getvalue().encode("utf-8-sig")


def export_legacy(rows):
    months, groups = {}, {}
    for r in rows:
        item = dict(
            id=r.id,
            d=r.date,
            n=r.description,
            a=r.amount_krw,
            c=r.category,
            k="지출" if r.amount_krw < 0 else "수입" if r.type == "income" else "입금",
            m=r.memo,
            x=r.event_date,
        )
        if r.group_id:
            item["p"] = r.group_id
            groups[r.group_id] = {"n": r.group_name, "d": r.group_date}
        months.setdefault(r.date[:7], []).append(item)
    return {"months": months, "groups": groups}
