// Unit tests for the ad and seller checks outside Amazon. Run with: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ctx = vm.createContext({ URL, URLSearchParams });
ctx.self = ctx;
for (const file of ["src/shared/config.js", "src/shared/score.js", "src/modules/scamAds.js", "src/modules/shopSeller.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ctx, { filename: file });
}
const { scamAds, shopSeller } = ctx.TrustGuard;
const { LAYOUTS } = scamAds;

// Minimal stand-in for a page.
//  map: selector -> text (or [text, ...])   links: [[href, text], ...]   body: whole page text
function fakeDoc({ map = {}, links = [], body = "" } = {}) {
  const node = (text) => ({ textContent: text, contains: () => false });
  const linkNodes = links.map(([href, text]) => ({ textContent: text || "", getAttribute: () => href }));
  const allText = [body, ...Object.values(map).flat()].join(" ");
  return {
    body: { textContent: allText },
    baseURI: "https://shop.example/products/x",
    querySelector: (sel) => (sel in map ? node([].concat(map[sel])[0]) : null),
    querySelectorAll: (sel) => (sel === "a[href]" ? linkNodes : sel in map ? [].concat(map[sel]).map(node) : [])
  };
}
const texts = (r, level) => r.signals.filter((s) => s.level === level).map((s) => s.text);

// ---------------------------------------------------------------------------
// Ads on independent shops
// ---------------------------------------------------------------------------

test("independent shop: countdown widget, fake discount and pressure widgets", () => {
  const doc = fakeDoc({ map: {
    h1: "Wireless earbuds",
    "[class*='countdown' i]": "Sale ends in 00 : 14 : 59",
    "[class*='visitor' i]": "27 people are viewing this right now",
    "[class*='stock-count' i]": "Hurry! Only 3 left",
    ".price-item--sale": "$9.99",
    ".price-item--regular": "$99.99"
  } });
  const r = scamAds.analyze(doc, { layout: LAYOUTS.shop, now: 0 });
  const bad = texts(r, "bad");
  assert.ok(bad.some((t) => t.startsWith('Countdown timer on the shop\'s page ("Sale ends in 00 : 14 : 59")')), bad.join("\n"));
  assert.ok(bad.some((t) => t.startsWith("Extreme discount: 90% off")));
  assert.ok(bad.some((t) => t.startsWith("Pressure wording in the listing: 3 phrases")));
  // 100 - 25 (timer) - 30 (90% off) - 25 (3 phrases)
  assert.strictEqual(r.score, 20);
});

test("bare countdown digits count only inside a countdown widget", () => {
  assert.strictEqual(scamAds.parseCountdown("02 : 13 : 45"), null);
  assert.strictEqual(scamAds.parseCountdown("02 : 13 : 45", { widget: true }).seconds, 2 * 3600 + 13 * 60 + 45);
  assert.strictEqual(scamAds.parseCountdown("1 Day 02 Hours 13 Minutes", { widget: true }).seconds, 86400 + 2 * 3600 + 13 * 60);
  const r = scamAds.analyze(fakeDoc({ map: { h1: "Lamp", "[class*='countdown' i]": "02 : 13 : 45" } }), { layout: LAYOUTS.shop });
  assert.strictEqual(r.score, 75);
});

test("a restarting shop countdown is caught on the next visit", () => {
  const doc = fakeDoc({ map: { h1: "Lamp", "[class*='countdown' i]": "Offer ends in 00:15:00" } });
  const first = scamAds.analyze(doc, { layout: LAYOUTS.shop, now: 0 });
  const again = scamAds.analyze(doc, { layout: LAYOUTS.shop, now: 10 * 60 * 1000, previousTimers: first.timerState });
  assert.ok(texts(again, "bad").some((t) => t.startsWith("Countdown timer restarted after reload")));
});

test("calm independent shop with a JSON-LD price keeps 100", () => {
  const doc = fakeDoc({ map: { h1: "Ceramic mug", "[itemprop='description']": "Hand-made stoneware mug, 350 ml." } });
  const r = scamAds.analyze(doc, { layout: LAYOUTS.shop, jsonLd: [{ "@type": "Offer", price: "18.00" }] });
  assert.strictEqual(r.score, 100);
  assert.strictEqual(r.facts.price, 18);
});

test("marketplace deal timers are the platform's, not the seller's", () => {
  const doc = fakeDoc({ map: { "[data-pl='product-title']": "Phone case", "[class*='countdown' i]": "Ends in 05:00:00" } });
  const r = scamAds.analyze(doc, { layout: LAYOUTS.aliexpress, now: 0 });
  assert.strictEqual(r.score, 100);
  assert.ok(texts(r, "info").some((t) => t.startsWith("AliExpress deal timer: ends in 5 h 0 min")));
});

test("eBay layout: strikethrough price", () => {
  const r = scamAds.analyze(fakeDoc({ map: {
    ".x-item-title__mainTitle": "Smart watch",
    ".x-price-primary": "US $12.00",
    ".x-additional-info .ux-textspans--STRIKETHROUGH": "US $150.00"
  } }), { layout: LAYOUTS.ebay });
  assert.ok(texts(r, "bad").some((t) => t.startsWith("Extreme discount: 92% off")));
});

// ---------------------------------------------------------------------------
// Marketplace sellers
// ---------------------------------------------------------------------------

test("eBay: established seller who accepts returns", () => {
  const r = shopSeller.analyze(fakeDoc({ map: {
    ".x-sellercard-atf__info__about-seller": "techzone_outlet (12,345)",
    ".x-sellercard-atf": "techzone_outlet (12,345) 99.6% positive feedback Contact seller",
    ".x-returns-minview": "30 days returns. Buyer pays for return shipping."
  }, body: "eBay Money Back Guarantee" }), { platform: "eBay" });
  assert.strictEqual(r.score, 100);
  assert.deepStrictEqual([...texts(r, "good")], ["Seller rating 99.6% positive", "12,345 seller ratings", "Seller accepts returns"]);
  assert.ok(texts(r, "info").includes("eBay seller: techzone_outlet"));
  assert.ok(texts(r, "info").includes("Covered by eBay's buyer protection"));
});

test("eBay: new seller, no returns", () => {
  const r = shopSeller.analyze(fakeDoc({ map: {
    ".x-sellercard-atf__info__about-seller": "deals4u_2026 (3)",
    ".x-sellercard-atf": "deals4u_2026 (3) 100% positive feedback",
    ".x-returns-minview": "Seller does not accept returns"
  } }), { platform: "eBay" });
  // 100 - 25 (3 ratings) - 15 (no returns)
  assert.strictEqual(r.score, 60);
  assert.ok(texts(r, "bad").includes("Only 3 seller ratings (−25)"));
});

test("Etsy: star rating and sales", () => {
  const r = shopSeller.analyze(fakeDoc({ map: {
    "#listing-page-cart a[href*='/shop/']": "CozyKnitsStudio",
    "#listing-page-cart": "CozyKnitsStudio 4.9 out of 5 stars 23,456 sales",
    "[data-appears-component-name='shipping_and_policies']": "Returns & exchanges accepted within 30 days"
  } }), { platform: "Etsy" });
  assert.strictEqual(r.score, 100);
  assert.ok(texts(r, "good").includes("23,456 seller sales"));
  const few = shopSeller.analyze(fakeDoc({ map: {
    "#listing-page-cart": "NewShop 4.2 out of 5 stars 12 sales",
    "[data-appears-component-name='shipping_and_policies']": "Returns & exchanges not accepted"
  } }), { platform: "Etsy" });
  // 100 - 10 (no name) - 25 (4.2 stars = 84%) - 25 (12 sales) - 15 (no returns)
  assert.strictEqual(few.score, 25);
});

test("AliExpress: low positive feedback, no count needed", () => {
  const r = shopSeller.analyze(fakeDoc({ map: {
    "[class*='store-info--name' i]": "Best Gadget Store",
    "[class*='store-info' i]": "Best Gadget Store 86.4% Positive feedback 1.2K Followers",
    "[class*='service--wrap' i]": "Free returns within 15 days"
  }, body: "Buyer protection" }), { platform: "AliExpress" });
  // 100 - 25 (86.4%)
  assert.strictEqual(r.score, 75);
  assert.ok(texts(r, "bad").includes("Low seller rating: 86.4% positive (−25)"));
});

// ---------------------------------------------------------------------------
// Independent shops
// ---------------------------------------------------------------------------

test("independent shop that shows a real business keeps 100", () => {
  const r = shopSeller.analyze(fakeDoc({
    links: [["/pages/contact", "Contact us"], ["/policies/refund-policy", "Refund policy"], ["/policies/terms-of-service", "Terms of service"],
      ["/policies/privacy-policy", "Privacy policy"], ["/pages/about-us", "Our story"], ["mailto:hello@lumen.example", "hello@lumen.example"]]
  }), { shopName: "Lumen Store", jsonLd: [{ "@type": "Organization", address: { streetAddress: "1 Main St" } }] });
  assert.strictEqual(r.score, 100);
  assert.ok(texts(r, "good").includes("Contact details shown (email, address)"));
});

test("scam shop: WhatsApp only, gift cards, all sales final", () => {
  const r = shopSeller.analyze(fakeDoc({
    links: [["/", "Home"], ["https://wa.me/123456", "Chat with us"]],
    body: "Payment accepted by gift card or Bitcoin only. All sales are final."
  }), { shopName: "mega-deals" });
  const bad = texts(r, "bad");
  // 100 - 15 (no details) - 10 (WhatsApp only) - 10 (no contact page) - 15 (no returns) - 5 - 5 - 30 (payment)
  assert.strictEqual(r.score, 10, bad.join("\n"));
  assert.ok(bad.includes("Only reachable through WhatsApp or Telegram (−10)"));
  assert.ok(bad.some((t) => t.startsWith('Asks for payment that cannot be refunded ("Payment accepted by gift card')));
  assert.ok(bad.includes("Says items cannot be returned or refunded (−15)"));
});

test("no readable page: excluded", () => {
  assert.strictEqual(shopSeller.analyze(fakeDoc(), {}).score, null);
  assert.strictEqual(shopSeller.analyze(fakeDoc(), { platform: "eBay" }).score, null);
});
