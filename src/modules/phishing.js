// Heuristic Module 1: Phishing & URL Guard.
// Runs on EVERY page (not only Amazon) so it can catch lookalike domains
// such as "amaz0n-deals.com". Its score also gates the final Trust Score.
//
// TODO (later):
//  - Typosquatting: edit distance / homoglyph check against known brands (amazon.*, ...)
//  - URL length and number of subdomains
//  - Suspicious characters (@, IP address as host, punycode "xn--")
//  - Suspicious redirects (document.referrer, meta refresh)
self.TrustGuard = self.TrustGuard || {};

TrustGuard.phishing = {
  name: "Phishing & URL Guard",

  analyze(location) {
    const signals = [];
    let score = 100;

    // Example check, kept so the signal format is visible: HTTPS.
    if (location.protocol !== "https:") {
      score -= 40;
      signals.push({ level: "bad", text: "Page is not served over HTTPS" });
    } else {
      signals.push({ level: "good", text: "Connection uses HTTPS" });
    }

    // Placeholder for the remaining checks.
    signals.push({ level: "info", text: "Lookalike-domain check not implemented yet" });

    return { score: Math.max(0, score), signals, status: "partial" };
  }
};
