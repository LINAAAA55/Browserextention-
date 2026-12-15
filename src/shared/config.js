// Shared configuration. Loaded first, so every other content script can use it.
self.TrustGuard = self.TrustGuard || {};

TrustGuard.config = {
  // Future FastAPI backend (ML fake-review classifier).
  BACKEND_URL: "http://localhost:8000",
  REVIEW_ENDPOINT: "/predict/reviews",
  BACKEND_TIMEOUT_MS: 400, // keeps the whole page analysis under the 500 ms target

  // Weights from the spec: 0.50 Review + 0.20 Phishing + 0.15 Ad + 0.15 Seller.
  WEIGHTS: { review: 0.5, phishing: 0.2, ad: 0.15, seller: 0.15 },

  // Phishing gate: if the phishing sub-score falls below the threshold,
  // the final Trust Score can never exceed GATE_CAP, whatever the other modules say.
  PHISHING_GATE_THRESHOLD: 40,
  GATE_CAP: 30,

  // Lookalike gate: on a domain that imitates Amazon (e.g. "amaz0n-deals.shop")
  // the final Trust Score can never exceed LOOKALIKE_CAP.
  LOOKALIKE_CAP: 10,

  // Placeholder score returned by modules that are not implemented yet.
  PLACEHOLDER_SCORE: 50
};
