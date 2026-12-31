import type { CSSProperties } from "react";

// Use the same color for a category on single rows, grouped rows and the editor.
const colors = new Map<string, string>([
  ["식비", "#df671d"],
  ["카페·간식", "#b58624"],
  ["교통", "#2383ce"],
  ["생활(PX·편의점)", "#478747"],
  ["미용", "#cc587f"],
  ["노래방", "#d24a5b"],
  ["게임", "#5266cf"],
  ["유튜브 멤버십", "#dc4646"],
  ["스포티파이", "#21945a"],
  ["IT·클라우드", "#238fa8"],
  ["굿즈", "#ce4888"],
  ["온라인 동인·후원", "#ad5876"],
  ["라이브 공연", "#e04c50"],
  ["여행", "#0b9392"],
  ["여행-기타(국내)", "#2e8780"],
  ["교육", "#367594"],
  ["기타 문화", "#be765b"],
  ["도서", "#837032"],
  ["영화", "#ae5160"],
  ["온라인쇼핑(미확인)", "#907262"],
  ["의료", "#408c75"],
  ["카드 환급", "#0c977d"],
  ["통신", "#46699b"],
  ["패션", "#be5765"],
  ["수입", "#009869"],
  ["제외", "#8a94a0"],
  ["기타", "#6d798d"],
  ["", "#697587"],
]);

export function categoryStyle(category: string): CSSProperties {
  // Imported ledgers can have custom categories. Give each a stable hue.
  let color = colors.get(category);
  if (!color) {
    let hue = 0;
    for (const char of category) hue = (hue * 31 + char.charCodeAt(0)) % 360;
    color = `hsl(${hue} 48% 42%)`;
  }
  return { "--category": color } as CSSProperties;
}
