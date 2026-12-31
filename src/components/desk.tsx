import { useState } from "react";
import type { Answer, Book, Snapshot, ViewRow } from "../ledger/model";
import { Amount, api, errorText, kinds, money } from "./shared";
import { entriesFor, filters, type Entry, type Filter } from "../ledger/entries";
import { categoryStyle } from "./category";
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

function GroupSummary({ primary, members, date, net }: Entry) {
  const pendingGroup = members.some((r) => !r.confirmed);
  return (
    <summary className="txn" style={categoryStyle(primary.category)}>
      <span className="date">{date.slice(5).replace("-", ".")}</span>
      <span className="groupInfo">
        <b>{primary.group_name || primary.description}</b>
        <span className="groupMeta">
          <span className="groupBadge">
            {members.length}건 묶음
            <svg
              className="chevron"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m4 6 4 4 4-4" />
            </svg>
          </span>
          <small className="category">
            {primary.category || "분류 대기"}
            {pendingGroup && " · 확인 필요"}
          </small>
        </span>
      </span>
      <span className="amt">
        <strong>{net === null ? "—" : money(net)}</strong>
        <small>{pendingGroup ? "확정 순지출" : "순지출"}</small>
      </span>
    </summary>
  );
}

export function Desk({
  state,
  book,
  update,
}: {
  state: Snapshot;
  book: Book;
  update: (data: Snapshot) => void;
}) {
  const [month, setMonth] = useState("");
  const [filter, setFilter] = useState<Filter>("전체");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [saveError, setSaveError] = useState("");
  const focus = state.rows.find((r) => r.id === selected);
  const months = [...new Set(state.rows.map((r) => r.counted_month))].sort().reverse();
  const activeMonth = months.includes(month) ? month : "";
  const visible = state.rows.filter((r) => !activeMonth || r.counted_month === activeMonth);
  const entries = entriesFor(visible, filter, search);
  const pending = entries.flatMap((e) => e.members.filter((r) => !r.confirmed));
  function select(id?: string) {
    setSaveError("");
    setSelected(id);
  }
  function nextPending() {
    if (!focus || focus.confirmed || pending.length < 2) return;
    const current = pending.findIndex((r) => r.id === focus.id);
    return pending[(current + 1) % pending.length].id;
  }
  async function save(answer: Answer) {
    if (!focus || busy) return;
    setSaveError("");
    setBusy(true);
    try {
      const data = await api<Snapshot>(book, "/answer/" + focus.id, answer);
      update(data);
      if (filter === "미확정" && pending.length === 1) setFilter("전체");
      select(nextPending());
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function transaction(r: ViewRow) {
    return (
      <button
        className="txn"
        style={categoryStyle(r.category)}
        aria-haspopup="dialog"
        key={r.id}
        onClick={() => select(r.id)}
      >
        <span className="date">{r.date.slice(5).replace("-", ".")}</span>
        <span className="desc">
          <b>{r.description}</b>
          <small className="category">{r.category || "분류 대기"}</small>
        </span>
        {!r.confirmed ? (
          <span className="pill amber">확인 필요</span>
        ) : (
          <span className="pill">
            {r.group_id && r.type === "expense" ? "원결제" : r.type && kinds[r.type]}
          </span>
        )}
        <span className="amt">
          <Amount value={r.amount_krw} />
        </span>
      </button>
    );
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
        {filter === "묶음" && entries.length > 0 && (
          <div className="groupTotal pair">
            <span>묶음 {entries.length}개 · 순지출 합계</span>
            <strong>{money(entries.reduce((sum, entry) => sum + (entry.net ?? 0), 0))}</strong>
          </div>
        )}
        <div id="transactions">
          {entries.length ? (
            entries.map((entry) => {
              const { primary, members } = entry;
              if (!primary.group_id) return transaction(primary);
              return (
                <details className="txnGroup" key={"group-" + primary.group_id}>
                  <GroupSummary {...entry} />
                  <div className="members">{members.map(transaction)}</div>
                </details>
              );
            })
          ) : (
            <div className="empty">
              {state.rows.length ? "검색 결과 없음" : "거래 없음 · 파일을 여기에 놓으세요"}
            </div>
          )}
        </div>
      </section>
      {focus && (
        <Review
          key={focus.id + ":" + state.revision}
          row={focus}
          state={state}
          book={book}
          pending={pending.length}
          close={() => select()}
          skip={() => select(nextPending())}
          saveError={saveError}
          save={save}
          busy={busy}
        />
      )}
    </section>
  );
}
