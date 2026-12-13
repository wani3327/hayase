"use strict";
const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const money = (n) => n.toLocaleString("ko-KR") + "원";
const amount = (n) => '<b class="' + (n > 0 ? "green" : "") + '">' + (n > 0 ? "+" : "") + money(n) + "</b>";
const opts = (list, value) =>
  list
    .map(
      ([id, label]) =>
        '<option value="' +
        esc(id) +
        '" ' +
        (id === value ? "selected" : "") +
        ">" +
        esc(label) +
        "</option>",
    )
    .join("");
const btn = (action, label, cls = "", val = "") =>
  '<button type="button" class="' +
  cls +
  '" data-action="' +
  action +
  '" data-val="' +
  esc(val) +
  '">' +
  esc(label) +
  "</button>";
const pill = (text, color = "") => '<span class="pill ' + color + '">' + esc(text) + "</span>";
const kinds = { expense: "지출", refund_or_settlement: "환불·정산", income: "수입", excluded: "제외" };
const REFUND = "refund_or_settlement";
let book = location.hash === "#sample" ? "sample" : "personal";
let state,
  index,
  focusId,
  draft,
  filter = "전체",
  month = "",
  search = "",
  sending = false;
let binary,
  mapping = {},
  previewID = 0;

function notify(text) {
  $("notice").textContent = text;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => {
    $("notice").textContent = "";
  }, 5000);
}
async function api(path, body) {
  const response = await fetch(
    "/api/" + book + path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Hayase": "1" },
          body: JSON.stringify(body),
        },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Error(
      typeof error.detail === "string"
        ? error.detail
        : "요청을 처리하지 못했습니다. 입력과 서버를 확인하세요.",
    );
  }
  return response.json();
}
function pending() {
  return state.rows.filter((r) => !r.confirmed);
}
function setState(data) {
  state = data;
  index = new Map(data.rows.map((r) => [r.id, r]));
  const sample = book === "sample",
    empty = !data.rows.length;
  $("welcome").hidden = !empty;
  $("desk").hidden = empty;
  if (data.notice) notify(data.notice);
  if (empty) return;
  const remaining = pending().length;
  const downloads = remaining
    ? '<button disabled title="미확정 거래를 먼저 확인하세요">내보내기</button>'
    : ["csv", "json"]
        .map(
          (ext) =>
            '<a class="btn" href="/api/' + book + "/export/" + ext + '">' + ext.toUpperCase() + " ↓</a>",
        )
        .join("");
  $("actions").innerHTML =
    downloads + (sample ? btn("home", "내 가계부", "primary") : btn("file", "+ 가져오기", "primary"));
  $("sampleBadge").innerHTML = sample ? pill("예시", "purple") : "";
  const months = [...new Set(state.rows.map((r) => r.counted_month))].sort().reverse();
  if (!months.includes(month)) month = "";
  $("month").innerHTML = opts([["", "전체 기간"], ...months.map((m) => [m, m])], month);
  if (!remaining && filter === "미확정") filter = "전체";
  showList();
  selectRow(pending()[0]?.id);
}

function showList() {
  const visible = state.rows.filter((r) => !month || r.counted_month === month);
  const confirmed = visible.filter((r) => r.confirmed);
  const sum = (kind) =>
    confirmed.filter((r) => r.type === kind).reduce((total, r) => total + r.amount_krw, 0);
  const spent = -sum("expense"),
    returned = sum(REFUND);
  $("stats").innerHTML = [
    ["확정 순지출", money(spent - returned)],
    ["결제 금액", money(spent)],
    ["환불 · 정산", money(returned)],
    ["확인할 거래", visible.filter((r) => !r.confirmed).length + "건"],
  ]
    .map(
      ([k, v], i) =>
        "<div><small>" +
        k +
        '</small><strong class="' +
        ["", "", "green", "purple"][i] +
        '">' +
        v +
        "</strong></div>",
    )
    .join("");
  $("tabs").innerHTML = ["전체", "미확정", "묶음", "확정"]
    .map((k) => btn("filter", k, k === filter ? "active" : "", k))
    .join("");
  const rows = visible.filter(
    (r) =>
      (filter === "전체" ||
        (filter === "미확정" ? !r.confirmed : filter === "확정" ? r.confirmed : r.group_id)) &&
      [r.description, r.memo, r.category, r.group_name, r.amount_krw]
        .join(" ")
        .toLowerCase()
        .includes(search),
  );
  rows.sort((a, b) =>
    filter === "묶음"
      ? (b.group_date + b.group_id).localeCompare(a.group_date + a.group_id) || a.amount_krw - b.amount_krw
      : (b.date + b.time).localeCompare(a.date + a.time),
  );
  $("transactions").innerHTML =
    rows
      .map(
        (r) =>
          '<button class="txn" data-action="row" data-val="' +
          esc(r.id) +
          '"><span class="date">' +
          esc(r.date.slice(5).replace("-", ".")) +
          '</span><span class="desc"><b>' +
          esc(r.description) +
          "</b><small>" +
          esc(r.category || "분류 대기") +
          (r.group_id ? " · ↳ " + esc(r.group_name) : "") +
          "</small></span>" +
          (!r.confirmed
            ? pill("확인 필요", "amber")
            : r.group_id
              ? pill("묶음", "purple")
              : pill(kinds[r.type])) +
          '<span class="amt">' +
          amount(r.amount_krw) +
          "</span></button>",
      )
      .join("") || '<div class="empty">표시할 거래가 없어요.</div>';
  highlight();
}
function highlight() {
  document
    .querySelectorAll(".txn")
    .forEach((el) => el.classList.toggle("selected", el.dataset.val === focusId));
}
async function selectRow(id) {
  focusId = id;
  draft = null;
  highlight();
  const row = index.get(id);
  if (!row) {
    $("review").innerHTML =
      '<div class="empty"><span class="check">✓</span><h2>정리를 마쳤어요</h2><p>거래를 선택해 수정하거나<br>가계부를 내려받으세요.</p></div>';
    return;
  }
  const d = (draft = {
    type: row.type || (row.amount_krw < 0 ? "expense" : ""),
    category: row.category,
    link: row.link,
    event_date: row.event_date,
    options: [],
    more: false,
  });
  if (row.group_id && row.type === REFUND && !d.link) {
    d.link = state.rows.find((x) => x.group_id === row.group_id && x.type === "expense")?.id || "";
  }
  if (row.amount_krw > 0) {
    $("review").textContent = "원결제 후보를 찾는 중…";
    try {
      d.options = await api("/options/" + id);
      if (d.link && d.link !== "solo" && !d.options.some((o) => o.id === d.link)) {
        d.options = await api("/options/" + id + "?more=true");
        d.more = true;
      }
    } catch (e) {
      notify(e.message);
    }
  }
  if (draft === d) showReview();
}
function showReview() {
  const r = index.get(focusId),
    d = draft;
  const tabs = r.amount_krw < 0 ? ["expense", "excluded"] : [REFUND, "income", "excluded"];
  const link = d.type === REFUND;
  const showCat = link || d.type === "expense";
  const cats = Object.keys(state.categories);
  const options = d.options.slice(0, d.more ? undefined : 3);
  if (d.link && !options.some((o) => o.id === d.link)) {
    const chosen = d.options.find((o) => o.id === d.link);
    if (chosen) options.push(chosen);
  }
  const group = r.group_id
    ? "<details open><summary>" +
      esc(r.group_name) +
      " · 순지출 " +
      money(r.net) +
      "</summary>" +
      state.rows
        .filter((x) => x.group_id === r.group_id)
        .map(
          (x) =>
            '<div class="pair"><small>' + esc(x.description) + "</small>" + amount(x.amount_krw) + "</div>",
        )
        .join("") +
      "</details>"
    : "";
  const sources = { history: "기존 가계부", deepseek: "DeepSeek", user: "직접 확인", local: "로컬 규칙" };
  const categoryList = opts(
    [["", link && index.has(d.link) ? "원결제 분류 사용" : "선택하세요"], ...cats.map((c) => [c, c])],
    d.category,
  );
  $("review").innerHTML =
    '<div class="pair"><h3>' +
    (r.confirmed ? "거래 수정" : "거래 확인") +
    "</h3>" +
    pill("전체 " + pending().length + "건 남음", "purple") +
    "</div>" +
    "<section><small>" +
    esc(r.date + " " + r.time + " · " + (r.method || r.raw_type || sources[r.source])) +
    "</small>" +
    "<h2>" +
    esc(r.description) +
    '</h2><strong class="number">' +
    amount(r.amount_krw) +
    "</strong>" +
    '<div class="hint">' +
    esc([r.major, r.minor, r.memo].filter(Boolean).join(" · ")) +
    "</div></section>" +
    group +
    (r.question ? "<h3>" + esc(r.question) + "</h3>" : "") +
    '<p class="hint">' +
    esc(
      [
        sources[r.source],
        r.confidence && r.source === "deepseek" ? Math.round(r.confidence * 100) + "%" : "",
        r.reason,
      ]
        .filter(Boolean)
        .join(" · "),
    ) +
    "</p>" +
    '<div class="choice">' +
    tabs.map((k) => btn("kind", kinds[k], d.type === k ? "active" : "", k)).join("") +
    "</div>" +
    (link
      ? '<div class="subTitle">원결제 선택</div><div id="choices">' +
        options
          .map((o) => {
            const target = index.get(o.id);
            return (
              '<button class="option ' +
              (d.link === o.id ? "active" : "") +
              '" data-action="link" data-val="' +
              esc(o.id) +
              '"><span class="pair"><b>' +
              esc(target.description) +
              "</b><b>" +
              money(-target.amount_krw) +
              "</b></span><small>" +
              esc(target.date + " · " + o.reason) +
              "</small>" +
              (d.link === o.id
                ? '<div class="hint">연결 후 순지출 ' + money(o.remaining - r.amount_krw) + "</div>"
                : "") +
              "</button>"
            );
          })
          .join("") +
        "</div>" +
        (d.more ? "" : btn("more", "다른 날짜의 결제도 보기", "plain")) +
        btn("link", "묶지 않고 단독 기록", "option " + (d.link === "solo" ? "active" : ""), "solo")
      : "") +
    (showCat ? '<label>분류<select id="category">' + categoryList + "</select></label>" : "") +
    (showCat && (!link || d.link === "solo")
      ? "<details " +
        (d.event_date ? "open" : "") +
        '><summary>공연 · 여행 날짜 지정</summary><label>집계 기준일<input id="event" type="date" value="' +
        esc(d.event_date) +
        '"></label></details>'
      : "") +
    '<div class="btns">' +
    btn("skip", r.confirmed ? "돌아가기" : "나중에") +
    btn("answer", r.confirmed ? "변경 저장" : "확인하고 다음", "primary") +
    "</div>";
  if ($("category"))
    $("category").onchange = (e) => {
      d.category = e.target.value;
    };
  if ($("event"))
    $("event").onchange = (e) => {
      d.event_date = e.target.value;
    };
}
async function act(action, value, button) {
  if (sending) return;
  if (action === "sample") {
    location.hash = "sample";
    return;
  }
  if (action === "home") {
    location.hash = "";
    return;
  }
  if (action === "file") return $("file").click();
  if (action === "close") return $("importer").close();
  if (action === "filter") {
    filter = value;
    showList();
    return;
  }
  if (action === "row") {
    await selectRow(value);
    if (innerWidth <= 870) $("review").scrollIntoView();
    return;
  }
  if (action === "kind") {
    draft.type = value;
    showReview();
  }
  if (action === "link") {
    draft.link = value;
    draft.category =
      index.get(value)?.category ||
      (state.categories[index.get(focusId).category] ? index.get(focusId).category : "");
    showReview();
  }
  if (action === "more") {
    const d = draft;
    d.options = await api("/options/" + focusId + "?more=true");
    d.more = true;
    if (d === draft) showReview();
  }
  if (action === "skip") {
    const queue = pending(),
      current = queue.findIndex((r) => r.id === focusId);
    if (queue.length === 1 && current === 0) notify("마지막 질문입니다. 답변할 때까지 남겨둘게요.");
    await selectRow(queue[(current + 1) % queue.length]?.id);
  }
  if (action === "answer") {
    const { type, category, link, event_date } = draft;
    if (!type) return notify("거래 종류를 선택하세요.");
    button.disabled = true;
    sending = true;
    try {
      const data = await api("/answer/" + focusId, {
        type,
        category,
        link: type === REFUND ? link : "",
        event_date,
        revision: state.revision,
      });
      setState(data);
      if (innerWidth <= 870) $("review").scrollIntoView();
    } finally {
      button.disabled = false;
      sending = false;
    }
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-action]");
  if (b) act(b.dataset.action, b.dataset.val, b).catch((err) => notify(err.message));
});
$("search").oninput = (e) => {
  search = e.target.value.trim().toLowerCase();
  showList();
};
$("month").onchange = (e) => {
  month = e.target.value;
  showList();
};
window.onhashchange = () => location.reload();

function payload() {
  return {
    content: binary,
    mode: $("mode").value,
    mapping,
    signs: $("signs").value,
    revision: state.revision,
  };
}
async function preview() {
  const n = ++previewID;
  const mode = $("mode").value;
  $("send").disabled = true;
  $("bank").hidden = mode === "history";
  $("policy").textContent =
    mode === "deepseek"
      ? state.has_key
        ? state.model +
          "에 금액, 타입, 분류, 일부 가린 거래 내용을 전송합니다. 이름이나 상호가 남을 수 있으며 API 비용이 발생합니다."
        : "서버에 DEEPSEEK_API_KEY가 없습니다. 로컬 규칙도 사용할 수 있습니다."
      : mode === "history"
        ? "빈 가계부에 기존 분류와 묶음을 복원합니다. 외부로 보내지 않습니다."
        : "이 기기에서만 처리합니다. 불확실한 거래는 직접 확인합니다.";
  $("send").textContent = mode === "deepseek" ? "DeepSeek에 보내고 분류하기" : "가져오기";
  $("error").textContent = "";
  $("preview").textContent = "미리보기 준비 중…";
  try {
    const data = await api("/preview", payload());
    if (n !== previewID) return;
    $("mapping").innerHTML = Object.entries(state.columns)
      .map(
        ([key, label]) =>
          "<label>" +
          esc(label) +
          '<select data-column="' +
          key +
          '">' +
          opts([["", "사용 안 함"], ...data.header.map((h) => [h, h])], mapping[key] ?? label) +
          "</select></label>",
      )
      .join("");
    if (data.error) throw Error(data.error);
    $("preview").innerHTML =
      "<b>총 " +
      data.count +
      "건 · 미리보기</b>" +
      data.example
        .map(
          (r) =>
            '<div class="pair"><span>' +
            esc(r.date.slice(5) + " " + r.description) +
            "</span>" +
            amount(r.amount_krw) +
            "</div>",
        )
        .join("");
    $("send").disabled = mode === "deepseek" && !state.has_key;
  } catch (e) {
    $("error").textContent = e.message;
    $("preview").textContent = "파일 또는 열 지정을 확인하세요.";
  }
}
function choose(file) {
  if (!file) return;
  if (file.size > 5000000) return notify("파일을 5MB 이하로 나눠 주세요.");
  const reader = new FileReader();
  reader.onload = () => {
    binary = reader.result.split(",")[1];
    mapping = {};
    $("mode").value = file.name.toLowerCase().endsWith(".md")
      ? "history"
      : state.has_key
        ? "deepseek"
        : "local";
    $("signs").value = "auto";
    $("filename").textContent = file.name;
    $("importer").showModal();
    preview();
  };
  reader.readAsDataURL(file);
}
$("file").onchange = (e) => {
  choose(e.target.files[0]);
  e.target.value = "";
};
$("drop").ondragover = (e) => e.preventDefault();
$("drop").ondrop = (e) => {
  e.preventDefault();
  choose(e.dataTransfer.files[0]);
};
$("mode").onchange = $("signs").onchange = preview;
$("mapping").onchange = (e) => {
  mapping[e.target.dataset.column] = e.target.value;
  preview();
};
$("importer").oncancel = (e) => {
  if (sending) e.preventDefault();
};
$("upload").onsubmit = async (e) => {
  e.preventDefault();
  if (sending || $("send").disabled) return;
  const body = payload();
  sending = true;
  const controls = [...$("upload").elements];
  controls.forEach((c) => (c.disabled = true));
  const old = $("send").textContent;
  $("send").textContent = "거래 분류 중…";
  try {
    const data = await api("/import", body);
    $("importer").close();
    binary = "";
    search = month = $("search").value = "";
    filter = "전체";
    setState(data);
  } catch (e) {
    $("error").textContent = e.message;
  } finally {
    sending = false;
    controls.forEach((c) => (c.disabled = false));
    $("send").textContent = old;
  }
};
(book === "sample" ? api("/start", {}) : api("")).then(setState).catch((e) => notify(e.message));
