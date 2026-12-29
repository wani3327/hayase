import type { Book, Kind } from "../ledger/model";
export const kinds: Record<Kind, string> = {
  expense: "지출",
  refund_or_settlement: "환불·정산",
  income: "수입",
  excluded: "제외",
};
export const money = (n: number) => n.toLocaleString("ko-KR") + "원";
export function Amount({ value }: { value: number }) {
  return (
    <b className={value > 0 ? "green" : ""}>
      {value > 0 ? "+" : ""}
      {money(value)}
    </b>
  );
}
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : "처리하지 못했습니다. 서버 상태를 확인하세요.";
}
export async function api<T>(book: Book, path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/hayase/api/" + book + path, {
    signal,
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Hayase": "1" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.detail ?? "요청을 처리하지 못했습니다. 입력과 서버를 확인하세요.");
  }
  return response.json();
}
