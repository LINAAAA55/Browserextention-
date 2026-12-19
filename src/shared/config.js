// Shared configuration. Loaded first, so every other content script can use it.
self.TrustGuard = self.TrustGuard || {};

TrustGuard.config = {
  // FastAPI backend that scores the reviews (backend/ folder, see README).
  BACKEND_URL: "http://localhost:8000",
  REVIEW_ENDPOINT: "/predict/reviews",
  BACKEND_TIMEOUT_MS: 400, // keeps the whole page analysis under the 500 ms target

  // Phishing: threat feeds and URL model in the backend. The request starts
  // as soon as the page is read, in parallel with the other modules.
  URL_CHECK_ENDPOINT: "/check/url",
  URL_CHECK_TIMEOUT_MS: 600, // Google Safe Browsing, when turned on, is a live lookup
  URL_MODEL_HIGH: 0.9, // probability for -35
  URL_MODEL_MEDIUM: 0.75, // probability for -15

  // Reviews: below MIN_REVIEWS the ReviewScore is left out of the Trust Score.
  // Only the review texts are sent, cut to MAX_REVIEW_CHARS each.
  MIN_REVIEWS: 3,
  MAX_REVIEWS: 50,
  MAX_REVIEW_CHARS: 2000,

  // Weights from the spec: 0.50 Review + 0.20 Phishing + 0.15 Ad + 0.15 Seller.
  WEIGHTS: { review: 0.5, phishing: 0.2, ad: 0.15, seller: 0.15 },

  // Phishing gate: if the phishing sub-score falls below the threshold,
  // the final Trust Score can never exceed GATE_CAP, whatever the other modules say.
  PHISHING_GATE_THRESHOLD: 40,
  GATE_CAP: 30,

  // Lookalike gate: on a domain that imitates a shop (e.g. "amaz0n-deals.shop"),
  // or a page listed by a threat feed, the final Trust Score can never exceed LOOKALIKE_CAP.
  LOOKALIKE_CAP: 10
};
