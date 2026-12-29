"use client";

import { useEffect, useRef, useState } from "react";
import type { Book, Snapshot } from "../ledger/model";
import { api, errorText } from "../components/shared";
import { Brand } from "../components/brand";
import { Desk } from "../components/desk";
import { Importer } from "../components/importer";

export default function Page() {
  const [book, setBook] = useState<Book>("personal");
  const [data, setData] = useState<Snapshot>();
  const [file, setFile] = useState<File>();
  const [notice, notify] = useState("");
  const [failure, setFailure] = useState("");
  const [importCount, setImportCount] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const current = location.hash === "#sample" ? "sample" : "personal";
    setBook(current);
    const reload = () => location.reload();
    window.addEventListener("hashchange", reload);
    api<Snapshot>(
      current,
      current === "sample" ? "/start" : "",
      current === "sample" ? {} : undefined,
      controller.signal,
    )
      .then((state) => {
        if (!controller.signal.aborted) setData(state);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setFailure(errorText(e));
      });
    return () => {
      controller.abort();
      window.removeEventListener("hashchange", reload);
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => notify(""), 4500);
    return () => clearTimeout(timeout);
  }, [notice]);
  function update(result: Snapshot) {
    setData(result);
    notify(result.notice);
  }
  function choose(file?: File) {
    if (!file) return;
    if (!file.size || file.size > 5_000_000) return notify("내용이 있는 5MB 이하의 파일을 선택하세요.");
    setFile(file);
  }
  function open() {
    picker.current?.click();
  }
  return (
    <>
      <header>
        <div className="bar wrap">
          <Brand />
          {data && (
            <div id="actions">
              {!data.rows.length ? null : data.rows.some((r) => !r.confirmed) ? (
                <button disabled title="미확정 거래를 먼저 확인하세요">
                  내보내기
                </button>
              ) : (
                ["csv", "json"].map((ext) => (
                  <a key={ext} className="btn" href={"/hayase/api/" + book + "/export/" + ext}>
                    {ext.toUpperCase()} ↓
                  </a>
                ))
              )}
              {book === "sample" ? (
                <button
                  className="primary"
                  data-action="home"
                  onClick={() => {
                    location.hash = "";
                  }}
                >
                  내 가계부
                </button>
              ) : (
                <button className="primary" onClick={open}>
                  파일 가져오기
                </button>
              )}
            </div>
          )}
        </div>
      </header>
      <main
        className="wrap"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (data && book === "personal" && !file) choose(e.dataTransfer.files[0]);
        }}
      >
        {!data ? (
          <div className="empty">{failure || "가계부를 여는 중…"}</div>
        ) : (
          <Desk key={importCount} state={data} book={book} update={update} notify={notify} />
        )}
      </main>
      <input
        type="file"
        accept=".xlsx,.csv,.tsv,.md,.txt"
        ref={picker}
        id="file"
        hidden
        onChange={(e) => {
          choose(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {data && file && (
        <Importer
          file={file}
          state={data}
          close={() => setFile(undefined)}
          complete={(result) => {
            setFile(undefined);
            setImportCount((n) => n + 1);
            update(result);
          }}
        />
      )}
      <div id="notice" role="status">
        {notice}
      </div>
    </>
  );
}
