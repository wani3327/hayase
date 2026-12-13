import base64
import csv
import json
import os
from collections import Counter, defaultdict
from pathlib import Path
from typing import Literal

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import classify, files, store
from .grouping import candidates, decide, reconcile
from .model import Kind, category_map

ROOT = Path(__file__).resolve().parents[1]
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])
Book = Literal["personal", "sample"]


@app.middleware("http")
async def local_only(request: Request, call_next):
    if request.method == "POST" and request.headers.get("X-Hayase") != "1":
        return Response(status_code=403)
    result = await call_next(request)
    result.headers.update(
        {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
        }
    )
    return result


@app.exception_handler(ValueError)
def invalid(_, exc):
    return JSONResponse({"detail": str(exc)}, status_code=400)


@app.exception_handler(csv.Error)
def malformed(_, exc):
    return JSONResponse({"detail": "CSV 따옴표와 열 구분을 확인하세요."}, status_code=400)


@app.exception_handler(store.Conflict)
def changed(_, exc):
    return JSONResponse(
        {"detail": "다른 창에서 가계부를 변경했습니다. 새로고침 후 다시 시도하세요."},
        status_code=409,
    )


class Upload(BaseModel):
    content: str = Field(max_length=7_000_000)
    mapping: dict[str, str] = Field(default_factory=dict)
    signs: Literal["auto", "signed", "absolute"] = "auto"
    mode: Literal["local", "deepseek", "history"] = "local"
    revision: int = 0

    def raw(self):
        return base64.b64decode(self.content, validate=True)


class Answer(BaseModel):
    revision: int
    type: Kind
    category: str = ""
    link: str = ""
    event_date: str = ""


def fresh_rows(rows, incoming):
    ids = {r.id for r in rows}

    # Markdown has no time/payment method. Match by multiplicity against that baseline.
    def coarse(r):
        return r.date, r.description, r.amount_krw

    baseline = Counter(coarse(r) for r in rows if r.id.startswith("h"))
    result = []
    for r in incoming:
        if r.id in ids:
            continue
        if baseline[coarse(r)]:
            baseline[coarse(r)] -= 1
        else:
            result.append(r)
    return result


def snapshot(rev, rows, notice=""):
    groups = defaultdict(int)
    for r in rows:
        if r.confirmed and r.group_id:
            groups[r.group_id] -= r.amount_krw
    return dict(
        revision=rev,
        notice=notice,
        categories=category_map(rows),
        columns=files.COLUMNS,
        has_key=bool(os.getenv("DEEPSEEK_API_KEY")),
        model=classify.MODEL,
        rows=[
            vars(r)
            | dict(confirmed=r.confirmed, counted_month=r.counted_month, net=groups.get(r.group_id))
            for r in rows
        ],
    )


@app.get("/api/{book}")
def state(book: Book):
    return snapshot(*store.load(book))


@app.post("/api/personal/preview")
def preview(upload: Upload):
    raw = upload.raw()
    if upload.mode == "history":
        rows = files.parse_history(raw)
        return {"header": [], "count": len(rows), "example": rows[:3]}
    header, _ = files.table(raw)
    try:
        parsed = files.parse_bank(raw, upload.mapping, upload.signs)
    except (ValueError, csv.Error) as exc:
        return {"header": header, "error": str(exc)}
    return {"header": header, "count": len(parsed), "example": parsed[:3]}


@app.post("/api/personal/import")
def import_file(upload: Upload):
    rev, rows = store.load("personal")
    if rev != upload.revision:
        raise store.Conflict
    if upload.mode == "history":
        if rows:
            raise ValueError("기존 가계부는 빈 가계부에서 먼저 불러와 주세요.")
        rows = files.parse_history(upload.raw())
        notice = f"기존 가계부 {len(rows)}건을 불러왔습니다."
    else:
        incoming = files.parse_bank(upload.raw(), upload.mapping, upload.signs)
        new = fresh_rows(rows, incoming)
        if not new:
            return snapshot(rev, rows, "이미 불러온 거래입니다.")
        failed = 0
        if upload.mode == "deepseek":
            with httpx.Client() as client:
                failed = classify.deepseek(new, client)
        else:
            classify.local(new)
        rows.extend(new)
        reconcile(rows, new)
        notice = f"새 거래 {len(new)}건 · 중복 {len(incoming) - len(new)}건"
        if failed:
            notice += f" · AI 요청 실패 {failed}건은 직접 확인해 주세요."
    return snapshot(store.save("personal", rev, rows), rows, notice)


@app.post("/api/sample/start")
def sample():
    rev, rows = store.load("sample")
    if not rows:
        rows = files.parse_bank((ROOT / "examples/synthetic.csv").read_bytes())
        classify.local(rows)
        reconcile(rows, rows)
        rev = store.save("sample", rev, rows)
    return snapshot(rev, rows)


@app.get("/api/{book}/options/{row_id}")
def options(book: Book, row_id: str, more: bool = False):
    _, rows = store.load(book)
    credit = next((r for r in rows if r.id == row_id), None)
    if not credit:
        raise ValueError("거래를 찾지 못했습니다.")
    return candidates(rows, credit, all_dates=more)


@app.post("/api/{book}/answer/{row_id}")
def answer(book: Book, row_id: str, data: Answer):
    rev, rows = store.load(book)
    if data.revision != rev:
        raise store.Conflict
    decide(rows, row_id, data.type, data.category, data.link, data.event_date)
    return snapshot(store.save(book, rev, rows), rows, "저장했습니다.")


@app.get("/api/{book}/export/{format}")
def export(book: Book, format: Literal["csv", "json"]):
    _, rows = store.load(book)
    if not rows or any(not r.confirmed for r in rows):
        raise ValueError("확인할 거래를 모두 처리한 뒤 내보내세요.")
    rows.sort(key=lambda r: (r.date, r.time))
    payload = (
        files.export_csv(rows)
        if format == "csv"
        else json.dumps(files.export_legacy(rows), ensure_ascii=False, indent=2).encode()
    )
    return Response(
        payload,
        media_type="text/csv" if format == "csv" else "application/json",
        headers={"Content-Disposition": f'attachment; filename="hayase-{book}.{format}"'},
    )


app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")
