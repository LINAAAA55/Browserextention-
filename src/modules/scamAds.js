// Heuristic Module 2: Scam Ad Detector (Amazon product pages only).
//
// TODO (later):
//  - Deceptive countdown timers (timers that reset on reload)
//  - Extreme discount claims (> 80% off)
//  - Sponsored ads linking to a domain other than amazon.*
self.TrustGuard = self.TrustGuard || {};

TrustGuard.scamAds = {
  name: "Scam Ad Detector",

  analyze(doc) {
    return {
      score: TrustGuard.config.PLACEHOLDER_SCORE,
      signals: [{ level: "info", text: "Scam ad checks not implemented yet" }],
      status: "stub"
    };
  }
};
