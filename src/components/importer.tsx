import { useEffect, useRef, useState } from "react";
import type { Snapshot, Preview, Upload } from "../ledger/model";
import { Amount, api, errorText } from "./shared";

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("파일을 읽을 수 없습니다."));
    reader.readAsDataURL(file);
  });
}

export function Importer({
  file,
  state,
  close,
  complete,
}: {
  file: File;
  state: Snapshot;
  close: () => void;
  complete: (data: Snapshot) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [upload, setUpload] = useState<Upload>({
    content: "",
    mode: file.name.toLowerCase().endsWith(".md") ? "history" : state.has_key ? "deepseek" : "local",
    signs: "auto",
    mapping: {},
    revision: state.revision,
  });
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [ready, setReady] = useState(false);
  const { mode, signs, mapping } = upload;

  useEffect(() => {
    dialog.current?.showModal();
    readBase64(file)
      .then((content) => setUpload((prev) => ({ ...prev, content })))
      .catch((e) => setError(errorText(e)));
  }, [file]);
  useEffect(() => {
    if (!upload.content) return;
    const controller = new AbortController();
    setError("");
    setReady(false);
    api<Preview>("personal", "/preview", upload, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setPreview(result);
        setReady(!result.error);
        setError(result.error ?? "");
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorText(e));
      });
    return () => controller.abort();
  }, [upload]);
  const update = (patch: Partial<Upload>) => {
    setReady(false);
    setUpload({ ...upload, ...patch });
  };
  const disabled = sending || !ready || (mode === "deepseek" && !state.has_key);
  async function submit() {
    if (disabled) return;
    setSending(true);
    setError("");
    try {
      complete(await api<Snapshot>("personal", "/import", upload));
    } catch (e) {
      setError(errorText(e));
      setSending(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      id="importer"
      aria-labelledby="import-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!sending) close();
      }}
    >
      <form
        id="upload"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="pair">
          <h2 id="import-title">거래 가져오기</h2>
          <button type="button" disabled={sending} className="plain" onClick={close} aria-label="닫기">
            ✕
          </button>
        </div>
        <div id="filename">{file.name}</div>
        <label>
          처리 방법
          <select
            id="mode"
            value={mode}
            disabled={sending}
            onChange={(e) => update({ mode: e.target.value as Upload["mode"] })}
          >
            <option value="deepseek">DeepSeek로 분류</option>
            <option value="local">로컬 규칙으로 분류</option>
            <option value="history">기존 가계부 복원 (MD 또는 CSV)</option>
          </select>
        </label>
        <div className="hint" id="policy">
          {mode === "deepseek"
            ? state.has_key
              ? state.model +
                "에 새 거래의 금액·타입·분류·일부 가린 내용과 기존 분류 집계, 원결제 후보의 분류·금액 비율·시간 간격 등 판단 근거를 보냅니다. 이름과 상호가 남거나 결제액을 추정할 수 있습니다. 애매한 거래의 재검토를 포함해 호출마다 비용이 발생합니다."
              : "서버에 DEEPSEEK_API_KEY가 없습니다. 로컬 규칙도 사용할 수 있습니다."
            : mode === "history"
              ? "빈 가계부에 기존 분류와 묶음을 복원합니다. 외부로 보내지 않습니다."
              : "개인 서버에서만 처리합니다. 불확실한 거래는 직접 확인합니다."}
        </div>
        {mode !== "history" && (
          <>
            {preview?.sheets && preview.sheets.length > 1 && (
              <label>
                시트
                <select
                  aria-label="시트"
                  disabled={sending}
                  value={upload.sheet ?? preview.sheet}
                  onChange={(e) => update({ sheet: e.target.value, mapping: {} })}
                >
                  {preview.sheets.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            )}
            <label>
              금액 표시 방식
              <select
                id="signs"
                value={signs}
                disabled={sending}
                onChange={(e) => update({ signs: e.target.value as Upload["signs"] })}
              >
                <option value="auto">자동 감지</option>
                <option value="signed">부호 유지 (지출 − / 취소 +)</option>
                <option value="absolute">지출이 양수로 기록된 파일</option>
              </select>
            </label>
            <details>
              <summary>열 이름 직접 지정</summary>
              <div id="mapping">
                {(Object.keys(state.columns) as (keyof typeof state.columns)[]).map((key) => {
                  const label = state.columns[key],
                    headers = preview?.header ?? [];
                  return (
                    <label key={key}>
                      {label}
                      <select
                        disabled={sending}
                        value={mapping[key] ?? (headers.includes(label) ? label : "")}
                        onChange={(e) => update({ mapping: { ...mapping, [key]: e.target.value } })}
                      >
                        <option value="">사용 안 함</option>
                        {headers.filter(Boolean).map((h) => (
                          <option key={h}>{h}</option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
            </details>
          </>
        )}
        <div id="preview">
          {ready && preview ? (
            <>
              <b>총 {preview.count}건 · 미리보기</b>
              {preview.example.map((r) => (
                <div className="pair" key={r.id}>
                  <span>
                    {r.date.slice(5)} {r.description}
                  </span>
                  <Amount value={r.amount_krw} />
                </div>
              ))}
            </>
          ) : error ? (
            "파일 또는 열 지정을 확인하세요."
          ) : (
            "미리보기 준비 중…"
          )}
        </div>
        <div id="error" role="alert">
          {error}
        </div>
        <button className="primary wide" disabled={disabled} id="send">
          {sending ? "거래 분류 중…" : mode === "deepseek" ? "DeepSeek에 보내고 분류하기" : "가져오기"}
        </button>
      </form>
    </dialog>
  );
}
