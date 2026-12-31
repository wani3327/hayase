import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  answerSchema,
  bookNames,
  categoryMap,
  columns,
  confirmed,
  countedMonth,
  InputError,
  uploadSchema,
  type Book,
  type Preview,
  type Row,
  type Snapshot,
  type Upload,
} from "../ledger/model";
import { bankTable, exportCsv, exportLegacy, freshRows, parseBank, parseHistory } from "../ledger/files";
import { infer } from "../ledger/inference";
import { local, model } from "../ledger/classify";
import { candidates, decide, groupTotals, reconcile } from "../ledger/grouping";
import { inputTable } from "../ledger/workbook";
import { load, save, checkRevision } from "./store";

function snapshot(revision: number, rows: Row[], notice = ""): Snapshot {
  const totals = groupTotals(rows);
  return {
    revision,
    notice,
    categories: categoryMap(rows),
    columns,
    has_key: Boolean(process.env.DEEPSEEK_API_KEY),
    model: model(),
    rows: rows.map((r) => ({
      ...r,
      confirmed: confirmed(r),
      counted_month: countedMonth(r),
      net: totals.get(r.group_id) ?? null,
    })),
  };
}
async function preview(upload: Upload, raw: Buffer): Promise<Preview> {
  if (upload.mode === "history") {
    const rows = parseHistory(raw);
    return { header: [], count: rows.length, example: rows.slice(0, 3) };
  }
  const { table, meta } = await inputTable(raw, upload);
  try {
    const rows = parseBank(table, upload.mapping, upload.signs);
    return { ...meta, header: table.header, count: rows.length, example: rows.slice(0, 3) };
  } catch (e) {
    if (e instanceof InputError)
      return { ...meta, header: table.header, error: e.message, count: 0, example: [] };
    throw e;
  }
}
async function importBook(upload: Upload, raw: Buffer) {
  const { revision, rows } = load("personal");
  checkRevision(revision, upload.revision);
  if (upload.mode === "history") {
    if (rows.length) throw new InputError("기존 가계부는 빈 가계부에서 먼저 불러와 주세요.");
    const restored = parseHistory(raw);
    return snapshot(
      save("personal", revision, restored),
      restored,
      "기존 가계부 " + restored.length + "건을 불러왔습니다.",
    );
  }
  const incoming = parseBank((await inputTable(raw, upload)).table, upload.mapping, upload.signs);
  const fresh = freshRows(rows, incoming);
  if (!fresh.length) return snapshot(revision, rows, "이미 불러온 거래입니다.");
  const all = rows.concat(fresh);
  let notice = "새 거래 " + fresh.length + "건 · 중복 " + (incoming.length - fresh.length) + "건";
  if (upload.mode === "deepseek") {
    const { failed, reviewed, reviewFailed } = await infer(rows, fresh);
    if (reviewed) notice += " · AI 재검토 확정 " + reviewed + "건";
    if (failed + reviewFailed)
      notice += " · AI 요청 실패 " + (failed + reviewFailed) + "건은 직접 확인해 주세요.";
  } else {
    local(fresh);
    reconcile(all, fresh);
  }
  return snapshot(save("personal", revision, all), all, notice);
}

function startSample() {
  const { revision, rows } = load("sample");
  if (rows.length) return snapshot(revision, rows);
  const demo = parseBank(bankTable(readFileSync(join(process.cwd(), "examples/synthetic.csv"))));
  local(demo);
  reconcile(demo, demo);
  return snapshot(save("sample", revision, demo), demo);
}

function download(book: Book, rows: Row[], format: string) {
  if (!rows.length || !rows.every(confirmed))
    throw new InputError("확인할 거래를 모두 처리한 뒤 내보내세요.");
  rows.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const csv = format === "csv";
  const body = csv ? exportCsv(rows) : JSON.stringify(exportLegacy(rows), null, 2);
  return new Response(body, {
    headers: {
      "Content-Type": csv ? "text/csv; charset=utf-8" : "application/json",
      "Content-Disposition": 'attachment; filename="hayase-' + book + "." + format + '"',
    },
  });
}

async function body<T>(req: Request, schema: z.ZodType<T>) {
  const data = schema.safeParse(await req.json().catch(() => null));
  if (!data.success) throw new InputError("파일 또는 입력 형식을 확인해 주세요.");
  return data.data;
}

async function dispatch(req: Request, path: string[]): Promise<Response> {
  const [name, action, param] = path;
  const book = bookNames.safeParse(name).data;
  if (!book || path.length > 3) throw new InputError("경로를 확인하세요.", 404);
  if (req.method === "GET") {
    const { revision, rows } = load(book);
    if (!action) return Response.json(snapshot(revision, rows));
    if (action === "export" && (param === "csv" || param === "json")) return download(book, rows, param);
    if (action === "options" && param) {
      const credit = rows.find((r) => r.id === param);
      if (!credit) throw new InputError("거래를 찾지 못했습니다.", 404);
      return Response.json(candidates(rows, credit, new URL(req.url).searchParams.get("more") === "true"));
    }
  }
  if (req.method === "POST") {
    if (req.headers.get("x-hayase") !== "1") throw new InputError("잘못된 요청입니다.", 403);
    if (book === "sample" && action === "start" && !param) return Response.json(startSample());
    if (book === "personal" && !param && (action === "preview" || action === "import")) {
      const upload = await body(req, uploadSchema);
      const raw = Buffer.from(upload.content, "base64");
      if (raw.length > 5_000_000) throw new InputError("파일을 5MB 이하로 나눠 주세요.", 413);
      return Response.json(
        action === "preview" ? await preview(upload, raw) : await importBook(upload, raw),
      );
    }
    if (action === "answer" && param) {
      const answer = await body(req, answerSchema);
      const { revision, rows } = load(book);
      checkRevision(revision, answer.revision);
      decide(rows, param, answer);
      return Response.json(snapshot(save(book, revision, rows), rows, "저장했습니다."));
    }
  }
  throw new InputError("경로를 확인하세요.", 404);
}

export async function handle(req: Request, path: string[]) {
  let response: Response;
  try {
    const allowed = new Set(["localhost", "127.0.0.1", process.env.HAYASE_HOST].filter(Boolean));
    const host = req.headers.get("host")?.split(":")[0].toLowerCase();
    if (!host || !allowed.has(host) || req.headers.get("sec-fetch-site") === "cross-site")
      throw new InputError("허용되지 않은 요청입니다.", 403);
    response = await dispatch(req, path);
  } catch (e) {
    if (!(e instanceof InputError) && path[1] === "preview") {
      // Keep transaction values, file names and exception messages out of logs.
      const kind = e instanceof TypeError ? "type" : e instanceof RangeError ? "range" : "other";
      const frames =
        e instanceof Error
          ? e.stack
              ?.split("\n")
              .filter((line) => /^\s+at /.test(line))
              .map((line) => line.match(/:(\d+:\d+)\)?$/)?.[1])
              .filter(Boolean)
              .slice(0, 5)
          : [];
      console.error("Hayase preview failed", kind, frames);
      return Response.json(
        { detail: "미리보기 중 오류가 발생했습니다. 거래는 저장되지 않았습니다." },
        { status: 500, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const error =
      e instanceof InputError
        ? e
        : new InputError("처리 중 오류가 발생했습니다. 서버 설정과 저장 파일을 확인하세요.", 500);
    response = Response.json({ detail: error.message }, { status: error.status });
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
