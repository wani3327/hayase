import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { handle } from "../src/server/api";
import { load, save } from "../src/server/store";
import type { Snapshot } from "../src/ledger/model";

const example = readFileSync("examples/synthetic.csv");
function upload(raw = example, revision = 0, mode = "local") {
  return { content: raw.toString("base64"), mode, revision };
}
function request(path: string, body?: object, headers: Record<string, string> = {}) {
  const req = new Request("http://localhost:8734/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { Host: "localhost:8734", "Content-Type": "application/json", "X-Hayase": "1", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return handle(req, path.split("?")[0].split("/"));
}
async function json(path: string, body?: object) {
  const response = await request(path, body);
  expect(response.status).toBe(200);
  return response.json();
}

describe("Hayase API and SQLite", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hayase-test-"));
    vi.stubEnv("HAYASE_DIR", dir);
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    vi.stubEnv("HAYASE_HOST", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("previews, reviews, persists decisions, exports and deduplicates", async () => {
    const preview = await json("personal/preview", upload());
    expect(preview.count).toBe(12);
    expect((await json("personal")).rows).toHaveLength(0);
    let data: Snapshot = await json("personal/import", upload());
    expect((await request("personal/export/csv")).status).toBe(400);
    const questions = data.rows.filter((r) => !r.confirmed);
    expect(questions).toHaveLength(4);
    for (const [i, row] of questions.entries()) {
      let answer: object;
      if (i < 2) {
        const options = await json("personal/options/" + row.id);
        expect(options[0].remaining).toBe(54000 - 18000 * i);
        answer = { type: "refund_or_settlement", link: options[0].id };
      } else answer = i === 2 ? { type: "expense", category: "기타" } : { type: "excluded" };
      data = await json("personal/answer/" + row.id, { ...answer, revision: data.revision });
      const refreshed: Snapshot = await json("personal");
      expect(refreshed.rows.filter((r) => !r.confirmed)).toHaveLength(3 - i);
    }
    expect(
      (await request("personal/answer/" + questions[0].id, { type: "excluded", revision: 1 })).status,
    ).toBe(409);
    expect(data.rows.filter((r) => r.net === 18000)).toHaveLength(3);
    const legacy = await json("personal/export/json");
    expect(Object.keys(legacy.groups)).toHaveLength(3);
    const output = await request("personal/export/csv");
    expect(output.headers.get("content-disposition")).toContain("hayase-personal.csv");
    expect([...new Uint8Array(await output.arrayBuffer()).slice(0, 3)]).toEqual([239, 187, 191]);
    const same = await json("personal/import", upload(example, data.revision));
    expect(same.rows).toEqual(data.rows);
    expect(same.revision).toBe(data.revision);
  });

  it("isolates the sample and prior history from the network and recognizes overlapping imports", async () => {
    const fixture: Snapshot = await json("sample/start", {});
    expect(fixture.rows).toHaveLength(12);
    expect((await json("personal")).rows).toEqual([]);
    const historical = Buffer.from(
      "date,counted_month,amount_krw,type,category,budget,description,memo,group_name,group_date,group_id\n2026-05-28,2026-05,-4500,expense,카페·간식,식비·카페,유리창 커피,,,,",
    );
    const initial: Snapshot = await json("personal/import", upload(historical, 0, "history"));
    expect(initial.rows).toHaveLength(1);
    expect(initial.rows[0].confirmed).toBe(true);
    expect((await json("personal/import", upload(example, 1))).rows).toHaveLength(12);
    expect((await request("personal/import", upload(historical, 2, "history"))).status).toBe(400);
  });

  it("commits a second-pass link only once and rolls back the entire import on access failure", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-only");
    const csv = Buffer.from(
      "날짜,시간,타입,대분류,내용,금액\n2026-06-01,12:00,지출,식비,산들 식당,-20000\n2026-06-01,12:30,이체,더치페이,김영수,10000\n",
    );
    const body = upload(csv, 0, "deepseek");
    let denied = true;
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const data = JSON.parse(String(init?.body));
      const review = data.thinking.type === "enabled";
      if (review && denied) return new Response(null, { status: 402 });
      const inputs = JSON.parse(data.messages[1].content).rows;
      const rows = inputs.map((item: { amount: number; id: number }) => ({
        id: item.id,
        type: item.amount > 0 ? "refund_or_settlement" : "expense",
        category: "식비",
        confidence: 0.98,
        reason: "검증",
        question: "",
        ...(review ? { choice: 1 } : {}),
      }));
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ rows }) } }],
      });
    });
    try {
      expect((await request("personal/import", body)).status).toBe(400);
      expect(load("personal").revision).toBe(0);
      denied = false;
      const data: Snapshot = await json("personal/import", body);
      expect(data.revision).toBe(1);
      expect(data.notice).toContain("재검토 확정 1건");
      const stored: Snapshot = await json("personal");
      expect(stored.rows[1].link).toBe(stored.rows[0].id);
      expect(stored.rows.map((r) => r.net)).toEqual([10000, 10000]);
      expect((await json("personal/import", { ...body, revision: data.revision })).revision).toBe(1);
      expect(send).toHaveBeenCalledTimes(4);
    } finally {
      send.mockRestore();
    }
  });

  it("rejects malformed inputs and missing keys before committing", async () => {
    for (const body of [
      upload(example, 0, "deepseek"),
      upload(Buffer.concat([example, Buffer.from("invalid\n")])),
      { content: "***" },
      { ...upload(), mapping: { date: "날짜", amount_krw: "날짜" } },
    ]) {
      expect((await request("personal/import", body)).status).toBe(400);
    }
    expect(load("personal").revision).toBe(0);
  });

  it("uses a host allowlist and rejects cross-site reads and unmarked writes", async () => {
    expect((await request("personal", undefined, { Host: "bad.example" })).status).toBe(403);
    expect((await request("sample/start", {}, { "X-Hayase": "" })).status).toBe(403);
    expect((await request("personal", undefined, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    vi.stubEnv("HAYASE_HOST", "private.example");
    const res = await request("personal", undefined, { Host: "private.example" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("retains data from the previous SQLite schema and rejects stale concurrent writes", () => {
    const db = new DatabaseSync(join(dir, "ledger.sqlite3"));
    db.exec("CREATE TABLE books(name TEXT PRIMARY KEY, rev INTEGER, payload TEXT)");
    const original = [
      {
        id: "a",
        date: "2026-02-02",
        amount_krw: -5200,
        description: "식당",
        category: "식비",
        type: "expense",
        source: "user",
      },
    ];
    db.prepare("insert into books values ('personal',5,?)").run(JSON.stringify(original));
    db.close();
    const snapshot = load("personal");
    expect(snapshot.rows[0]).toMatchObject(original[0]);
    expect(save("personal", snapshot.revision, snapshot.rows)).toBe(6);
    expect(() => save("personal", 5, [])).toThrow("다른 창");
    expect(() => save("personal", 0, [])).toThrow("다른 창");
    expect(load("personal").rows).toEqual(snapshot.rows);
  });

  it("selects a ledger sheet, parses Excel times and deduplicates against CSV", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("안내").addRow(["설명"]);
    const sheet = book.addWorksheet("가계부");
    sheet.addRow(["거래 내역"]);
    sheet.addRow(["날짜", "시간", "타입", "대분류", "소분류", "내용", "금액", "화폐", "결제수단", "메모"]);
    sheet.addRow([
      new Date("2026-05-27T00:00:00Z"),
      9 / 24,
      "수입",
      "수입",
      "급여",
      "월급",
      2500000,
      "KRW",
      "급여통장",
    ]);
    sheet.getCell("B3").numFmt = "hh:mm:ss";
    const other = book.addWorksheet("다른 달");
    other.addRow(["날짜", "내용", "금액", "시간"]);
    other.addRow([46023, "가게", -3000, 0.5]);
    const body = upload(Buffer.from(await book.xlsx.writeBuffer()));
    const preview = await json("personal/preview", body);
    expect(preview.sheet).toBe("가계부");
    expect(preview.example[0]).toMatchObject({ time: "09:00:00", date: "2026-05-27", amount_krw: 2500000 });
    const second = await json("personal/preview", { ...body, sheet: "다른 달" });
    expect(second.example[0]).toMatchObject({ time: "12:00:00", description: "가게" });
    await json("personal/import", body);
    expect((await json("personal/import", upload(example, 1))).rows).toHaveLength(12);
  });
  it.each(["local", "deepseek"])("keeps zero amounts through %s import without a key", async (mode) => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("가계부");
    sheet.addRow(["날짜", "내용", "금액", "타입"]);
    sheet.getRow(764).values = [46023, "무료", 0, "지출"];
    const body = upload(Buffer.from(await book.xlsx.writeBuffer()), 0, mode);
    const preview = await json("personal/preview", body);
    expect(preview.example[0].amount_krw).toBe(0);
    const saved = await json("personal/import", body);
    expect(saved.rows).toHaveLength(1);
    const state = await json("personal");
    expect(state.rows[0]).toMatchObject({
      amount_krw: 0,
      description: "무료",
      type: "excluded",
      confirmed: true,
    });
    const csv = Buffer.from("날짜,내용,금액,타입\n2026-01-01,무료,0,지출");
    const again = await json("personal/import", upload(csv, state.revision, mode));
    expect(again.rows).toHaveLength(1);
  });

  it("handles empty merged cells in other sheets, headers and transaction rows", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("안내").mergeCells("B2:D2");
    const sheet = book.addWorksheet("가계부");
    sheet.addRow(["날짜", "내용", "금액", "메모"]);
    sheet.mergeCells("D1:E1");
    sheet.addRow([46023, "가게", -3000]);
    sheet.mergeCells("D2:E2");
    sheet.mergeCells("A3:E3");
    sheet.addRow([46024, "식당", -5000, "점심"]);
    sheet.mergeCells("D4:E4");
    const preview = await json("personal/preview", upload(Buffer.from(await book.xlsx.writeBuffer())));
    expect(preview.header).toEqual(["날짜", "내용", "금액", "메모"]);
    expect(preview.count).toBe(2);
    expect(preview.example.map((r: { memo: string }) => r.memo)).toEqual(["", "점심"]);
  });

  it("reports the cell for out-of-range Excel dates", async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("가계부");
    sheet.addRow(["날짜", "내용", "금액"]);
    sheet.addRow([46023, "가게", 1234567890]);
    sheet.getCell("C2").numFmt = "yyyy-mm-dd";
    const body = upload(Buffer.from(await book.xlsx.writeBuffer()));
    const res = await request("personal/preview", body);
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toContain("C2");
  });

  it("rejects unreadable workbooks", async () => {
    expect((await request("personal/import", upload(Buffer.from("PKbad")))).status).toBe(400);
  });
});
