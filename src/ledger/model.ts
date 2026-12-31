import { z } from "zod";

const budgets: Record<string, string[]> = {
  "식비·카페": ["식비", "카페·간식"],
  생활: ["노래방"],
  "게임·구독": ["게임", "유튜브 멤버십", "스포티파이", "IT·클라우드"],
  "굿즈·동인": ["굿즈", "온라인 동인·후원"],
  "공연·원정": ["라이브 공연", "여행"],
  기타: [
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
};
export const budget: Record<string, string> = Object.fromEntries(
  Object.entries(budgets).flatMap(([b, cats]) => cats.map((c) => [c, b])),
);

export class InputError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
export const KindSchema = z.enum(["expense", "refund_or_settlement", "income", "excluded"]);
export type Kind = z.infer<typeof KindSchema>;
const text = z.string().default("");
const optionalDate = z.union([z.iso.date(), z.literal("")]).default("");
export const RowSchema = z.strictObject({
  id: z.string().min(1),
  date: z.iso.date(),
  amount_krw: z.int(),
  description: z.string(),
  memo: text,
  time: text,
  custom_budget: text,
  raw_type: text,
  major: text,
  minor: text,
  method: text,
  type: z.union([KindSchema, z.literal("")]).default(""),
  category: text,
  event_date: optionalDate,
  group_id: text,
  group_name: text,
  group_date: optionalDate,
  source: z.enum(["local", "user", "deepseek", "history"]).default("local"),
  question: text,
  reason: text,
  confidence: z.number().min(0).max(1).default(0),
  link: text,
});
export type Row = z.infer<typeof RowSchema>;
export function confirmed(r: Row): boolean {
  return Boolean(
    r.type && r.category && !r.question && (r.type !== "refund_or_settlement" || r.link || r.group_id),
  );
}
export function countedMonth(r: Row) {
  return (r.group_date || r.event_date || r.date).slice(0, 7);
}
export function categoryMap(rows: Row[]): Record<string, string> {
  return {
    ...budget,
    ...Object.fromEntries(
      rows.filter((r) => r.custom_budget && r.category).map((r) => [r.category, r.custom_budget]),
    ),
  };
}
export function validateKind(type: Kind, category: string, amount: number, categories = budget): string {
  if (
    (type === "expense" && amount >= 0) ||
    ((type === "income" || type === "refund_or_settlement") && amount <= 0)
  ) {
    throw new InputError("금액 부호와 거래 종류가 맞지 않습니다.");
  }
  if (type === "income") return "수입";
  if (type === "excluded") return "제외";
  if (!Object.hasOwn(categories, category)) throw new InputError("가계부 분류를 선택해 주세요.");
  return category;
}

export const bookNames = z.enum(["personal", "sample"]);
export type Book = z.infer<typeof bookNames>;
export const columns = {
  date: "날짜",
  time: "시간",
  raw_type: "타입",
  major: "대분류",
  minor: "소분류",
  description: "내용",
  amount_krw: "금액",
  currency: "화폐",
  method: "결제수단",
  memo: "메모",
};
export const uploadSchema = z.strictObject({
  content: z.string().max(7_000_000).base64(),
  mapping: z
    .partialRecord(z.enum(Object.keys(columns) as (keyof typeof columns)[]), z.string())
    .default({}),
  sheet: z.string().optional(),
  signs: z.enum(["auto", "signed", "absolute"]).default("auto"),
  mode: z.enum(["local", "deepseek", "history"]).default("local"),
  revision: z.int().nonnegative().default(0),
});
export type Upload = z.infer<typeof uploadSchema>;
export const answerSchema = z.strictObject({
  revision: z.int().nonnegative(),
  type: KindSchema,
  category: text,
  link: text,
  event_date: optionalDate,
});
export type Answer = z.infer<typeof answerSchema>;

export type ViewRow = Row & { confirmed: boolean; counted_month: string; net: number | null };
export type Snapshot = {
  revision: number;
  rows: ViewRow[];
  categories: Record<string, string>;
  columns: typeof columns;
  has_key: boolean;
  model: string;
  notice: string;
};
export type Preview = {
  sheets?: string[];
  sheet?: string;
  header: string[];
  count: number;
  example: Row[];
  error?: string;
};
export type Candidate = {
  id: string;
  remaining: number;
  supported: boolean;
  score: number;
  reason: string;
  strong: boolean;
};
