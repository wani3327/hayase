import csv
import io
import json
import os
import unittest
from unittest.mock import patch

import httpx

from ledger import classify, files
from ledger.grouping import candidates, decide, reconcile
from ledger.model import EXPENSE, REFUND, INCOME, EXCLUDED, Row


def expense(key="a", name="바다 식당", day="2026-02-27", amount=-30000):
    return Row(key, day, amount, name, type=EXPENSE, category="식비")


def credit(key="b", name="정산", amount=10000, day="2026-03-01"):
    return Row(key, day, amount, name, type=REFUND)


class Parsing(unittest.TestCase):
    def test_banksalad_quoted_and_identical_charges(self):
        header = ",".join(files.COLUMNS.values())
        line = '2026.1.5,08:12,지출,식비,외식,"피자, 파스타","12,300",원,카드,"점심\n두 명"'
        body = (header + "\n" + line + "\n" + line).encode("utf-8-sig")
        a, b = files.parse_bank(body)
        self.assertEqual((a.time, a.amount_krw, a.memo), ("08:12:00", -12300, "점심\n두 명"))
        self.assertNotEqual(a.id, b.id)
        self.assertEqual(files.parse_bank(body)[1].id, b.id)

    def test_tsv_cp949_signed_reversal(self):
        raw = "날짜\t내용\t타입\t금액\n2026/1/2\t식당\t지출\t-3500\n2026/1/3\t식당\t지출\t3500".encode(
            "cp949"
        )
        self.assertEqual([r.amount_krw for r in files.parse_bank(raw)], [-3500, 3500])
        self.assertEqual(files.parse_bank(raw, signs="absolute")[1].amount_krw, -3500)

    def test_mapped_headers_and_explicit_sign(self):
        raw = "날짜,거래처,가격,타입\n2026-03-02,상점,9000,지출".encode()
        row = files.parse_bank(raw, {"description": "거래처", "amount_krw": "가격"}, "signed")[0]
        self.assertEqual(row.amount_krw, 9000)

    def test_reject_invalid_file_in_full(self):
        for bad in [
            "2026-03-32,가게,100,KRW",
            "2026-03-02,가게,1.99,USD",
            "2026-03-02,가게,1,USD",
            "2026-03-02,가게,0,KRW",
            "2026-03-02,가게,40,000,KRW",
        ]:
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "3행"):
                files.parse_bank(("날짜,내용,금액,화폐\n2026-03-02,가게,200,KRW\n" + bad).encode())

    def test_history_roundtrip_and_legacy(self):
        r = expense()
        r.event_date = "2026-04-25"
        r.category = "여행-예시"
        r.custom_budget = "여행비"
        s = credit()
        rows = [r, s]
        decide(rows, s.id, REFUND, "교통", r.id)
        csv_data = files.export_csv(rows)
        md = b"## Entries\n" + files.decode(csv_data).encode()
        recovered = files.parse_history(md)
        self.assertEqual(files.export_csv(recovered), csv_data)
        legacy = files.export_legacy(recovered)
        child = legacy["months"]["2026-03"][0]
        self.assertEqual(child["c"], "교통")
        self.assertEqual(legacy["groups"][child["p"]]["d"], r.event_date)

    def test_formula_escaped_but_money_stays_numeric(self):
        r = expense(name="=A1")
        data = next(csv.DictReader(io.StringIO(files.decode(files.export_csv([r])))))
        self.assertEqual((data["description"], data["amount_krw"]), ("'=A1", "-30000"))


class Matching(unittest.TestCase):
    def test_full_cancel_across_month(self):
        a, b = expense(), credit(name="바다 식당 결제취소", amount=30000)
        reconcile([a, b], [b])
        self.assertTrue(a.group_id and b.confirmed)
        self.assertEqual((b.group_id, b.counted_month, b.category), (a.group_id, "2026-02", "식비"))

    def test_cashback_for_px_and_bus(self):
        for name, ratio in [("PX 매장", 30), ("시외버스", 20)]:
            a, b = expense(name=name), credit(name="체크카드 환급", amount=300 * ratio)
            a.category = "교통"
            b.category = "카드 환급"
            reconcile([a, b], [b])
            self.assertTrue(b.confirmed)
            self.assertEqual(b.category, a.category)

    def test_non_unique_cancel_asks_instead_of_guessing(self):
        a, c = expense(), expense(key="c")
        b = credit(name="바다 식당 취소", amount=30000)
        reconcile([a, c, b], [b])
        self.assertFalse(b.confirmed)
        self.assertTrue(b.question)
        self.assertFalse(b.group_id)

    def test_split_and_capacity_across_reassignments(self):
        a, b, c, d = expense(), credit(), credit("c"), credit("d", amount=10001)
        rows = [a, b, c, d]
        reconcile(rows, rows)
        self.assertFalse(b.confirmed)
        self.assertIn("3인", candidates(rows, b)[0]["reason"])
        decide(rows, b.id, REFUND, "", a.id)
        decide(rows, c.id, REFUND, "카페·간식", a.id)
        self.assertEqual(a.group_id, b.group_id)
        self.assertEqual(b.group_id, c.group_id)
        self.assertNotEqual(b.category, c.category)
        with self.assertRaises(ValueError):
            decide(rows, d.id, REFUND, "", a.id)
        decide(rows, b.id, INCOME, "")
        self.assertFalse(b.group_id)
        self.assertTrue(c.group_id)
        decide(rows, c.id, REFUND, "식비", "solo")
        self.assertTrue(c.confirmed)
        self.assertFalse(a.group_id)

    def test_never_link_to_unconfirmed_expense_or_future_automatically(self):
        a, b = expense(day="2026-03-03"), credit(name="바다 식당 취소", amount=30000)
        self.assertFalse(candidates([a, b], b))
        a.question = "확인"
        with self.assertRaises(ValueError):
            decide([a, b], b.id, REFUND, "식비", a.id)

    def test_auto_matching_requires_chronological_order(self):
        a, b = expense(), credit(name="바다 식당 취소", day="2026-02-27", amount=30000)
        a.time, b.time = "15:00:00", "14:00:00"
        reconcile([a, b], [b])
        self.assertFalse(b.confirmed)
        self.assertFalse(candidates([a, b], b, all_dates=True)[0]["strong"])

    def test_group_event_date_change_and_exclusion(self):
        a, b = expense(), credit()
        decide([a, b], b.id, REFUND, "", a.id)
        decide([a, b], a.id, EXPENSE, "교통", event_date="2026-06-15")
        self.assertEqual(b.counted_month, "2026-06")
        with self.assertRaises(ValueError):
            decide([a, b], a.id, EXCLUDED, "")
        with self.assertRaises(ValueError):
            decide([a, b], b.id, EXPENSE, "기타")


class Classifier(unittest.TestCase):
    def prediction(self, **change):
        return (
            dict(id=0, type=EXPENSE, category="식비", confidence=0.96, question="", reason="외식")
            | change
        )

    def test_context_is_not_mistaken_for_a_person(self):
        row = Row("a", "2026-04-01", -4500, "이름표", raw_type="지출", major="식비", minor="외식")
        prompt = classify.request_body([row])["messages"][1]["content"]
        record = json.loads(prompt)["rows"][0]
        self.assertEqual(
            (record["type"], record["major"], record["minor"]), ("지출", "식비", "외식")
        )
        self.assertEqual(record["store"], "[개인명 추정]")

    def test_output_validation(self):
        base = self.prediction()
        for results in [
            [],
            [base, base],
            [self.prediction(category="알 수 없음")],
            [self.prediction(type=INCOME)],
            [self.prediction(confidence=0.5)],
            [self.prediction(question="외식인가요?")],
            [self.prediction(amount=123)],
            [self.prediction(id=44)],
        ]:
            with self.subTest(results=results):
                r = Row("r", "2026-04-01", -3900, "가상 식당")
                classify.apply_batch([r], results)
                self.assertFalse(r.confirmed)
                self.assertEqual(r.amount_krw, -3900)
                self.assertTrue(r.question)

    @patch.dict(os.environ, {"DEEPSEEK_API_KEY": "fake-unit-test"})
    def test_api_minimization_and_batching(self):
        calls = []

        def handler(request):
            self.assertEqual(str(request.url), classify.URL)
            self.assertEqual(request.headers["Authorization"], "Bearer fake-unit-test")
            data = json.loads(request.content)
            self.assertEqual(data["response_format"]["type"], "json_object")
            body = data["messages"][1]["content"]
            for private in ["이름표", "010-1234-5678", "개인메모", "비밀카드", "2026-04"]:
                self.assertNotIn(private, body)
            records = json.loads(body)["rows"]
            calls.append(len(records))
            result = {"rows": [self.prediction(id=r["id"]) for r in reversed(records)]}
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {"finish_reason": "stop", "message": {"content": json.dumps(result)}}
                    ]
                },
            )

        rows = [
            Row(
                str(i),
                "2026-04-11",
                -4500,
                "바다 식당 010-1234-5678",
                memo="개인메모",
                method="비밀카드",
            )
            for i in range(21)
        ]
        rows[0].description = "이름표"
        with httpx.Client(transport=httpx.MockTransport(handler)) as client:
            self.assertEqual(classify.deepseek(rows, client), 0)
        self.assertEqual(calls, [20, 1])
        self.assertFalse(rows[0].confirmed)
        self.assertTrue(all(r.confirmed and r.category == "식비" for r in rows[1:]))

    @patch.dict(os.environ, {"DEEPSEEK_API_KEY": "test-only"})
    def test_api_failure_leaves_questions(self):
        for response in [httpx.Response(429), httpx.Response(200, json={"choices": []})]:
            row = Row("x", "2026-04-01", -3500, "카페")
            with httpx.Client(transport=httpx.MockTransport(lambda req: response)) as client:
                self.assertEqual(classify.deepseek([row], client), 1)
            self.assertFalse(row.confirmed)
            self.assertIn("실패", row.question)
