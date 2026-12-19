// Content script entry point. Runs on every http(s) page:
//  - every page: Phishing & URL Guard
//  - product pages of any shop: Fake Review Detector, Scam Ad Detector and
//    Seller Trust Signals, each reading the shop's layout (Amazon, eBay, Etsy,
//    AliExpress, or the generic layout of independent shops)
// The result is sent to the service worker, which stores it per tab for the popup.
(async function () {
  const TG = self.TrustGuard;
  const started = performance.now();

  const page = TG.productPage.detect(window.location, document);
  const isAmazon = page.platform === "amazon";
  const modules = {};

  // Threat feeds and URL model (backend): started first, awaited at the end.
  const onlineCheck = TG.phishing.shouldCheckOnline(window.location)
    ? chrome.runtime.sendMessage({ type: "CHECK_URL", url: window.location.href }).catch(() => null)
    : null;

  modules.phishing = TG.phishing.analyze(window.location, document);
  const lookalike = modules.phishing.lookalike;

  if (lookalike) {
    TG.showWarningBanner(
      `TrustGuard: this is not a real ${modules.phishing.lookalikeDetail.brand} site`,
      ` ${window.location.hostname} imitates ${modules.phishing.lookalikeDetail.brand}. Do not sign in, enter card details or download anything here.`
    );
  }

  if (page.isProduct) {
    // Layout of the page: a marketplace with its own markup, or a generic shop.
    const shopName = TG.phishing.officialShopOf(window.location.hostname);
    const layoutKey = isAmazon ? "amazon" : { eBay: "ebay", Etsy: "etsy", AliExpress: "aliexpress" }[shopName] || "shop";
    const jsonLd = TG.productPage.jsonLdItems(document);

    // Countdown end times seen on earlier visits to this product, so a timer
    // that restarts on reload can be caught.
    const asin = (/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i.exec(window.location.pathname) || [])[1];
    const productKey = isAmazon ? (asin || "").toUpperCase() : window.location.hostname + window.location.pathname;
    const timerKey = `adTimers:${productKey}`;
    let previousTimers = {};
    try { previousTimers = (await chrome.storage.local.get(timerKey))[timerKey] || {}; } catch (_) { /* storage unavailable */ }
    modules.ad = TG.scamAds.analyze(document, { previousTimers, layout: TG.scamAds.LAYOUTS[layoutKey], jsonLd });
    const timerState = modules.ad.timerState;
    delete modules.ad.timerState;
    delete modules.ad.facts;
    if (productKey && Object.keys(timerState).length > 0) {
      chrome.storage.local.set({ [timerKey]: timerState }).catch(() => {});
    }

    modules.seller = isAmazon
      ? TG.sellerTrust.analyze(document)
      : TG.shopSeller.analyze(document, { platform: shopName, shopName: page.shop, jsonLd });
    delete modules.seller.facts;
  }
  if (page.isProduct) {
    modules.review = await TG.reviews.analyze(document);
  }

  let reported = false;
  if (onlineCheck) {
    modules.phishing = TG.phishing.applyOnlineCheck(modules.phishing, await onlineCheck, TG.config);
    reported = modules.phishing.online.reported;
    if (reported && !lookalike) {
      TG.showWarningBanner(
        "TrustGuard: this site is reported for phishing",
        ` ${window.location.hostname} is listed by ${modules.phishing.online.sources.join(", ")}. Do not sign in, enter card details or download anything here.`
      );
    }
  }

  const subScores = Object.fromEntries(
    Object.entries(modules).map(([key, result]) => [key, result.score])
  );
  const { score, gated, gateReason } = TG.computeTrustScore(subScores, { lookalike, reported });

  const report = {
    url: window.location.href,
    isProductPage: page.isProduct,
    isAmazonProductPage: isAmazon,
    shop: page.shop,
    lookalikeBrand: lookalike ? modules.phishing.lookalikeDetail.brand : null,
    trustScore: score,
    gated,
    gateReason,
    lookalike,
    reported,
    modules,
    latencyMs: Math.round(performance.now() - started),
    analyzedAt: new Date().toISOString()
  };

  console.debug("[TrustGuard]", report);
  chrome.runtime.sendMessage({ type: "TRUST_REPORT", report }).catch(() => {});
})();
