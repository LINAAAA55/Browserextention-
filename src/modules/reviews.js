// ML Module: Fake Review Detector (Amazon product pages only).
// Collects review texts from the page and sends them to the FastAPI backend
// (via the service worker, because content scripts cannot call localhost directly).
//
// Expected backend contract (to build later):
//   POST /predict/reviews  { "reviews": ["text", ...] }
//   -> { "fake_probabilities": [0.12, 0.87, ...] }
// ReviewScore = 100 * (1 - mean fake probability)
self.TrustGuard = self.TrustGuard || {};

TrustGuard.reviews = {
  name: "Fake Review Detector",

  // TODO (later): tune selectors; Amazon uses [data-hook="review-body"].
  extractReviews(doc) {
    return Array.from(doc.querySelectorAll('[data-hook="review-body"]'))
      .map((el) => el.innerText.trim())
      .filter(Boolean)
      .slice(0, 50);
  },

  async analyze(doc) {
    const reviews = this.extractReviews(doc);
    if (reviews.length === 0) {
      return {
        score: null,
        signals: [{ level: "info", text: "No reviews found on this page" }],
        status: "no-data"
      };
    }

    const response = await chrome.runtime
      .sendMessage({ type: "PREDICT_REVIEWS", reviews })
      .catch(() => null);

    if (!response || !response.ok) {
      return {
        score: TrustGuard.config.PLACEHOLDER_SCORE,
        signals: [
          { level: "info", text: `Found ${reviews.length} reviews` },
          { level: "info", text: "ML backend not reachable, using placeholder score" }
        ],
        status: "stub"
      };
    }

    const probs = response.data.fake_probabilities || [];
    const meanFake = probs.reduce((a, b) => a + b, 0) / (probs.length || 1);
    const suspicious = probs.filter((p) => p >= 0.5).length;
    return {
      score: Math.round(100 * (1 - meanFake)),
      signals: [
        { level: suspicious > 0 ? "bad" : "good", text: `${suspicious} of ${probs.length} reviews look computer-generated` }
      ],
      status: "ok"
    };
  }
};
