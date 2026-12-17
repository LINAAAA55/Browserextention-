// Popup: reads the report the content script produced for the active tab.
const MODULES = [
  { key: "review", label: "Review", weight: 0.5 },
  { key: "phishing", label: "Phishing", weight: 0.2 },
  { key: "ad", label: "Ad", weight: 0.15 },
  { key: "seller", label: "Seller", weight: 0.15 }
];

function scoreClass(score) {
  if (typeof score !== "number") return "";
  return score >= 70 ? "good" : score >= 40 ? "mid" : "bad";
}

function render(report) {
  const scoreEl = document.getElementById("trust-score");
  const list = document.getElementById("modules");
  list.replaceChildren();

  if (!report) {
    document.getElementById("page-kind").textContent = "No data";
    scoreEl.textContent = "--";
    const li = document.createElement("li");
    li.textContent = "Reload the page to analyse it.";
    list.append(li);
    return;
  }

  document.getElementById("page-kind").textContent = report.lookalike
    ? `Fake ${report.lookalikeBrand || "shop"} site`
    : report.isAmazonProductPage
      ? "Amazon product page"
      : report.isProductPage
        ? `Product page · ${report.shop || "shop"}`
        : "Phishing check only";
  scoreEl.textContent = report.trustScore ?? "--";
  scoreEl.className = "score " + scoreClass(report.trustScore);
  const gate = document.getElementById("gate-warning");
  gate.hidden = !report.gated;
  gate.textContent = report.gateReason === "lookalike"
    ? `Capped at 10: this domain imitates ${report.lookalikeBrand || "a known shop"}`
    : "Capped at 30: this site looks like phishing";
  document.getElementById("latency").textContent = `Analysed in ${report.latencyMs} ms`;

  for (const { key, label, weight } of MODULES) {
    const result = report.modules[key];
    const li = document.createElement("li");

    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.textContent = `${label} (×${weight})`;
    const value = document.createElement("span");
    value.textContent = result && typeof result.score === "number" ? result.score : "n/a";
    value.className = "score-value " + scoreClass(result && result.score);
    row.append(name, value);
    li.append(row);

    const signals = result
      ? result.signals
      : report.isProductPage && !report.isAmazonProductPage && (key === "ad" || key === "seller")
        ? [{ level: "info", text: "Checked on Amazon only for now" }]
        : [];
    if (signals && signals.length) {
      const ul = document.createElement("ul");
      ul.className = "signals";
      // Problems first, so the popup shows why a score dropped before anything else.
      const order = { bad: 0, info: 1, good: 2 };
      const sorted = [...signals].sort((a, b) => (order[a.level] ?? 1) - (order[b.level] ?? 1));
      for (const s of sorted) {
        const item = document.createElement("li");
        item.className = s.level;
        item.textContent = s.text;
        ul.append(item);
      }
      li.append(ul);
    }
    list.append(li);
  }
}

(async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return render(null);
  const key = `report:${tab.id}`;
  const stored = await chrome.storage.session.get(key);
  render(stored[key]);
})();
