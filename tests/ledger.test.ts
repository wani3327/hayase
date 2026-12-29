import { describe, expect, it, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import iconv from "iconv-lite";
import {
  parseBank,
  bankTable,
  exportCsv,
  parseHistory,
  exportLegacy,
  freshRows,
} from "../src/ledger/files";
import { RowSchema, confirmed, countedMonth, columns, type Row, type Answer } from "../src/ledger/model";
import { candidates, reconcile, decide } from "../src/ledger/grouping";
import { applyBatch, deepseek, local } from "../src/ledger/classify";

function expense(patch: Partial<Row> = {}) {
  return RowSchema.parse({
    id: "a",
    date: "2026-02-27",
    description: "바다 식당",
    amount_krw: -30000,
    type: "expense",
    category: "식비",
    ...patch,
  });
}
function credit(patch: Partial<Row> = {}) {
  return RowSchema.parse({
    id: "b",
    date: "2026-03-01",
    description: "정산",
    amount_krw: 10000,
    type: "refund_or_settlement",
    ...patch,
  });
}
function answer(patch: Partial<Answer> = {}): Answer {
  return { revision: 1, type: "refund_or_settlement", category: "", event_date: "", link: "a", ...patch };
}

describe("import and export", () => {
  it("matches the byte-for-byte ID scheme used in the original Python app", () => {
    const fixture = readFileSync("examples/synthetic.csv");
    const rows = parseBank(bankTable(fixture));
    expect(rows[0].id).toBe("cd64c5506244fdf4bd98fc8a-1");
    expect(freshRows(rows, parseBank(bankTable(fixture)))).toHaveLength(0);
  });
  it("handles BOM, embedded commas, newlines and repeated identical charges", () => {
    const line = '2026.1.5,08:12,지출,식비,외식,"피자, 파스타","12,300",원,카드,"점심\n두 명"';
    const raw = Buffer.from("\ufeff" + Object.values(columns).join(",") + "\n" + line + "\n" + line);
    const [a, b] = parseBank(bankTable(raw));
    expect(a).toMatchObject({
      time: "08:12:00",
      amount_krw: -12300,
      memo: "점심\n두 명",
      description: "피자, 파스타",
    });
    expect(a.id).not.toBe(b.id);
    expect(freshRows([a], parseBank(bankTable(raw)))).toEqual([b]);
  });
  it("reads the CP949 extension and preserves signed reversals", () => {
    const raw = iconv.encode(
      "날짜\t내용\t타입\t금액\n2026/1/2\t갂 식당\t지출\t-3500\n2026/1/3\t식당\t지출\t3500",
      "cp949",
    );
    const rows = parseBank(bankTable(raw));
    expect(rows[0].description).toBe("갂 식당");
    expect(rows.map((r) => r.amount_krw)).toEqual([-3500, 3500]);
    expect(parseBank(bankTable(raw), {}, "absolute")[1].amount_krw).toBe(-3500);
  });
  it("accepts explicit column mapping and signs", () => {
    const raw = Buffer.from("날짜,거래처,가격,타입\n2026-03-02,상점,9000,지출");
    const [row] = parseBank(bankTable(raw), { description: "거래처", amount_krw: "가격" }, "signed");
    expect(row.amount_krw).toBe(9000);
  });
  it.each([
    "2026-03-32,가게,100,KRW",
    "2026-03-02,가게,1.99,KRW",
    "2026-03-02,가게,1,USD",
    "2026-03-02,가게,,KRW",
    "2026-03-02,가게,10000000000001,KRW",
    "2026-03-02,가게,40,000,KRW",
  ])("rejects an invalid line %s", (line) => {
    const raw = Buffer.from("날짜,내용,금액,화폐\n2026-03-02,가게,200,KRW\n" + line);
    expect(() => parseBank(bankTable(raw))).toThrow("3행");
  });
  it("round trips old categories, event dates and links through markdown", () => {
    const rows = [
      expense({ event_date: "2026-04-25", category: "여행-예시", custom_budget: "여행비" }),
      credit(),
    ];
    decide(rows, "b", answer({ category: "교통" }));
    const csv = exportCsv(rows);
    const restored = parseHistory(Buffer.from("## Entries\n" + csv));
    expect(exportCsv(restored)).toBe(csv);
    const legacy = exportLegacy(restored);
    expect(legacy.months["2026-03"][0]).toMatchObject({ c: "교통", p: rows[0].group_id });
    expect(legacy.groups[rows[0].group_id].d).toBe("2026-04-25");
  });
  it("escapes spreadsheet formulas without turning money into text", () => {
    const csv = exportCsv([expense({ description: "=A1" })]);
    expect(csv).toContain(",'=A1,");
    expect(csv).toContain(",-30000,");
  });
});

describe("linking", () => {
  it("auto-links a full reversal across months", () => {
    const a = expense(),
      b = credit({ description: "바다 식당 결제취소", amount_krw: 30000 });
    reconcile([a, b], [b]);
    expect(confirmed(b)).toBe(true);
    expect(b.group_id).toBe(a.group_id);
    expect(countedMonth(b)).toBe("2026-02");
    expect(b.category).toBe("식비");
  });
  it.each([
    ["PX 매장", 30],
    ["PX 매장", 20],
    ["시외버스", 20],
  ] as const)("links %s cashback of %i percent", (description, p) => {
    const a = expense({ description, category: "교통" }),
      b = credit({ description: "체크카드 환급", amount_krw: 300 * p, category: "카드 환급" });
    reconcile([a, b], [b]);
    expect(confirmed(b)).toBe(true);
    expect(b.category).toBe(a.category);
  });
  it("asks on equally strong matches", () => {
    const b = credit({ description: "바다 식당 환불", amount_krw: 30000 });
    reconcile([expense(), expense({ id: "c" }), b], [b]);
    expect(confirmed(b)).toBe(false);
    expect(b.question).toContain("여러");
    expect(b.group_id).toBe("");
  });
  it("tracks multiple repayments, remaining credit and reassignments", () => {
    const a = expense(),
      b = credit(),
      c = credit({ id: "c" }),
      d = credit({ id: "d", amount_krw: 10001 });
    const rows = [a, b, c, d];
    reconcile(rows, rows);
    expect(confirmed(b)).toBe(false);
    expect(candidates(rows, b)[0].reason).toContain("3인");
    decide(rows, "b", answer());
    decide(rows, "c", answer({ category: "카페·간식" }));
    expect([b.group_id, c.group_id]).toEqual([a.group_id, a.group_id]);
    expect(b.category).not.toBe(c.category);
    expect(() => decide(rows, "d", answer())).toThrow("금액");
    decide(rows, "b", answer({ type: "income", link: "" }));
    expect(b.group_id).toBe("");
    expect(c.group_id).not.toBe("");
    decide(rows, "c", answer({ link: "solo", category: "식비" }));
    expect(confirmed(c)).toBe(true);
    expect(a.group_id).toBe("");
  });
  it("never automatically uses future charges or unresolved expenses", () => {
    const a = expense({ date: "2026-03-03" }),
      b = credit();
    expect(candidates([a, b], b)).toHaveLength(0);
    a.question = "확인";
    expect(() => decide([a, b], "b", answer())).toThrow();
  });
  it("checks same-day transaction times", () => {
    const a = expense({ time: "15:00:00" }),
      b = credit({ date: a.date, time: "14:00:00", description: "바다 식당 취소", amount_krw: 30000 });
    reconcile([a, b], [b]);
    expect(confirmed(b)).toBe(false);
    expect(candidates([a, b], b, true)[0].strong).toBe(false);
  });
  it("recalculates group dates and enforces kind and sign constraints", () => {
    const a = expense(),
      b = credit(),
      rows = [a, b];
    decide(rows, "b", answer());
    decide(rows, "a", answer({ type: "expense", link: "", category: "교통", event_date: "2026-06-15" }));
    expect(countedMonth(b)).toBe("2026-06");
    expect(() => decide(rows, "a", answer({ type: "excluded", link: "" }))).toThrow();
    expect(() => decide(rows, "b", answer({ type: "expense", link: "", category: "기타" }))).toThrow();
  });
});

describe("classification", () => {
  const prediction = {
    id: 0,
    type: "expense",
    category: "식비",
    confidence: 0.96,
    question: "",
    reason: "외식",
  };
  afterEach(() => vi.unstubAllEnvs());
  it("keeps unknown deposits for review", () => {
    const row = credit({ type: "", description: "송금 내역" });
    local([row]);
    expect(row.question).toContain("입금");
    expect(confirmed(row)).toBe(false);
  });
  it("rejects incomplete, duplicated, invalid and low-confidence answers", () => {
    for (const results of [
      [],
      [prediction, prediction],
      ...[
        { category: "미등록" },
        { type: "income" },
        { confidence: 0.5 },
        { question: "외식인가요?" },
        { amount: 123 },
        { id: 44 },
      ].map((change) => [{ ...prediction, ...change }]),
    ]) {
      const row = expense();
      applyBatch([row], results);
      expect(confirmed(row)).toBe(false);
      expect(row.amount_krw).toBe(-30000);
      expect(row.question).not.toBe("");
    }
  });
  it("minimizes the external payload and correlates out-of-order results in batches of 20", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "fake-unit-test");
    const rows = Array.from({ length: 21 }, (_, i) =>
      expense({
        id: String(i),
        description: i ? "바다 식당 010-1234-5678" : "이름표",
        method: "비밀카드",
        memo: "개인메모",
        raw_type: "지출",
        major: "식비",
        minor: "외식",
        category: "",
      }),
    );
    const calls: Request[] = [];
    const send: typeof fetch = async (url, init) => {
      calls.push(new Request(url, init));
      const payload = JSON.parse(String(init!.body));
      const records = JSON.parse(payload.messages[1].content).rows;
      const result = { rows: records.map((r: { id: number }) => ({ ...prediction, id: r.id })).reverse() };
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }],
      });
    };
    expect(await deepseek(rows, send)).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://api.deepseek.com/chat/completions");
    expect(calls[0].headers.get("authorization")).toBe("Bearer fake-unit-test");
    const sizes = [];
    for (const req of calls) {
      const data = await req.json();
      expect(data.response_format.type).toBe("json_object");
      const content = data.messages[1].content;
      expect(content).not.toMatch(/이름표|010-1234-5678|개인메모|비밀카드|2026-02/);
      const records = JSON.parse(content).rows;
      sizes.push(records.length);
      expect(records[0]).toMatchObject({ type: "지출", major: "식비", minor: "외식" });
    }
    expect(sizes).toEqual([20, 1]);
    expect(confirmed(rows[0])).toBe(false);
    expect(rows.slice(1).every((r) => confirmed(r) && r.category === "식비")).toBe(true);
  });
  it("asks about failed batches but aborts on credential errors", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-only");
    for (const response of [new Response(null, { status: 429 }), Response.json({ choices: [] })]) {
      const row = expense();
      expect(await deepseek([row], async () => response)).toBe(1);
      expect(confirmed(row)).toBe(false);
      expect(row.question).toContain("실패");
    }
    await expect(deepseek([expense()], async () => new Response(null, { status: 401 }))).rejects.toThrow(
      "401",
    );
  });
});
