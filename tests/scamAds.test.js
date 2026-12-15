// Unit tests for the Scam Ad Detector. Run with: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ctx = vm.createContext({ URL, URLSearchParams });
ctx.self = ctx;
for (const file of ["src/shared/config.js", "src/shared/score.js", "src/modules/phishing.js", "src/modules/scamAds.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ctx, { filename: file });
}
const { scamAds, computeTrustScore } = ctx.TrustGuard;

// Minimal stand-in for a page. map: CSS selector -> { text, links: [href, ...] }.
function node({ text = "", links = [] }) {
  return {
    textContent: text,
    contains: () => false,
    querySelectorAll: (sel) => (sel === "a[href]" ? links.map((href) => ({ getAttribute: () => href })) : [])
  };
}
function fakeDoc(map) {
  const nodes = Object.fromEntries(Object.entries(map).map(([sel, v]) => [sel, node(typeof v === "string" ? { text: v } : v)]));
  return {
    baseURI: "https://www.amazon.com/dp/B0TEST1234",
    querySelector: (sel) => nodes[sel] || null,
    querySelectorAll: (sel) => (nodes[sel] ? [nodes[sel]] : [])
  };
}
const TITLE = "#productTitle";
const BULLETS = "#feature-bullets";
const PRICE = "#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen";
const LIST = "#corePriceDisplay_desktop_feature_div .basisPrice .a-offscreen";
const SAVINGS = "#corePriceDisplay_desktop_feature_div .savingsPercentage";
const AD = "[cel_widget_id*='sp_detail']";
const DEAL = "#dealBadge_feature_div";
const texts = (r, level) => r.signals.filter((s) => s.level === level).map((s) => s.text);

test("prices in US and European formats", () => {
  assert.strictEqual(scamAds.parsePrice("$1,299.99"), 1299.99);
  assert.strictEqual(scamAds.parsePrice("1.299,99 €"), 1299.99);
  assert.strictEqual(scamAds.parsePrice("12,99 €"), 12.99);
  assert.strictEqual(scamAds.parsePrice("£24.50"), 24.5);
  assert.strictEqual(scamAds.parsePrice("¥1,980"), 1980);
  assert.strictEqual(scamAds.parsePrice("Currently unavailable"), null);
});

test("countdown timers are read, delivery times are not", () => {
  assert.strictEqual(scamAds.parseCountdown("Hurry! Offer ends in 02:13:45").seconds, 2 * 3600 + 13 * 60 + 45);
  assert.strictEqual(scamAds.parseCountdown("Deal ends in 5h 12m 3s").seconds, 5 * 3600 + 12 * 60 + 3);
  assert.strictEqual(scamAds.parseCountdown("00:09:59 left at this price").seconds, 599);
  assert.strictEqual(scamAds.parseCountdown("Se termine dans 1 jour 3 heures").seconds, 27 * 3600);
  assert.strictEqual(scamAds.parseCountdown("FREE delivery Tuesday, order within 10:30"), null);
  assert.strictEqual(scamAds.parseCountdown("Arrives by 10:30 AM"), null);
});

test("discount claims and urgency wording", () => {
  assert.strictEqual(scamAds.findDiscountClaim("MEGA SALE 90% OFF today").percent, 90);
  assert.strictEqual(scamAds.findDiscountClaim("Save up to 85% on all models").percent, 85);
  assert.strictEqual(scamAds.findDiscountClaim("Promo -95% sur tout").percent, 95);
  assert.strictEqual(scamAds.findDiscountClaim("100% cotton, 20% stronger"), null);

  const u = scamAds.findUrgency("Hurry, only 3 left! Limited time offer, don't miss out. 25 people are viewing this.");
  assert.deepStrictEqual([...u.map((x) => x.label)], ["hurry", "limited time offer", "only N left", "don't miss out", "N people viewing"]);
  assert.strictEqual(scamAds.findUrgency("Stainless steel water bottle, 750 ml, keeps drinks cold for 24 hours").length, 0);
  assert.strictEqual(scamAds.findUrgency("Dépêchez-vous, plus que 2 en stock").length, 1);
});

test("ad destinations: Amazon redirects stay on Amazon, others leave", () => {
  assert.strictEqual(scamAds.adDestination("/sspa/click?ie=UTF8&url=%2Fdp%2FB0ABCDEF12%2Fref%3Dsr_1"), null);
  assert.strictEqual(scamAds.adDestination("https://aax-us-east.amazon-adsystem.com/x/c/abc/https://www.amazon.com/dp/B0ABCDEF12"), null);
  assert.strictEqual(scamAds.adDestination("https://cheap-deals.shop/item"), "cheap-deals.shop");
  assert.strictEqual(scamAds.adDestination("/sspa/click?url=https%3A%2F%2Fbest-brand-outlet.xyz%2Fsale"), "best-brand-outlet.xyz");
  assert.strictEqual(scamAds.adDestination("https://aax-us-east.amazon-adsystem.com/x/c/abc/https://promo-store.top/x"), "promo-store.top");
});

test("clean listing scores 100", () => {
  const r = scamAds.analyze(fakeDoc({
    [TITLE]: "Stainless Steel Water Bottle, 750 ml",
    [BULLETS]: "Keeps drinks cold for 24 hours. Leak-proof lid.",
    [PRICE]: "$18.99", [LIST]: "$24.99", [SAVINGS]: "-24%",
    [AD]: { text: "Sponsored: Insulated Tumbler", links: ["/sspa/click?url=%2Fdp%2FB0ABCDEF12"] }
  }));
  assert.strictEqual(r.score, 100);
  assert.ok(texts(r, "good").includes("Discount of 24% is within a normal range"));
  assert.ok(texts(r, "good").includes("All sponsored ads on the page (1) stay on Amazon"));
});

test("scam listing drops, with every reason listed", () => {
  const r = scamAds.analyze(fakeDoc({
    [TITLE]: "Wireless Earbuds Pro - 90% OFF TODAY ONLY",
    [BULLETS]: "Hurry! Offer ends in 00:14:59. Only 2 left!",
    [PRICE]: "$9.99", [LIST]: "$149.99", [SAVINGS]: "-93%",
    [AD]: { text: "Sponsored", links: ["https://earbuds-outlet.shop/buy"] }
  }));
  const bad = texts(r, "bad");
  // 100 - 25 (seller timer) - 30 (93% off) - 20 (claims 90% off) - 25 (4 urgency phrases) - 20 (external ad) < 0
  assert.strictEqual(r.score, 0);
  assert.ok(bad.some((t) => t.startsWith("Countdown timer in the seller's or advertiser's own text") && t.endsWith("(−25)")));
  assert.ok(bad.includes("Extreme discount: 93% off (149.99 → 9.99) (−30)"));
  assert.ok(bad.some((t) => t.startsWith("Claims 90% off in the listing text") && t.endsWith("(−20)")));
  assert.ok(bad.some((t) => t.startsWith("Pressure wording in the listing: 4 phrases") && t.endsWith("(−25)")));
  assert.ok(bad.includes("Sponsored ad links leave Amazon (earbuds-outlet.shop) (−20)"));
});

test("discount thresholds", () => {
  const at = (list, price) => scamAds.analyze(fakeDoc({ [TITLE]: "Desk lamp", [PRICE]: price, [LIST]: list }));
  assert.strictEqual(at("$100.00", "$50.00").score, 100); // 50% off: normal
  assert.strictEqual(at("$100.00", "$25.00").score, 90); // 75% off: unusually large (−10)
  assert.strictEqual(at("$100.00", "$15.00").score, 70); // 85% off: extreme (−30)
});

test("savings badge that does not match the prices", () => {
  const r = scamAds.analyze(fakeDoc({ [TITLE]: "Desk lamp", [PRICE]: "$40.00", [LIST]: "$50.00", [SAVINGS]: "-60%" }));
  // badge 60% vs real 20%: 100 - 10 (mismatch)
  assert.strictEqual(r.score, 90);
  assert.ok(texts(r, "bad").includes("Shown discount (60%) does not match the prices (20%) (−10)"));
});

test("Amazon's own deal timer is not penalised, but a restarted one is", () => {
  const doc = fakeDoc({ [TITLE]: "Desk lamp", [PRICE]: "$20.00", [DEAL]: "Limited time deal. Ends in 03:00:00" });
  const t0 = Date.UTC(2026, 11, 15, 10, 0, 0);

  const first = scamAds.analyze(doc, { now: t0 });
  assert.strictEqual(first.score, 100);
  assert.ok(texts(first, "info").some((t) => t.startsWith("Amazon deal timer: ends in 3 h 0 min")));

  // Ten minutes later a real timer shows 2:50:00, so the end time is the same.
  const later = scamAds.analyze(fakeDoc({ [TITLE]: "Desk lamp", [PRICE]: "$20.00", [DEAL]: "Ends in 02:50:00" }),
    { now: t0 + 10 * 60 * 1000, previousTimers: first.timerState });
  assert.strictEqual(later.score, 100);

  // Ten minutes later it shows 3:00:00 again: restarted.
  const reset = scamAds.analyze(doc, { now: t0 + 10 * 60 * 1000, previousTimers: first.timerState });
  assert.strictEqual(reset.score, 65);
  assert.ok(texts(reset, "bad").includes("Countdown timer restarted after reload: the deadline is fake (−35)"));
  assert.deepStrictEqual({ ...reset.timerState.amazon }, { endAt: first.timerState.amazon.endAt, reset: true });

  // Once caught, it stays flagged on later visits.
  const again = scamAds.analyze(doc, { now: t0 + 20 * 60 * 1000, previousTimers: reset.timerState });
  assert.strictEqual(again.score, 65);
});

test("ads with urgency or an extreme claim count too", () => {
  const r = scamAds.analyze(fakeDoc({
    [TITLE]: "Desk lamp",
    [AD]: { text: "Sponsored · Last chance! Up to 95% off designer lamps", links: ["/sspa/click?url=%2Fdp%2FB0ABCDEF12"] }
  }));
  // 100 - 20 (95% claim in an ad) - 10 (1 urgency phrase)
  assert.strictEqual(r.score, 70);
  assert.ok(texts(r, "bad").some((t) => t.startsWith("Claims 95% off in a sponsored ad")));
  assert.ok(texts(r, "bad").some((t) => t.startsWith("Pressure wording in the sponsored ads: 1 phrase")));
});

test("nothing readable: excluded from the Trust Score", () => {
  const r = scamAds.analyze(fakeDoc({}));
  assert.strictEqual(r.score, null);
  assert.strictEqual(r.status, "no-data");
});

test("AdScore counts for 15% of the Trust Score", () => {
  const base = { review: 80, phishing: 80, seller: 80 };
  assert.strictEqual(computeTrustScore({ ...base, ad: 80 }).score, 80);
  assert.strictEqual(computeTrustScore({ ...base, ad: 0 }).score, 68); // 80 - 0.15 * 80
});
