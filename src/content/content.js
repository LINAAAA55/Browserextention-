// Content script entry point. Runs on every http(s) page:
//  - every page: Phishing & URL Guard
//  - Amazon product pages: all four modules
// The result is sent to the service worker, which stores it per tab for the popup.
(async function () {
  const TG = self.TrustGuard;
  const started = performance.now();

  function isAmazonProductPage(loc) {
    const amazonHost = TG.phishing.isAmazonStoreHost(loc.hostname);
    const productPath = /\/(dp|gp\/product)\/[A-Z0-9]{10}/i.test(loc.pathname);
    return amazonHost && productPath;
  }

  const isProduct = isAmazonProductPage(window.location);
  const modules = {};

  modules.phishing = TG.phishing.analyze(window.location, document);
  const lookalike = modules.phishing.lookalike;

  if (lookalike) {
    TG.showWarningBanner(
      "TrustGuard: this is not a real Amazon site",
      ` ${window.location.hostname} imitates Amazon. Do not sign in, enter card details or download anything here.`
    );
  }

  if (isProduct) {
    // Countdown end times seen on earlier visits to this product, so a timer
    // that restarts on reload can be caught.
    const asin = (/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i.exec(window.location.pathname) || [])[1];
    const timerKey = `adTimers:${(asin || "").toUpperCase()}`;
    let previousTimers = {};
    try { previousTimers = (await chrome.storage.local.get(timerKey))[timerKey] || {}; } catch (_) { /* storage unavailable */ }
    modules.ad = TG.scamAds.analyze(document, { previousTimers });
    const timerState = modules.ad.timerState;
    delete modules.ad.timerState;
    if (asin && Object.keys(timerState).length > 0) {
      chrome.storage.local.set({ [timerKey]: timerState }).catch(() => {});
    }
    modules.seller = TG.sellerTrust.analyze(document);
    modules.review = await TG.reviews.analyze(document);
  }

  const subScores = Object.fromEntries(
    Object.entries(modules).map(([key, result]) => [key, result.score])
  );
  const { score, gated, gateReason } = TG.computeTrustScore(subScores, { lookalike });

  const report = {
    url: window.location.href,
    isAmazonProductPage: isProduct,
    trustScore: score,
    gated,
    gateReason,
    lookalike,
    modules,
    latencyMs: Math.round(performance.now() - started),
    analyzedAt: new Date().toISOString()
  };

  console.debug("[TrustGuard]", report);
  chrome.runtime.sendMessage({ type: "TRUST_REPORT", report }).catch(() => {});
})();
