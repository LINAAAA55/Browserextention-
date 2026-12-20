// ML Module: Fake Review Detector (product pages of any shop).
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
  // Review bodies, most precise source first:
  //  1. Amazon's own markup
  //  2. structured data the shop publishes (JSON-LD and microdata, read in jsonLdReviews below)
  //  3. the review widgets most shops use (Shopify apps, WooCommerce, Bazaarvoice, ...)
  //  4. as a last resort, any element whose class names it as a review's text
  const AMAZON_SELECTORS = [
    '[data-hook="review-body"]',
    '[data-hook="review-collapsed"]',
    '[data-hook="cmps-review-body"]',
    ".review-text-content"
  ];
  const MICRODATA_SELECTORS = ['[itemprop="reviewBody"]', '[itemprop="review"] [itemprop="description"]'];
  const WIDGET_SELECTORS = [
    ".jdgm-rev__body", // Judge.me
    ".yotpo-review-content .content-review", ".yotpo-read-more-text", // Yotpo
    ".stamped-review-content-body", // Stamped
    ".oke-reviewContent-body", // Okendo
    ".spr-review-content-body", // Shopify Product Reviews
    ".loox-review-content", // Loox
    ".R-ReviewsList .R-TextBody", // Reviews.io
    "#reviews .commentlist .description", // WooCommerce
    ".bv-content-summary-body-text", // Bazaarvoice (many large retailers)
    ".pr-rd-description-text", // PowerReviews
    ".ebay-review-section .review-item-content", // eBay
    'p[id^="review-preview-toggle"]' // Etsy
  ];
  const FALLBACK_SELECTOR = [
    '[class*="review" i][class*="body" i]',
    '[class*="review" i][class*="text" i]',
    '[class*="review" i][class*="content" i]',
    '[class*="review" i][class*="comment" i]'
  ].join(", ");

  // Amazon text that sits inside the review body but is not written by the reviewer
  // (English, French on amazon.fr, Arabic on amazon.eg / .sa / .ae).
  const NOISE = [
    /The media could not be loaded\.?/gi,
    /\bRead more\b/gi,
    /\bTranslate review to [A-Za-z]+\b/gi,
    /\bReport( abuse)?\b/gi,
    /Le contenu (multimédia|vidéo) n'a pas pu être chargé\.?/gi,
    /\bLire la suite\b/gi,
    /\bTraduire (l'|cet )avis en \S+/gi,
    /\bSignaler( un abus)?\b/gi,
    /تعذر تحميل الوسائط\.?/g,
    /اقرأ المزيد/g,
    /ترجمة (المراجعة|التقييم) إلى \S+/g,
    /الإبلاغ عن (إساءة|إساءة استخدام)/g
  ];

  // How many examples of suspicious reviews the popup lists.
  const SHOWN_EXAMPLES = 3;

  function cleanText(text) {
    let t = text || "";
    for (const re of NOISE) t = t.replace(re, " ");
    return t.replace(/\s+/g, " ").trim();
  }

  // Review texts from JSON-LD: Product.review[] and stand-alone Review items.
  function jsonLdReviews(doc) {
    const pp = TrustGuard.productPage;
    if (!pp) return [];
    return pp.jsonLdItems(doc)
      .filter((item) => pp.typesOf(item).includes("Review"))
      .map((item) => item.reviewBody || item.description || "")
      .filter((t) => typeof t === "string");
  }

  function elementsFor(doc, selectors) {
    const out = [];
    for (const sel of selectors) {
      try { doc.querySelectorAll(sel).forEach((el) => out.push(el)); } catch (_) { /* selector unsupported */ }
    }
    return out;
  }

  // Fallback elements: keep the innermost match (the text, not the whole review
  // card with its author and date), and skip write-a-review forms.
  function fallbackElements(doc) {
    const all = elementsFor(doc, [FALLBACK_SELECTOR]);
    return all.filter((el) =>
      !all.some((other) => other !== el && el.contains && el.contains(other)) &&
      !(el.closest && el.closest("form, [contenteditable], textarea"))
    );
  }

  function extractReviews(doc) {
    const { MAX_REVIEWS, MAX_REVIEW_CHARS, MIN_REVIEWS } = TrustGuard.config;
    const seen = new Set();
    const texts = [];
    const add = (raw) => {
      const text = cleanText(raw).slice(0, MAX_REVIEW_CHARS);
      if (text && !seen.has(text) && texts.length < MAX_REVIEWS) {
        seen.add(text);
        texts.push(text);
      }
    };
    const addElements = (elements, minWords = 1) => {
      const taken = [];
      for (const el of elements) {
        // Skip an element nested in (or containing) one already taken, so a review is read once.
        if (taken.some((e) => e === el || e.contains(el) || (el.contains && el.contains(e)))) continue;
        const text = el.innerText ?? el.textContent;
        if (cleanText(text).split(" ").length < minWords) continue;
        taken.push(el);
        add(text);
      }
    };

    addElements(elementsFor(doc, AMAZON_SELECTORS));
    jsonLdReviews(doc).forEach(add);
    addElements(elementsFor(doc, MICRODATA_SELECTORS));
    addElements(elementsFor(doc, WIDGET_SELECTORS));
    // Generic class names also match headings, counters and summaries, so this
    // is only tried when nothing better was found, and only for real sentences.
    if (texts.length < MIN_REVIEWS) addElements(fallbackElements(doc), 4);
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
            // \u2068...\u2069 isolate the quote, so an Arabic (right-to-left) review does not reorder the English around it.
      signals.push({ level: "bad", text: `"\u2068${preview(reviews[r.index] || "")}\u2069" (${pct}% fake): ${why}` });
    }
    signals.push({ level: "info", text: `Based on ${results.length} reviews shown on this page (${data.scorer || "backend"})` });

    return { score: data.review_score, signals, status: "ok", reviewCount: n };
  }

  TrustGuard.reviews = { name: "Fake Review Detector", AMAZON_SELECTORS, WIDGET_SELECTORS, cleanText, extractReviews, analyze };
})();
