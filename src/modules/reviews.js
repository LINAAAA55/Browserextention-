// ML Module: Fake Review Detector (Amazon product pages only).
// Collects the review texts shown on the page and sends them to the FastAPI
// backend (through the service worker, because content scripts cannot call
// localhost directly). Only the texts are sent: no URL, product id, reviewer
// name or rating.
//
// Backend contract (backend/app/main.py):
//   POST /predict/reviews  { "reviews": ["text", ...] }
//   -> { "review_score": 0-100 | null, "status": "ok" | "too_few_reviews",
//        "reviews": [{ "index", "fake_probability", "suspicious", "reasons": [...] }], ... }
// ReviewScore = 100 * (1 - mean fake probability). It is worth 50% of the Trust Score.
//
// When there are too few reviews or the backend is offline, the score is null,
// so the Review module is left out and the other weights are scaled up.
self.TrustGuard = self.TrustGuard || {};

(function () {
  // Review bodies, newest layout first. Product page "Top reviews", the
  // international reviews block, and the full reviews page.
  const REVIEW_SELECTORS = [
    '[data-hook="review-body"]',
    '[data-hook="review-collapsed"]',
    '[data-hook="cmps-review-body"]',
    ".review-text-content"
  ];

  // Amazon text that sits inside the review body but is not written by the reviewer.
  const NOISE = [
    /The media could not be loaded\.?/gi,
    /\bRead more\b/gi,
    /\bTranslate review to [A-Za-z]+\b/gi,
    /\bReport( abuse)?\b/gi
  ];

  // How many examples of suspicious reviews the popup lists.
  const SHOWN_EXAMPLES = 3;

  function cleanText(text) {
    let t = text || "";
    for (const re of NOISE) t = t.replace(re, " ");
    return t.replace(/\s+/g, " ").trim();
  }

  function extractReviews(doc) {
    const { MAX_REVIEWS, MAX_REVIEW_CHARS } = TrustGuard.config;
    const elements = [];
    for (const sel of REVIEW_SELECTORS) {
      for (const el of doc.querySelectorAll(sel)) {
        // Skip an element nested in (or containing) one already taken, so a review is read once.
        if (!elements.some((e) => e === el || e.contains(el) || (el.contains && el.contains(e)))) elements.push(el);
      }
    }
    const seen = new Set();
    const texts = [];
    for (const el of elements) {
      const text = cleanText(el.innerText ?? el.textContent).slice(0, MAX_REVIEW_CHARS);
      if (text && !seen.has(text)) {
        seen.add(text);
        texts.push(text);
      }
      if (texts.length >= MAX_REVIEWS) break;
    }
    return texts;
  }

  function defaultPredict(reviews) {
    return chrome.runtime.sendMessage({ type: "PREDICT_REVIEWS", reviews });
  }

  function excluded(status, text, count) {
    return { score: null, signals: [{ level: "info", text }], status, reviewCount: count };
  }

  function preview(text) {
    return text.length > 60 ? text.slice(0, 57).trimEnd() + "..." : text;
  }

  // options.predict: replaces the backend call (used by the tests).
  async function analyze(doc, options = {}) {
    const { MIN_REVIEWS } = TrustGuard.config;
    const reviews = extractReviews(doc);
    const n = reviews.length;

    if (n === 0) return excluded("no-data", "No reviews found on this page", 0);
    if (n < MIN_REVIEWS) {
      return excluded("too-few", `Only ${n} review${n === 1 ? "" : "s"} on this page: too few to judge (needs ${MIN_REVIEWS}), left out of the Trust Score`, n);
    }

    const predict = options.predict || defaultPredict;
    let response = null;
    try { response = await predict(reviews); } catch (_) { /* backend or worker unreachable */ }

    if (!response || !response.ok || !response.data) {
      return excluded("offline", `Found ${n} reviews, but the review backend is offline: left out of the Trust Score`, n);
    }

    const data = response.data;
    const results = Array.isArray(data.reviews) ? data.reviews : [];
    if (data.status === "too_few_reviews" || typeof data.review_score !== "number") {
      return excluded("too-few", `Only ${data.review_count ?? n} usable reviews: too few to judge, left out of the Trust Score`, n);
    }

    const suspicious = results
      .filter((r) => r.suspicious)
      .sort((a, b) => b.fake_probability - a.fake_probability);
    const signals = [
      suspicious.length > 0
        ? { level: "bad", text: `${suspicious.length} of ${results.length} reviews look fake` }
        : { level: "good", text: `None of the ${results.length} reviews look fake` }
    ];
    for (const r of suspicious.slice(0, SHOWN_EXAMPLES)) {
      const pct = Math.round(r.fake_probability * 100);
      const why = (r.reasons || []).slice(0, 2).join("; ");
      signals.push({ level: "bad", text: `"${preview(reviews[r.index] || "")}" (${pct}% fake): ${why}` });
    }
    signals.push({ level: "info", text: `Based on ${results.length} reviews shown on this page (${data.scorer || "backend"})` });

    return { score: data.review_score, signals, status: "ok", reviewCount: n };
  }

  TrustGuard.reviews = { name: "Fake Review Detector", REVIEW_SELECTORS, cleanText, extractReviews, analyze };
})();
