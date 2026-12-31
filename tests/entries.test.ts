import { describe, it, expect } from "vitest";
import { RowSchema, type ViewRow } from "../src/ledger/model";
import { entriesFor } from "../src/ledger/entries";

function row(id: string, value: number, overrides: Partial<ViewRow> = {}): ViewRow {
  return {
    ...RowSchema.parse({
      id,
      description: id,
      amount_krw: value,
      date: "2026-05-30",
      type: value < 0 ? "expense" : "refund_or_settlement",
      group_id: "g1",
      group_name: "식당",
      group_date: "2026-05-30",
    }),
    confirmed: true,
    counted_month: "2026-05",
    net: 13900,
    ...overrides,
  };
}
const dinner = [
  row("정산 B", 15900, { date: "2026-06-02" }),
  row("식당", -43700),
  row("정산 A", 13900, { date: "2026-06-01", memo: "점심값" }),
];
const single = row("기차", -28000, {
  group_id: "",
  group_name: "",
  group_date: "",
  net: null,
  date: "2026-05-31",
});

describe("ledger entries", () => {
  it("shows a group once at the original date, with the charge before later repayments", () => {
    const entries = entriesFor([...dinner, single], "전체", "");
    expect(entries).toHaveLength(2);
    expect(entries[0].primary).toBe(single);
    expect(entries[1].net).toBe(13900);
    expect(entries[1].members.map((r) => r.id)).toEqual(["식당", "정산 A", "정산 B"]);
    expect(dinner[0].id).toBe("정산 B");
  });
  it.each(["정산 b", "점심값", "15,900원", "43,700"])("retains all members for %s", (query) => {
    const entries = entriesFor([single, ...dinner], "묶음", query);
    expect(entries).toHaveLength(1);
    expect(entries[0].members).toHaveLength(3);
    expect(entries[0].net).toBe(13900);
  });
  it("matches the net independently of individual amounts and separates identical group names", () => {
    const other = [
      row("동일 식당", -24000, { group_id: "g2", net: 16000 }),
      row("카드 환급", 8000, { group_id: "g2", net: 16000 }),
    ];
    expect(entriesFor([...dinner, ...other], "묶음", "16,000원").map((e) => e.net)).toEqual([16000]);
    expect(entriesFor([...dinner, ...other], "확정", "").map((e) => e.net)).toEqual([13900, 16000]);
  });
  it("keeps zero net visible, with ungrouped and pending items separate", () => {
    const rows = [
      row("원결제", -5000, { net: 0 }),
      row("취소", 5000, { net: 0 }),
      single,
      { ...single, id: "기타", confirmed: false },
    ];
    expect(entriesFor(rows, "묶음", "").map((e) => e.net)).toEqual([0]);
    expect(entriesFor(rows, "미확정", "").map((e) => e.primary.id)).toEqual(["기타"]);
    expect(entriesFor(rows, "확정", "")).toHaveLength(2);
  });
});
