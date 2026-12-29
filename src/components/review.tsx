import { useEffect, useState } from "react";
import type { Answer, Book, Candidate, Kind, Snapshot, ViewRow } from "../ledger/model";
import { Amount, api, errorText, kinds, money } from "./shared";

const sources = { history: "기존 가계부", deepseek: "DeepSeek", user: "직접 확인", local: "로컬 규칙" };
const refund = "refund_or_settlement";

export function Review({
  row,
  state,
  book,
  pending,
  skip,
  save,
  busy,
}: {
  row: ViewRow;
  state: Snapshot;
  book: Book;
  pending: number;
  skip: () => void;
  save: (answer: Answer) => void;
  busy: boolean;
}) {
  const [type, setType] = useState<Kind | "">(row.type || (row.amount_krw < 0 ? "expense" : ""));
  const [link, setLink] = useState(
    row.link ||
      (row.type === refund && row.group_id
        ? state.rows.find((x) => x.group_id === row.group_id && x.type === "expense")?.id
        : "") ||
      "",
  );
  const [category, setCategory] = useState(row.category);
  const [event, setEvent] = useState(row.event_date);
  const [options, setOptions] = useState<Candidate[]>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const index = new Map(state.rows.map((x) => [x.id, x]));
  const tabs: Kind[] =
    row.amount_krw === 0
      ? ["excluded"]
      : row.amount_krw < 0
        ? ["expense", "excluded"]
        : [refund, "income", "excluded"];
  const showCategory = type === refund || type === "expense";
  const activeLink = type === refund ? link : "";
  useEffect(() => {
    if (type !== refund) return;
    const controller = new AbortController();
    setOptions(undefined);
    setError("");
    api<Candidate[]>(book, "/options/" + row.id + (more ? "?more=true" : ""), undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setOptions(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorText(e));
      });
    return () => controller.abort();
  }, [book, row.id, more, type]);

  const selectTarget = (id: string) => {
    setLink(id);
    setCategory(
      index.get(id)?.category || (Object.hasOwn(state.categories, row.category) ? row.category : ""),
    );
  };
  const valid = type && (!showCategory || category || index.has(activeLink)) && (type !== refund || link);
  const choices = options?.filter((o, i) => more || i < 3 || o.id === link);
  return (
    <>
      <div className="pair">
        <h3>{row.confirmed ? "거래 수정" : "거래 확인"}</h3>
        <span className="pill purple">전체 {pending}건 남음</span>
      </div>
      <section>
        <small>
          {row.date} {row.time} · {row.method || row.raw_type || sources[row.source]}
        </small>
        <h2>{row.description}</h2>
        <strong className="number">
          <Amount value={row.amount_krw} />
        </strong>
        <div className="hint">{[row.major, row.minor, row.memo].filter(Boolean).join(" · ")}</div>
      </section>
      {row.group_id && (
        <details open>
          <summary>
            {row.group_name} · 순지출 {money(row.net ?? 0)}
          </summary>
          {state.rows
            .filter((x) => x.group_id === row.group_id)
            .map((x) => (
              <div className="pair" key={x.id}>
                <small>{x.description}</small>
                <Amount value={x.amount_krw} />
              </div>
            ))}
        </details>
      )}
      {row.question && <h3>{row.question}</h3>}
      <p className="hint">
        {[
          sources[row.source],
          row.confidence && row.source === "deepseek" ? Math.round(row.confidence * 100) + "%" : "",
          row.reason,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <div className="choice">
        {tabs.map((k) => (
          <button
            key={k}
            data-val={k}
            disabled={busy}
            className={type === k ? "active" : ""}
            aria-pressed={type === k}
            onClick={() => setType(k)}
          >
            {kinds[k]}
          </button>
        ))}
      </div>
      {type === refund && (
        <>
          <div className="subTitle">원결제 선택</div>
          {error ? (
            <p role="alert">{error}</p>
          ) : !choices ? (
            <p className="hint">원결제 후보를 찾는 중…</p>
          ) : (
            <div id="choices">
              {choices.map((o) => {
                const target = index.get(o.id);
                if (!target) return null;
                return (
                  <button
                    key={o.id}
                    className={"option " + (link === o.id ? "active" : "")}
                    aria-pressed={link === o.id}
                    disabled={busy}
                    onClick={() => selectTarget(o.id)}
                  >
                    <span className="pair">
                      <b>{target.description}</b>
                      <b>{money(-target.amount_krw)}</b>
                    </span>
                    <small>
                      {target.date} · {o.reason}
                    </small>
                    {link === o.id && (
                      <div className="hint">연결 후 순지출 {money(o.remaining - row.amount_krw)}</div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {!more && (
            <button className="plain" disabled={busy} onClick={() => setMore(true)}>
              다른 날짜의 결제도 보기
            </button>
          )}
          <button
            className={"option " + (link === "solo" ? "active" : "")}
            aria-pressed={link === "solo"}
            disabled={busy}
            onClick={() => selectTarget("solo")}
          >
            묶지 않고 단독 기록
          </button>
        </>
      )}
      {showCategory && (
        <label>
          분류
          <select
            id="category"
            disabled={busy}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">{index.has(activeLink) ? "원결제 분류 사용" : "선택하세요"}</option>
            {Object.keys(state.categories).map((cat) => (
              <option key={cat}>{cat}</option>
            ))}
          </select>
        </label>
      )}
      {showCategory && (!activeLink || activeLink === "solo") && (
        <details open={Boolean(event)}>
          <summary>공연 · 여행 날짜 지정</summary>
          <label>
            집계 기준일
            <input type="date" disabled={busy} value={event} onChange={(e) => setEvent(e.target.value)} />
          </label>
        </details>
      )}
      <div className="btns">
        <button disabled={busy} onClick={skip}>
          {row.confirmed ? "돌아가기" : "나중에"}
        </button>
        <button
          className="primary"
          data-action="answer"
          disabled={!valid || busy}
          onClick={() =>
            type && save({ revision: state.revision, type, category, link: activeLink, event_date: event })
          }
        >
          {row.confirmed ? "변경 저장" : "확인하고 다음"}
        </button>
      </div>
    </>
  );
}
