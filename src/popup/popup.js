// Popup: reads the report the content script produced for the active tab and
// shows the combined Trust Score, a verdict badge, the main reasons, and what
// each detector found.
const TG = self.TrustGuard;

function scoreClass(score) {
  if (typeof score !== "number") return "";
  return score >= 70 ? "good" : score >= 40 ? "mid" : "bad";
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pageKind(report) {
  if (report.reported) return "Reported phishing site";
  if (report.lookalike) return `Fake ${report.lookalikeBrand || "shop"} site`;
  if (report.isAmazonProductPage) return "Amazon product page";
  if (report.isProductPage) return `Product page · ${report.shop || "shop"}`;
  return "Phishing check only";
}

function renderDetector(d, moduleResult) {
  const li = el("li", d.counted ? "" : "left-out");
  const details = el("details");
  // Open the detectors that found problems, so the cause is visible at once.
  details.open = d.problems.length > 0;

  const summary = el("summary");
  const row = el("div", "row");
  row.append(el("span", "name", d.label));
  const right = el("span", "right");
  if (d.counted) {
    right.append(el("span", "share muted", `${Math.round(d.share * 100)}% of score`));
    right.append(el("span", "score-value " + scoreClass(d.score), String(d.score)));
  } else {
    right.append(el("span", "score-value muted", "not counted"));
  }
  row.append(right);
  summary.append(row);
  summary.append(el("div", "finding " + (d.problems.length ? "bad" : d.counted ? "good" : "muted"), d.summary));
  details.append(summary);

  const signals = (moduleResult && moduleResult.signals) || [];
  if (signals.length) {
    const ul = el("ul", "signals");
    const order = { bad: 0, info: 1, good: 2 };
    const sorted = [...signals].sort((a, b) => (order[a.level] ?? 1) - (order[b.level] ?? 1));
    for (const s of sorted) ul.append(el("li", s.level, s.text));
    details.append(ul);
  }
  li.append(details);
  return li;
}

function render(report) {
  const scoreEl = document.getElementById("trust-score");
  const verdictEl = document.getElementById("verdict");
  const list = document.getElementById("modules");
  const reasonsEl = document.getElementById("reasons");
  list.replaceChildren();
  reasonsEl.replaceChildren();

  if (!report) {
    document.getElementById("page-kind").textContent = "No data";
    scoreEl.textContent = "--";
    verdictEl.className = "badge none";
    verdictEl.textContent = "Not enough data";
    list.append(el("li", "", "Reload the page to analyse it."));
    return;
  }

  const explained = TG.explainTrustScore(report.modules || {}, {
    lookalike: report.lookalike,
    reported: report.reported,
    lookalikeBrand: report.lookalikeBrand
  });
  // The stored score is the one the toolbar badge shows; keep them the same.
  const score = typeof report.trustScore === "number" ? report.trustScore : explained.score;
  const verdict = TG.trustVerdict(score);

  document.getElementById("page-kind").textContent = pageKind(report);
  scoreEl.textContent = score ?? "--";
  scoreEl.className = "score " + scoreClass(score);
  verdictEl.className = "badge " + verdict.level;
  verdictEl.textContent = verdict.label;

  const gate = document.getElementById("gate-warning");
  gate.hidden = !explained.gated;
  if (explained.gated) {
    gate.textContent = `Capped from ${explained.rawScore} to ${score}`;
  }

  document.getElementById("why-box").hidden = explained.reasons.length === 0;
  for (const reason of explained.reasons) reasonsEl.append(el("li", "", reason));

  document.getElementById("latency").textContent = `Analysed in ${report.latencyMs} ms`;

  for (const d of explained.detectors) list.append(renderDetector(d, report.modules[d.key]));
}

(async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return render(null);
  const key = `report:${tab.id}`;
  const stored = await chrome.storage.session.get(key);
  render(stored[key]);
})();
