import iconv from "iconv-lite";
import { createHash } from "node:crypto";
import { parse } from "csv-parse/sync";
import { z } from "zod";
import {
  RowSchema,
  columns,
  budget,
  countedMonth,
  InputError,
  validateKind,
  type Row,
  type Upload,
} from "./model";

const fields = [
  "date",
  "counted_month",
  "amount_krw",
  "type",
  "category",
  "budget",
  "description",
  "memo",
  "group_name",
  "group_date",
  "group_id",
] as const;

function decode(raw: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    const text = iconv.decode(Buffer.from(raw), "cp949");
    if (!text.includes("\uFFFD")) return text;
  }
  throw new InputError("UTF-8 또는 CP949로 저장한 CSV를 선택해 주세요.");
}

type Line = { record: string[]; info: { lines: number } };
function readTable(text: string, delimiter: string) {
  let lines: Line[];
  try {
    lines = z
      .array(z.object({ record: z.array(z.string()), info: z.object({ lines: z.int() }) }))
      .parse(parse(text, { delimiter, skip_empty_lines: true, relax_column_count: true, info: true }));
  } catch {
    throw new InputError("CSV 따옴표와 열 구분을 확인하세요.");
  }
  const header = lines.shift()?.record.map((s) => s.trim()) ?? [];
  if (!header.length || new Set(header).size !== header.length)
    throw new InputError("파일이 비었거나 열 이름이 중복됩니다.");
  return { header, lines };
}
export function bankTable(raw: Uint8Array) {
  const text = decode(raw).trimStart();
  return readTable(text, text.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",");
}

function won(input: string) {
  const s = input.replace(/[\s₩원]/g, "").replace("−", "-");
  if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.0+)?$/.test(s))
    throw new InputError("금액은 정수 원 단위여야 합니다.");
  const number = Number(s.replaceAll(",", ""));
  if (Math.abs(number) > 1e13) throw new InputError("금액이 너무 큽니다.");
  return number === 0 ? 0 : number;
}

// Keep Python's json.dumps(..., ensure_ascii=False) separators. Existing IDs are
// also used as foreign keys in links and to deduplicate overlapping CSV files.
function identifiers() {
  const seen = new Map<string, number>();
  return (parts: (string | number)[]) => {
    const encoded = "[" + parts.map((p) => JSON.stringify(p)).join(", ") + "]";
    const hash = createHash("sha256").update(encoded).digest("hex").slice(0, 24);
    const nth = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, nth);
    return hash + "-" + nth;
  };
}

function day(input: string) {
  const m = /^(\d{4})[./-]\s*(\d{1,2})[./-]\s*(\d{1,2})\.?$/.exec(input);
  if (!m) throw new InputError("날짜 형식은 YYYY-MM-DD입니다.");
  const out = [m[1], m[2].padStart(2, "0"), m[3].padStart(2, "0")].join("-");
  if (!z.iso.date().safeParse(out).success) throw new InputError("유효하지 않은 날짜입니다.");
  return out;
}
function time(input: string) {
  if (!input) return "";
  const m = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(input);
  if (!m) throw new InputError("시간은 24시간제로 입력하세요.");
  return [m[1].padStart(2, "0"), m[2], m[3] ?? "00"].join(":");
}

export function parseBank(
  { header, lines }: ReturnType<typeof bankTable>,
  mapping: Upload["mapping"] = {},
  signs: Upload["signs"] = "auto",
) {
  const selected = { ...columns, ...mapping };
  for (const key of ["date", "description", "amount_krw"] as const) {
    if (!selected[key] || !header.includes(selected[key]))
      throw new InputError("'" + columns[key] + "' 열을 지정해 주세요.");
  }
  const chosen = Object.values(selected).filter((h) => h && header.includes(h));
  if (new Set(chosen).size !== chosen.length) throw new InputError("같은 열을 두 번 지정했습니다.");
  const rows = lines
    .filter((line) => line.record.some((v) => v.trim()))
    .map(({ record, info }) => {
      try {
        if (record.length !== header.length)
          throw new InputError("열 수가 맞지 않습니다. 금액의 쉼표에 따옴표가 필요할 수 있습니다.");
        const get = (key: keyof typeof columns) =>
          selected[key] ? (record[header.indexOf(selected[key])]?.trim() ?? "") : "";
        if (!["", "KRW", "원", "₩", "대한민국 원"].includes(get("currency").toUpperCase()))
          throw new InputError("외화는 원화로 환산한 뒤 불러오세요.");
        return {
          date: day(get("date")),
          time: time(get("time")),
          raw_type: get("raw_type"),
          major: get("major"),
          minor: get("minor"),
          description: get("description") || "(내용 없음)",
          amount_krw: won(get("amount_krw")),
          method: get("method"),
          memo: get("memo"),
        };
      } catch (e) {
        if (e instanceof InputError) throw new InputError(info.lines + "행을 확인하세요. " + e.message);
        throw e;
      }
    });
  if (!rows.length) throw new InputError("거래 행이 없습니다.");
  const expense = (r: (typeof rows)[number]) => ["지출", "출금"].includes(r.raw_type);
  const signed =
    signs === "signed" || (signs === "auto" && rows.some((r) => expense(r) && r.amount_krw < 0));
  const id = identifiers();
  return rows.map((r) => {
    if (!signed && expense(r) && r.amount_krw !== 0) r.amount_krw = -Math.abs(r.amount_krw);
    if (["환불", "취소", "환급", "결제취소"].includes(r.raw_type)) r.amount_krw = Math.abs(r.amount_krw);
    return RowSchema.parse({ ...r, id: id([r.date, r.time, r.description, r.amount_krw, r.method]) });
  });
}

export function parseHistory(raw: Uint8Array) {
  const text = decode(raw),
    start = text.indexOf(fields.join(","));
  if (start < 0) throw new InputError("가계부 내보내기 파일의 열 이름을 확인하세요.");
  const block = text.slice(start).split(/\r?\n\x60{3}/, 1)[0];
  const { lines } = readTable(block, ",");
  if (!lines.length) throw new InputError("기존 가계부 내역이 비어 있습니다.");
  const id = identifiers();
  return lines.map(({ record }, i) => {
    try {
      const [
        date,
        month,
        amount,
        kind,
        category,
        custom_budget,
        description,
        memo,
        group_name,
        group_date,
        group_id,
      ] = record;
      if (
        record.length !== fields.length ||
        !category ||
        !z.iso.date().safeParse(month + "-01").success ||
        Boolean(group_id) !== Boolean(group_date) ||
        (group_date && group_date.slice(0, 7) !== month)
      )
        throw new InputError("형식 오류");
      const amount_krw = won(amount);
      const row = RowSchema.parse({
        id: "h" + id([date, description, amount_krw]),
        date,
        amount_krw,
        type: kind,
        category,
        custom_budget,
        description,
        memo,
        group_name,
        group_date,
        group_id,
        source: "history",
        event_date: !group_id && month !== date.slice(0, 7) ? month + "-01" : "",
        link: kind === "refund_or_settlement" && !group_id ? "solo" : "",
      });
      if (!row.type) throw new InputError("종류 오류");
      row.category = validateKind(row.type, category, amount_krw, { [category]: custom_budget });
      return row;
    } catch {
      throw new InputError("기존 가계부의 " + (i + 1) + "번째 거래 형식을 확인하세요.");
    }
  });
}

export function freshRows(existing: Row[], incoming: Row[]) {
  const ids = new Set(existing.map((r) => r.id));
  // Historical exports lack the payment method and clock, so consume matches by count.
  const key = (r: Row) => JSON.stringify([r.date, r.description, r.amount_krw]);
  const historical = new Map<string, number>();
  for (const r of existing)
    if (r.id.startsWith("h")) historical.set(key(r), (historical.get(key(r)) ?? 0) + 1);
  return incoming.filter((r) => {
    if (ids.has(r.id)) return false;
    const n = historical.get(key(r)) ?? 0;
    if (!n) return true;
    historical.set(key(r), n - 1);
    return false;
  });
}

function cell(value: string | number) {
  if (typeof value === "number") return String(value);
  if (/^\s*[=+\-@＝＋－＠]/.test(value)) value = "'" + value;
  return /[,"\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}
export function exportCsv(rows: Row[]) {
  const lines = rows.map((r) => {
    const data = {
      ...r,
      counted_month: countedMonth(r),
      budget: r.custom_budget || (Object.hasOwn(budget, r.category) ? budget[r.category] : ""),
    };
    return fields.map((k) => cell(data[k])).join(",");
  });
  return "\ufeff" + [fields.join(","), ...lines, ""].join("\r\n");
}

export function exportLegacy(rows: Row[]) {
  const months: Record<string, object[]> = Object.create(null);
  const groups: Record<string, { n: string; d: string }> = Object.create(null);
  for (const r of rows) {
    const items = (months[r.date.slice(0, 7)] ??= []);
    items.push({
      id: r.id,
      d: r.date,
      n: r.description,
      a: r.amount_krw,
      c: r.category,
      k: r.amount_krw === 0 ? "제외" : r.amount_krw < 0 ? "지출" : r.type === "income" ? "수입" : "입금",
      m: r.memo,
      x: r.event_date,
      ...(r.group_id ? { p: r.group_id } : {}),
    });
    if (r.group_id) groups[r.group_id] = { n: r.group_name, d: r.group_date };
  }
  return { months, groups };
}
