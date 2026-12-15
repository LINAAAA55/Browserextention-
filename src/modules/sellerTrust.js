// Heuristic Module 3: Seller Trust Signals (Amazon product pages only).
//
// TODO (later):
//  - Seller positive rating % and total rating count
//  - "Fulfilled by Amazon" / "Ships from Amazon" badge
//  - Return policy badge
self.TrustGuard = self.TrustGuard || {};

TrustGuard.sellerTrust = {
  name: "Seller Trust Signals",

  analyze(doc) {
    return {
      score: TrustGuard.config.PLACEHOLDER_SCORE,
      signals: [{ level: "info", text: "Seller checks not implemented yet" }],
      status: "stub"
    };
  }
};
