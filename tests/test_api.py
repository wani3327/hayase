import base64
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from ledger.api import app

EXAMPLE = (Path(__file__).resolve().parents[1] / "examples/synthetic.csv").read_bytes()


def upload(content=EXAMPLE, revision=0, mode="local"):
    return dict(content=base64.b64encode(content).decode(), revision=revision, mode=mode)


class ReviewAPI(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {"HAYASE_DIR": directory, "DEEPSEEK_API_KEY": ""}))
        self.c = self.enterContext(TestClient(app, headers={"X-Hayase": "1"}))

    def test_end_to_end(self):
        result = self.c.post("/api/personal/preview", json=upload()).json()
        self.assertEqual(result["count"], 12)
        self.assertEqual(self.c.get("/api/personal").json()["rows"], [])
        data = self.c.post("/api/personal/import", json=upload()).json()
        self.assertEqual(self.c.get("/api/personal/export/csv").status_code, 400)
        questions = [r for r in data["rows"] if not r["confirmed"]]
        self.assertEqual(len(questions), 4)
        for i, r in enumerate(questions):
            url = "/api/personal/answer/" + r["id"]
            if i < 2:
                options = self.c.get("/api/personal/options/" + r["id"]).json()
                self.assertEqual(options[0]["remaining"], 54000 - 18000 * i)
                body = {"type": "refund_or_settlement", "link": options[0]["id"]}
            elif i == 2:
                body = {"type": "expense", "category": "기타"}
            else:
                body = {"type": "excluded"}
            data = self.c.post(url, json=dict(body, revision=data["revision"])).json()
            refreshed = self.c.get("/api/personal").json()
            self.assertEqual(sum(not x["confirmed"] for x in refreshed["rows"]), 3 - i)
        self.assertEqual(self.c.post(url, json=dict(body, revision=1)).status_code, 409)
        groups = [r for r in data["rows"] if r["group_id"]]
        self.assertEqual(sum(r["net"] == 18000 for r in groups), 3)
        legacy = self.c.get("/api/personal/export/json").json()
        self.assertEqual(len(legacy["groups"]), 3)
        output = self.c.get("/api/personal/export/csv")
        self.assertTrue(output.content.startswith(b"\xef\xbb\xbf"))
        same = self.c.post("/api/personal/import", json=upload(revision=data["revision"])).json()
        self.assertEqual(same["rows"], data["rows"])

    def test_sample_isolated_and_history_import(self):
        self.assertEqual(len(self.c.post("/api/sample/start").json()["rows"]), 12)
        self.assertEqual(self.c.get("/api/personal").json()["rows"], [])
        header = "date,counted_month,amount_krw,type,category,budget,description,memo,group_name,group_date,group_id"
        history = (
            header + "\n2026-05-28,2026-05,-4500,expense,카페·간식,식비·카페,유리창 커피,,,,"
        ).encode()
        data = self.c.post("/api/personal/import", json=upload(history, mode="history")).json()
        self.assertEqual(len(data["rows"]), 1)
        self.assertTrue(data["rows"][0]["confirmed"])
        data = self.c.post("/api/personal/import", json=upload(revision=1)).json()
        self.assertEqual(len(data["rows"]), 12)
        self.assertEqual(
            self.c.post("/api/personal/import", json=upload(history, 2, "history")).status_code, 400
        )

    def test_fail_closed_missing_key_and_malformed_file(self):
        for payload in [upload(mode="deepseek"), upload(EXAMPLE + b"invalid\n")]:
            self.assertEqual(self.c.post("/api/personal/import", json=payload).status_code, 400)
        self.assertEqual(self.c.get("/api/personal").json()["revision"], 0)

    def test_reject_cross_site_writes_and_untrusted_host(self):
        self.assertEqual(
            self.c.get("/api/personal", headers={"Host": "bad.example"}).status_code, 400
        )
        del self.c.headers["X-Hayase"]
        self.assertEqual(self.c.post("/api/sample/start").status_code, 403)
