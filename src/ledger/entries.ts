import type { ViewRow } from "./model";

export const filters = ["전체", "미확정", "묶음", "확정"] as const;
export type Filter = (typeof filters)[number];

export type Entry = {
  primary: ViewRow;
  members: ViewRow[];
  date: string;
  net: number | null;
};

function chronological(a: ViewRow, b: ViewRow) {
  return (
    Number(b.type === "expense") - Number(a.type === "expense") ||
    (a.date + a.time).localeCompare(b.date + b.time)
  );
}

// Keep the whole settlement together even when the search only matches a refund.
export function entriesFor(rows: ViewRow[], filter: Filter, search: string): Entry[] {
  const groups = new Map<string, ViewRow[]>();
  const entries: Entry[] = [];
  for (const row of rows) {
    if (!row.group_id) {
      if (filter !== "묶음") entries.push({ primary: row, members: [row], date: row.date, net: null });
      continue;
    }
    const members = groups.get(row.group_id);
    if (members) members.push(row);
    else groups.set(row.group_id, [row]);
  }
  for (const members of groups.values()) {
    const primary = members.sort(chronological)[0];
    entries.push({ primary, members, date: primary.group_date || primary.date, net: primary.net });
  }
  const query = search.trim().toLowerCase();
  const amount = query.replace(/[원,]/g, "").trim();
  const matchesAmount = (value: number | null) =>
    value !== null && !!amount && String(value).includes(amount);
  return entries
    .filter(({ members, net }) => {
      if (filter === "확정" && members.some((r) => !r.confirmed)) return false;
      if (filter === "미확정" && members.every((r) => r.confirmed)) return false;
      return (
        !query ||
        matchesAmount(net) ||
        members.some(
          (r) =>
            matchesAmount(r.amount_krw) ||
            [r.description, r.memo, r.category, r.group_name].join(" ").toLowerCase().includes(query),
        )
      );
    })
    .sort((a, b) => (b.date + b.primary.time).localeCompare(a.date + a.primary.time));
}
