import { person, generic } from "./classify";
import {
  InputError,
  categoryMap,
  confirmed,
  validateKind,
  type Row,
  type Answer,
  type Candidate,
} from "./model";

function merchant(name: string) {
  return name
    .replace(/결제취소|카드취소|부분취소|환불|취소|환급|캐시백|승인/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]/g, "");
}
function settlementDays(cat: string) {
  if (["식비", "카페·간식", "교통"].includes(cat)) return 3;
  return cat.startsWith("여행") ? 60 : 30;
}
function cashbackRate(charge: Row, value: number) {
  const rates = /국군복지|PX/i.test(charge.description)
    ? [30, 20]
    : /시외|고속버스/.test(charge.description)
      ? [20]
      : [];
  return rates.find((p) => -charge.amount_krw * p === value * 100);
}

export function groupTotals(rows: Row[], except?: string) {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (row.id !== except && row.group_id && confirmed(row)) {
      totals.set(row.group_id, (totals.get(row.group_id) ?? 0) - row.amount_krw);
    }
  }
  return totals;
}

export function candidates(rows: Row[], credit: Row, allDates = false): Candidate[] {
  if (credit.amount_krw <= 0) return [];
  // Reassigning a refund temporarily releases its share of the group's capacity.
  const totals = groupTotals(rows, credit.id);
  const name = merchant(credit.description),
    value = credit.amount_krw;
  const cashback = /환급|캐시백|캐쉬백|페이백/.test(credit.description + credit.raw_type + credit.memo);
  const split = /정산|더치|나눠/.test(credit.description + credit.memo);
  const options: Candidate[] = [];
  for (const charge of rows) {
    if (charge.type !== "expense" || !confirmed(charge)) continue;
    const days = (Date.parse(credit.date) - Date.parse(charge.date)) / 86_400_000;
    const inOrder =
      days >= 0 && days <= 60 && !(days === 0 && charge.time && credit.time && charge.time > credit.time);
    if (!allDates && !inOrder) continue;
    const original = -charge.amount_krw;
    const remaining = charge.group_id ? (totals.get(charge.group_id) ?? 0) : original;
    if (value > remaining) continue;
    const same =
      name.length >= 2 &&
      name === merchant(charge.description) &&
      !generic.has(charge.description) &&
      (!person.test(name) || /서점|식당|카페|마트|버스|영화/.test(name));
    const full = value === original,
      common = charge.category === credit.category;
    const rate = cashback && days >= 0 && days <= 30 ? cashbackRate(charge, value) : undefined;
    if (!allDates && !full && !same && !rate && days > settlementDays(charge.category)) continue;
    const fraction = [2, 3, 4, 5, 6, 7, 8].find((n) => value * n === original);
    const evidence = [];
    if (same) evidence.push("가맹점 일치");
    if (full) evidence.push("전액 일치");
    if (rate) evidence.push("카드 혜택 " + rate + "%");
    if (fraction) evidence.push(fraction + "인 균등 분할");
    if (common) evidence.push("같은 분류");
    evidence.push(days > 0 ? days + "일 전" : days === 0 ? "같은 날" : -days + "일 후");
    const score =
      (same ? 100 : 0) +
      (rate ? 90 : 0) +
      (common ? 30 : 0) +
      (full ? 25 : 0) +
      (fraction ? (split ? 50 : 15) : 0) -
      Math.abs(days);
    options.push({
      id: charge.id,
      remaining,
      score,
      reason: evidence.join(" · "),
      strong: Boolean(((same && full) || rate) && !split && inOrder),
    });
  }
  return options.sort((a, b) => b.score - a.score);
}

function attach(credit: Row, charge: Row) {
  if (!charge.group_id) {
    charge.group_id = "g" + charge.id;
    charge.group_name = charge.description;
    charge.group_date = charge.event_date || charge.date;
  }
  credit.group_id = charge.group_id;
  credit.group_name = charge.group_name;
  credit.group_date = charge.group_date;
  credit.link = charge.id;
}

export function reconcile(rows: Row[], fresh: Row[]) {
  const index = new Map(rows.map((r) => [r.id, r]));
  for (const credit of [...fresh].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))) {
    if (credit.type !== "refund_or_settlement" || credit.link || credit.group_id) continue;
    const matches = candidates(rows, credit).filter((c) => c.strong);
    if (matches.length === 1 && !credit.question) {
      const choice = matches[0],
        charge = index.get(choice.id)!;
      if (!credit.category || ["카드 환급", charge.category].includes(credit.category)) {
        credit.category = charge.category;
        credit.custom_budget = charge.custom_budget;
        attach(credit, charge);
        credit.reason = choice.reason;
        continue;
      }
    }
    credit.question ||=
      matches.length > 1
        ? "조건이 같은 결제가 여러 건입니다. 어떤 결제와 묶을까요?"
        : "어떤 결제에서 돌려받았나요? 원결제가 없으면 단독으로 남겨 주세요.";
  }
}

function ungroup(r: Row) {
  r.group_id = "";
  r.group_name = "";
  r.group_date = "";
}

export function decide(rows: Row[], id: string, answer: Answer) {
  const row = rows.find((r) => r.id === id);
  if (!row) throw new InputError("거래를 찾지 못했습니다.", 404);
  const { type, link, event_date } = answer;
  if (type !== "refund_or_settlement" && link)
    throw new InputError("환불·정산만 결제에 연결할 수 있습니다.");
  if (row.group_id && row.type === "expense" && type !== "expense")
    throw new InputError("먼저 연결된 환불·정산을 해제하세요.");
  let target: Row | undefined;
  if (type === "refund_or_settlement") {
    if (!link) throw new InputError("원결제 또는 단독 기록을 선택하세요.");
    if (link !== "solo") {
      if (!candidates(rows, row, true).some((c) => c.id === link))
        throw new InputError("확정된 지출과 남은 결제 금액을 확인하세요.");
      target = rows.find((r) => r.id === link);
    }
  }
  const categories = categoryMap(rows);
  const category = validateKind(
    type,
    answer.category || target?.category || "",
    row.amount_krw,
    categories,
  );
  if (row.group_id && row.type === "refund_or_settlement" && target?.group_id !== row.group_id) {
    const others = rows.filter((r) => r.group_id === row.group_id && r.id !== row.id);
    if (others.length === 1) ungroup(others[0]);
    ungroup(row);
  }
  if (row.type === "expense" && row.group_id && row.event_date !== event_date) {
    for (const member of rows)
      if (member.group_id === row.group_id) member.group_date = event_date || row.date;
  }
  Object.assign(row, {
    type,
    category,
    link,
    event_date,
    source: "user",
    reason: "직접 확인",
    question: "",
    custom_budget: categories[category] ?? "",
  });
  if (target) attach(row, target);
}
