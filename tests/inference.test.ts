import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { infer } from "../src/ledger/inference";
import { candidates, groupTotals } from "../src/ledger/grouping";
import { confirmed, RowSchema, type Row } from "../src/ledger/model";

function transaction(id: string, amount_krw: number, patch: Partial<Row> = {}) {
  return RowSchema.parse({
    id,
    date: "2026-05-05",
    time: amount_krw > 0 ? "12:11:00" : "12:00:00",
    amount_krw,
    description: amount_krw > 0 ? "김영수" : "식당 결제",
    raw_type: amount_krw > 0 ? "이체" : "지출",
    ...patch,
  });
}
function meal(amount = 43700, patch: Partial<Row> = {}) {
  return transaction("private-id", -amount, {
    description: "private-merchant",
    method: "private-card",
    memo: "private-memo",
    type: "expense",
    category: "식비",
    source: "user",
    ...patch,
  });
}
type Input = {
  id: number;
  amount: number;
  store: string;
  evidence: { signals: string[] };
  options?: { choice: number; payment: number; available: number; share: number; evidence: string }[];
};
function reply(r: Input, extra: object = {}) {
  return {
    id: r.id,
    type: r.amount > 0 ? "refund_or_settlement" : "expense",
    category: "식비",
    confidence: 0.96,
    question: "",
    reason: "모의 검토",
    ...(r.options ? { choice: r.options.length ? 1 : null } : {}),
    ...extra,
  };
}
function model(
  answer: (rows: Input[], review: boolean) => unknown[] | Response = (rows) => rows.map((r) => reply(r)),
) {
  const requests: { rows: Input[]; review: boolean; body: string; effort?: string }[] = [];
  const send: typeof fetch = async (_url, init) => {
    const body = String(init?.body);
    const data = JSON.parse(body);
    const review = data.thinking.type === "enabled";
    const rows: Input[] = JSON.parse(data.messages[1].content).rows;
    requests.push({ rows, review, body, effort: data.reasoning_effort });
    const result = answer(rows, review);
    if (result instanceof Response) return result;
    return Response.json({
      choices: [
        { finish_reason: "stop", message: { content: JSON.stringify({ rows: result.reverse() }) } },
      ],
    });
  };
  return { send, requests };
}

describe("whole-ledger inference", () => {
  beforeEach(() => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-only");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("joins unequal repayments using the participant cluster and discloses only relative charge data", async () => {
    const charge = meal();
    const a = transaction("secret-a", 13900, { major: "더치페이", memo: "never-send" });
    const b = transaction("secret-b", 15900, {
      major: "더치페이",
      description: "최민수",
      time: "12:14:00",
    });
    const { send, requests } = model();
    expect(await infer([charge], [b, a], send)).toEqual({ failed: 0, reviewed: 2, reviewFailed: 0 });
    expect(requests.map((c) => [c.review, c.effort])).toEqual([
      [false, undefined],
      [true, "high"],
    ]);
    for (const c of requests)
      expect(c.body).not.toMatch(/private-|secret-|never-send|김영수|최민수|2026-05|12:11|43700/);
    const options = requests[1].rows.map((r) => r.options![0]);
    expect(options[0].payment).toBe(options[1].payment);
    expect(options[0].evidence).toContain("본인 몫");
    expect([a.link, b.link]).toEqual([charge.id, charge.id]);
    expect(groupTotals([charge, a, b]).get(charge.group_id)).toBe(13900);
  });

  it("resolves an ambiguous expense before reviewing a repayment in a later batch", async () => {
    const filler = Array.from({ length: 19 }, (_, i) =>
      transaction("earlier-" + i, -7000, { date: "2026-01-04" }),
    );
    const a = transaction("meal", -24000, { major: "식비", description: "네이버페이" });
    const b = transaction("friend", 12000);
    const { send, requests } = model();
    await infer([], [b, ...filler, a], send);
    expect(requests.map((r) => [r.rows.length, r.review])).toEqual([
      [20, false],
      [1, false],
      [1, true],
      [1, true],
    ]);
    expect(a.reason).toContain("재검토");
    expect(b.link).toBe(a.id);
  });

  it("uses consistent past user decisions, not unresolved or prior AI guesses", async () => {
    const history = ["2026-03-05", "2026-04-05"].map((date) =>
      meal(9900, { date, id: date, description: "네이버페이", category: "게임" }),
    );
    const row = transaction("new", -9900, { description: "네이버페이", method: "private-card" });
    const { send, requests } = model((rows) => rows.map((r) => reply(r, { category: "게임" })));
    await infer(
      [
        ...history,
        meal(9900, { description: row.description, source: "deepseek" }),
        meal(9900, { description: row.description, question: "?" }),
      ],
      [row],
      send,
    );
    expect(requests[0].rows[0].evidence).toMatchObject({
      prior: { type: "expense", category: "게임", count: 2 },
    });
    expect(requests[0].rows[0].evidence.signals.join()).toContain("3개월");
    expect(confirmed(row)).toBe(true);
    expect(row.category).toBe("게임");
  });

  it("keeps inconsistent confirmed history open even for a confident first answer", async () => {
    const row = transaction("new", -9900, { major: "식비" });
    const prior = ["게임", "식비"].map((category) =>
      meal(9900, { id: category, major: row.major, description: row.description, method: "", category }),
    );
    const { send, requests } = model();
    await infer(prior, [row], send);
    expect(requests).toHaveLength(2);
    expect(confirmed(row)).toBe(false);
  });

  it("does not offset both a card cancellation and its bank entry", async () => {
    const charge = meal(30000, { description: "산들 식당" });
    const refund = transaction("refund", 30000, {
      description: "산들 식당 결제취소",
      method: "card",
      raw_type: "지출",
    });
    const twin = transaction("credit", 30000, { description: "KB체크취소", method: "bank" });
    const { send, requests } = model((rows, review) =>
      rows.map((r) => reply(r, review ? { type: "excluded", category: "제외", choice: null } : {})),
    );
    await infer([charge], [refund, twin], send);
    expect(refund.link).toBe(charge.id);
    expect(twin).toMatchObject({ type: "excluded", category: "제외", link: "", question: "" });
    expect(requests[1].rows[0].options).toEqual([]);
    expect(groupTotals([charge, refund, twin]).get(charge.group_id)).toBe(0);
  });

  it("protects salary and a transfer pair even when the model asks for a link", async () => {
    const debit = transaction("out", -15000, { description: "내 계좌", method: "one", raw_type: "이체" });
    const credit = transaction("in", 15000, { method: "two", time: "12:01:00" });
    const salary = transaction("pay", 15000, { major: "급여" });
    const { send, requests } = model((rows, review) =>
      rows.map((r) => reply(r, review ? { choice: 1 } : {})),
    );
    const charge = meal(30000);
    await infer([charge], [debit, credit, salary], send);
    expect(requests[0].rows.filter((r) => r.evidence.signals.join().includes("2분"))).toHaveLength(2);
    expect(requests.at(-1)!.rows.every((r) => r.options?.length === 0)).toBe(true);
    expect([credit, salary].every((r) => !r.link && !confirmed(r))).toBe(true);
    expect(charge.group_id).toBe("");
  });

  it.each([
    ["일반 택시", 2000],
    ["GS25", 200],
    ["국군복지단", 1000],
  ] as const)("checks issuer and exact refund ratios for %s", async (description, value) => {
    const a = meal(10000, { description, method: "국민카드", category: "교통" });
    const b = { ...a, id: "other", method: "하나카드" };
    const r = transaction("benefit", value, { description: "KB체크할인" });
    const { send } = model((rows) => rows.map((item) => reply(item, { category: "카드 환급" })));
    await infer([a, b], [r], send);
    expect(r.link).toBe(a.id);
    expect(r.category).toBe(a.category);
    expect(b.group_id).toBe("");
  });

  it("uses an explicit split with a movie payment and rejects an equally close future expense", async () => {
    const a = meal(32000, { category: "영화" });
    const future = { ...a, id: "future", time: "13:00:00" };
    const r = transaction("split", 16000, { major: "더치페이" });
    const { send } = model((rows) => rows.map((row) => reply(row, { category: "영화" })));
    await infer([future, a], [r], send);
    expect(r.link).toBe(a.id);
  });

  it("requests a second opinion for an estimated card cap and verifies it against existing repayments", async () => {
    const charge = meal(15600, { description: "PX 매장", method: "국민카드", category: "생활(PX·편의점)" });
    const credit = transaction("cap", 1000, { description: "KB체크할인" });
    const { send, requests } = model((rows) => rows.map((r) => reply(r, { category: "카드 환급" })));
    await infer([charge], [credit], send);
    expect(requests[1].rows[0].options![0].evidence).toContain("상한 추정");
    expect(credit.link).toBe(charge.id);
    const next = transaction("cap-again", 1000, { description: "KB체크할인" });
    await infer([charge, credit], [next], send);
    expect(requests.at(-1)!.rows[0].options![0].available).toBe(93.59);
  });

  it("retrieves a delayed meal without confirming solely on a date or amount", async () => {
    const r = transaction("late", 10000, { date: "2026-05-11" });
    const a = meal(20000);
    expect(candidates([a, r], r)[0]).toMatchObject({ id: a.id, strong: false, supported: false });
    await infer([a], [r], model().send);
    expect(confirmed(r)).toBe(false);
  });

  it("does not use confidence to break a tie or overdraw a payment across review batches", async () => {
    const a = meal(20000);
    const r = transaction("friend", 10000);
    await infer([a, { ...a, id: "tied" }], [r], model().send);
    expect(confirmed(r)).toBe(false);
    const many = Array.from({ length: 11 }, (_, i) => transaction("incoming" + i, 10000));
    const { send, requests } = model();
    await infer([a], many, send);
    expect(many.filter(confirmed)).toHaveLength(2);
    expect(requests.at(-1)!.rows[0].options![0].available).toBe(0);
    expect(groupTotals([a, ...many]).get(a.group_id)).toBe(0);
  });

  it.each([
    { choice: 2 },
    { choice: null },
    { choice: 0 },
    { choice: -1 },
    { confidence: 0.89 },
    { question: "어느 거래인가요?" },
    { type: "expense", choice: null },
    { category: "교통" },
    { amount: 1 },
    { link: "private-id" },
  ])("rejects unsafe proposal %j", async (patch) => {
    const charge = meal(20000),
      r = transaction("friend", 10000);
    const { send } = model((rows, review) => rows.map((item) => reply(item, review ? patch : {})));
    await infer([charge], [r], send);
    expect(confirmed(r)).toBe(false);
    expect(r.amount_krw).toBe(10000);
    expect(charge.group_id).toBe("");
  });

  it.each(["failure", "duplicates", "unknown id", "truncated"])(
    "leaves a pending row after review %s",
    async (flaw) => {
      const r = transaction("friend", 10000);
      const { send } = model(([item], review) => {
        if (!review) return [reply(item)];
        if (flaw === "failure") return new Response(null, { status: 503 });
        if (flaw === "truncated") return Response.json({ choices: [{ finish_reason: "length" }] });
        if (flaw === "duplicates") return [reply(item), reply(item)];
        return [reply(item, { id: 9 })];
      });
      const report = await infer([meal(20000)], [r], send);
      expect(report.reviewFailed).toBe(1);
      expect(confirmed(r)).toBe(false);
    },
  );

  it("stops on second-pass authentication errors and never retries a failed initial batch", async () => {
    const auth = model(([row], review) => (review ? new Response(null, { status: 401 }) : [reply(row)]));
    await expect(infer([], [transaction("one", 500)], auth.send)).rejects.toThrow("401");
    const unavailable = model(() => new Response(null, { status: 503 }));
    expect((await infer([], [transaction("two", 500)], unavailable.send)).failed).toBe(1);
    expect(unavailable.requests).toHaveLength(1);
  });
});
