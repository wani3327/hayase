import { budget, confirmed, type Row } from "./model";

export const person = /^[가-힣][*○ㅇ가-힣]{1,3}$/;
export const generic = new Set([
  "(내용 없음)",
  "송금 내역",
  "입금 내역",
  "송금",
  "이체",
  "인터넷상거래",
  "카카오페이",
  "네이버페이",
]);

const labels = (r: Row) => [r.description, r.major, r.minor, r.raw_type].join(" ");
export const ownTransfer = (r: Row) =>
  /내\s*계좌|본인계좌|카드\s*대금|머니충전|자산 추가|통장 개설/.test(labels(r));
export const income = (r: Row) => /급여|월급|이자|배당|장학금/.test(labels(r));
export const cashback = (r: Row) =>
  /환급|캐시백|캐쉬백|페이백|체크\s*할인|카드\s*할인/.test(labels(r) + " " + r.memo);
export const split = (r: Row) => /정산|더치|나눠|더치페이/.test(labels(r) + " " + r.memo);
export const personal = (r: Row) =>
  r.amount_krw > 0 &&
  !ownTransfer(r) &&
  !income(r) &&
  !cashback(r) &&
  (split(r) ||
    (r.raw_type !== "지출" &&
      person.test(r.description) &&
      !/취소|환불|카드|버스|택시|티머니/.test(r.description)));

export function minutes(a: Row, b: Row) {
  if (!a.time || !b.time) return undefined;
  return (Date.parse(a.date + "T" + a.time + "Z") - Date.parse(b.date + "T" + b.time + "Z")) / 60000;
}

// Only aggregate evidence crosses the API boundary. Never attach an old row to the prompt.
export type Evidence = {
  signals: string[];
  paired?: boolean;
  cancelDeposit?: boolean;
  conflicting?: boolean;
  prior?: { type: Row["type"]; category: string; count: number };
};

function key(r: Row) {
  return JSON.stringify([
    r.description.trim().toLowerCase(),
    Math.sign(r.amount_krw),
    r.method,
    r.raw_type,
    r.major,
    r.minor,
  ]);
}

export function collectEvidence(history: Row[], fresh: Row[]) {
  type Pattern = {
    prior: Row[];
    amounts: Map<number, { count: number; months: Set<string>; prior: Row[] }>;
  };
  const patterns = new Map<string, Pattern>();
  const previous = new Set(
    history.filter((r) => confirmed(r) && (r.source === "user" || r.source === "history")),
  );
  const byAmount = new Map<number, Row[]>();
  for (const row of [...history, ...fresh]) {
    const label = key(row);
    if (!patterns.has(label)) patterns.set(label, { prior: [], amounts: new Map() });
    const pattern = patterns.get(label)!;
    if (!pattern.amounts.has(row.amount_krw))
      pattern.amounts.set(row.amount_krw, { count: 0, months: new Set(), prior: [] });
    const same = pattern.amounts.get(row.amount_krw)!;
    same.count++;
    same.months.add(row.date.slice(0, 7));
    if (previous.has(row)) {
      pattern.prior.push(row);
      same.prior.push(row);
    }
    if (!byAmount.has(row.amount_krw)) byAmount.set(row.amount_krw, []);
    byAmount.get(row.amount_krw)!.push(row);
  }
  const result = new Map<Row, Evidence>();
  for (const row of fresh) {
    const signals: string[] = [];
    const peers = patterns.get(key(row))!;
    const sameAmount = peers.amounts.get(row.amount_krw)!;
    const months = sameAmount.months.size;
    if (months >= 2) signals.push("동일 내역·금액이 " + months + "개월에 걸쳐 반복");
    else if (sameAmount.count > 1) signals.push("동일 내역·금액 " + sameAmount.count + "건");
    if (ownTransfer(row)) signals.push("본인 자산 이동 표기");
    if (income(row)) signals.push("급여·이자 등 수입 표기");
    if (personal(row)) signals.push("개인 간 정산 가능성");
    if (split(row)) signals.push("더치페이·정산 표기");
    if (cashback(row)) signals.push("카드 혜택 표기");
    const pair = byAmount
      .get(-row.amount_krw)
      ?.some(
        (other) =>
          other !== row &&
          other.method &&
          row.method &&
          other.method !== row.method &&
          Math.abs(minutes(row, other) ?? Infinity) <= 2 &&
          (ownTransfer(row) || ownTransfer(other)),
      );
    if (pair) signals.push("2분 내 다른 결제수단의 동일액 반대 거래와 본인 이체 표기");
    const twin =
      row.amount_krw > 0 &&
      byAmount
        .get(row.amount_krw)
        ?.some(
          (other) =>
            other !== row &&
            other.method &&
            row.method &&
            other.method !== row.method &&
            Math.abs(Date.parse(row.date) - Date.parse(other.date)) <= 2 * 86400000 &&
            ((/체크\s*취소|카드\s*취소/.test(row.description) && other.raw_type === "지출") ||
              (/체크\s*취소|카드\s*취소/.test(other.description) && row.raw_type === "지출")),
        );
    if (twin) signals.push("카드 취소와 동일액 계좌 입금 중복 가능 · 두 번 차감 금지");
    const evidence: Evidence = {
      signals,
      paired: pair,
      cancelDeposit: Boolean(twin && /체크\s*취소|카드\s*취소/.test(row.description)),
    };
    const exact = sameAmount.prior;
    const prior = exact.length
      ? exact
      : generic.has(row.description) || person.test(row.description)
        ? []
        : peers.prior;
    const first = prior[0];
    if (
      first &&
      (Object.hasOwn(budget, first.category) || ["제외", "수입"].includes(first.category)) &&
      prior.every((r) => r.category === first.category && r.type === first.type)
    ) {
      evidence.prior = { type: first.type, category: first.category, count: prior.length };
    } else if (prior.length > 1) {
      evidence.conflicting = true;
      signals.push("기존 분류가 일치하지 않음");
    }
    result.set(row, evidence);
  }
  return result;
}
