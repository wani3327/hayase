import { useState } from "react";
import type { Answer, Book, Snapshot, ViewRow } from "../ledger/model";
import { Amount, api, errorText, kinds, money } from "./shared";
import { Review } from "./review";

function Stats({ rows }: { rows: ViewRow[] }) {
  const sum = (kind: string) =>
    rows.filter((r) => r.confirmed && r.type === kind).reduce((n, r) => n + r.amount_krw, 0);
  const spent = -sum("expense") || 0,
    returned = sum("refund_or_settlement");
  return (
    <div id="stats">
      <div>
        <small>확정 순지출</small>
        <strong>{money(spent - returned)}</strong>
      </div>
      <div>
        <small>결제 금액</small>
        <strong>{money(spent)}</strong>
      </div>
      <div>
        <small>환불 · 정산</small>
        <strong className="green">{money(returned)}</strong>
      </div>
      <div>
        <small>확인할 거래</small>
        <strong className="purple">{rows.filter((r) => !r.confirmed).length}건</strong>
      </div>
    </div>
  );
}
const filters = ["전체", "미확정", "묶음", "확정"] as const;
export function Desk({
  state,
  book,
  update,
  notify,
}: {
  state: Snapshot;
  book: Book;
  update: (data: Snapshot) => void;
  notify: (text: string) => void;
}) {
  const [month, setMonth] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]>("전체");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string>();
  const pending = state.rows.filter((r) => !r.confirmed);
  const focus = state.rows.find((r) => r.id === selected) ?? pending[0];
  const months = [...new Set(state.rows.map((r) => r.counted_month))].sort().reverse();
  const activeMonth = months.includes(month) ? month : "";
  const visible = state.rows.filter((r) => !activeMonth || r.counted_month === activeMonth);
  const rows = visible
    .filter((r) => {
      const matches =
        filter === "전체" ||
        (filter === "미확정" ? !r.confirmed : filter === "확정" ? r.confirmed : r.group_id);
      return (
        matches &&
        [r.description, r.memo, r.category, r.group_name, r.amount_krw]
          .join(" ")
          .toLowerCase()
          .includes(search.trim().toLowerCase())
      );
    })
    .sort((a, b) =>
      filter === "묶음"
        ? (b.group_date + b.group_id).localeCompare(a.group_date + a.group_id) ||
          a.amount_krw - b.amount_krw
        : (b.date + b.time).localeCompare(a.date + a.time),
    );

  function select(id?: string) {
    setSelected(id);
    if (window.innerWidth <= 870) document.getElementById("review")?.scrollIntoView();
  }
  function skip() {
    const idx = pending.findIndex((r) => r.id === focus.id);
    if (idx === 0 && pending.length === 1) notify("마지막 질문입니다. 답변할 때까지 남겨둘게요.");
    select(pending.length ? pending[(idx + 1) % pending.length].id : undefined);
  }
  async function save(answer: Answer) {
    setBusy(true);
    try {
      const data = await api<Snapshot>(book, "/answer/" + focus.id, answer);
      update(data);
      if (filter === "미확정" && data.rows.every((r) => r.confirmed)) setFilter("전체");
      select();
    } catch (e) {
      notify(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section id="desk">
      <div className="pair pageTitle">
        <h1>거래 정리 {book === "sample" && <span className="pill purple">예시</span>}</h1>
        <select
          id="month"
          aria-label="집계 월"
          value={activeMonth}
          onChange={(e) => setMonth(e.target.value)}
        >
          <option value="">전체 기간</option>
          {months.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </div>
      <Stats rows={visible} />
      <div className="layout">
        <section className="panel list">
          <div className="toolbar">
            <div id="tabs">
              {filters.map((tab) => (
                <button
                  key={tab}
                  className={filter === tab ? "active" : ""}
                  aria-pressed={filter === tab}
                  onClick={() => setFilter(tab)}
                >
                  {tab}
                </button>
              ))}
            </div>
            <input
              id="search"
              type="search"
              placeholder="거래 검색"
              aria-label="거래 검색"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div id="transactions">
            {rows.length ? (
              rows.map((r) => (
                <button
                  className={"txn" + (focus?.id === r.id ? " selected" : "")}
                  aria-pressed={focus?.id === r.id}
                  key={r.id}
                  disabled={busy}
                  onClick={() => select(r.id)}
                >
                  <span className="date">{r.date.slice(5).replace("-", ".")}</span>
                  <span className="desc">
                    <b>{r.description}</b>
                    <small>
                      {r.category || "분류 대기"}
                      {r.group_id ? " · ↳ " + r.group_name : ""}
                    </small>
                  </span>
                  {!r.confirmed ? (
                    <span className="pill amber">확인 필요</span>
                  ) : r.group_id ? (
                    <span className="pill purple">묶음</span>
                  ) : (
                    <span className="pill">{r.type && kinds[r.type]}</span>
                  )}
                  <span className="amt">
                    <Amount value={r.amount_krw} />
                  </span>
                </button>
              ))
            ) : (
              <div className="empty">표시할 거래가 없어요.</div>
            )}
          </div>
        </section>
        <aside id="review" className="panel">
          {focus ? (
            <Review
              key={focus.id + ":" + state.revision}
              row={focus}
              state={state}
              book={book}
              pending={pending.length}
              skip={skip}
              save={save}
              busy={busy}
            />
          ) : (
            <div className="empty">
              <span className="check">✓</span>
              <h2>정리를 마쳤어요</h2>
              <p>
                거래를 선택해 수정하거나
                <br />
                가계부를 내려받으세요.
              </p>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
