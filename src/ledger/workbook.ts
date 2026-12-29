import ExcelJS from "exceljs";
import { bankTable } from "./files";
import { columns, InputError, type Upload } from "./model";

function value(cell: ExcelJS.Cell, field: string, epoch1904: boolean): string {
  // Excel stores dates as day numbers and times as fractions of a day.
  // Use UTC throughout so the server's time zone cannot move a transaction.
  // ExcelJS throws when reading .text on a merged cell with a blank master.
  cell = cell.master;
  if (cell.value == null) return "";
  const v = cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
  if (cell.type === ExcelJS.ValueType.Formula && v == null)
    throw new InputError(cell.address + " 수식의 계산 결과가 없습니다. 값으로 저장한 뒤 다시 시도하세요.");
  if (v instanceof Date && !Number.isFinite(v.getTime()))
    throw new InputError(cell.address + " 셀의 날짜를 읽을 수 없습니다. 값과 표시 형식을 확인하세요.");
  if (v instanceof Date)
    return field === "time" ? v.toISOString().slice(11, 19) : v.toISOString().slice(0, 10);
  if (typeof v === "number") {
    if (field === "date" && v > 0 && v < 2958466)
      return new Date((Math.floor(v) - (epoch1904 ? 24107 : 25569)) * 86400000).toISOString().slice(0, 10);
    if (field === "time" && v >= 0 && v < 1)
      return new Date(Math.round(v * 86400) * 1000).toISOString().slice(11, 19);
    return String(v);
  }
  return String(cell.text ?? "").trim();
}

function findHeader(sheet: ExcelJS.Worksheet) {
  let best = 0,
    score = -1;
  for (let i = 1; i <= Math.min(sheet.rowCount, 50); i++) {
    const labels = new Set<string>();
    sheet.getRow(i).eachCell((c) => {
      if (c.type === ExcelJS.ValueType.Merge || c.value == null) return;
      const label = String(c.text ?? "").trim();
      if (label) labels.add(label);
    });
    if (labels.size < 3) continue;
    const matches = Object.values(columns).filter((label) => labels.has(label)).length;
    if (matches > score) {
      score = matches;
      best = i;
    }
  }
  return { sheet, best, score };
}

export async function inputTable(raw: Buffer, upload: Upload) {
  if (raw[0] === 0xd0 && raw[1] === 0xcf)
    throw new InputError("암호를 해제하고 XLSX 형식으로 다시 저장하세요.");
  if (raw[0] !== 80 || raw[1] !== 75) return { table: bankTable(raw), meta: {} };
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(Uint8Array.from(raw).buffer);
  } catch {
    throw new InputError("XLSX 파일을 열 수 없습니다. 파일 형식과 암호 설정을 확인하세요.");
  }
  const choices = book.worksheets.filter((s) => s.state === "visible" || !s.state).map(findHeader);
  const choice = upload.sheet
    ? choices.find((c) => c.sheet.name === upload.sheet)
    : [...choices].sort((a, b) => b.score - a.score)[0];
  if (!choice) throw new InputError("거래 시트를 찾지 못했습니다.");
  const { sheet, best } = choice;
  const meta = { sheet: sheet.name, sheets: choices.map((c) => c.sheet.name) };
  const indexes: number[] = [],
    header: string[] = [];
  if (best)
    sheet.getRow(best).eachCell((c, i) => {
      if (c.type === ExcelJS.ValueType.Merge || c.value == null) return;
      const label = String(c.text ?? "").trim();
      if (label) {
        indexes.push(i);
        header.push(label);
      }
    });
  const names = { ...columns, ...upload.mapping };
  const keys = header.map((h) => Object.entries(names).find(([, name]) => h === name)?.[0] ?? "");
  const lines: ReturnType<typeof bankTable>["lines"] = [];
  sheet.eachRow((row, i) => {
    if (!best || i <= best) return;
    const record = indexes.map((idx, j) =>
      value(row.getCell(idx), keys[j], Boolean(book.properties.date1904)),
    );
    lines.push({ record, info: { lines: i } });
  });
  return { table: { header, lines }, meta };
}
