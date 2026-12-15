// Unit tests for the Seller Trust Signals module. Run with: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ctx = vm.createContext({});
ctx.self = ctx;
for (const file of ["src/shared/config.js", "src/shared/score.js", "src/modules/sellerTrust.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ctx, { filename: file });
}
const { sellerTrust, computeTrustScore } = ctx.TrustGuard;

// Minimal stand-in for a page: maps a CSS selector to the text of the element it finds.
function fakeDoc(map, fuzzy = []) {
  return {
    querySelector: (sel) => (sel in map ? { textContent: map[sel] } : null),
    querySelectorAll: () => fuzzy.map((t) => ({ textContent: t }))
  };
}
const SOLD = "#merchantInfoFeature_feature_div .offer-display-feature-text-message";
const SHIPS = "#fulfillerInfoFeature_feature_div .offer-display-feature-text-message";
const RETURNS = "#returnsInfoFeature_feature_div .offer-display-feature-text-message";
const RATING = "#merchantInfoFeature_feature_div";

test("seller rating text is parsed", () => {
  const r = sellerTrust.parseSellerRating("95% positive over last 12 months (1,234 ratings)");
  assert.deepStrictEqual({ ...r }, { percent: 95, count: 1234, newSeller: false });
  assert.strictEqual(sellerTrust.parseSellerRating("(12.345 Bewertungen) 98 % positiv in den letzten 12 Monaten").count, 12345);
  assert.strictEqual(sellerTrust.parseSellerRating("Just launched").newSeller, true);
  assert.strictEqual(sellerTrust.parseSellerRating("4.5 out of 5 stars 8,000 ratings"), null); // product rating, not seller
});

test("Amazon seller names", () => {
  for (const n of ["Amazon", "Amazon.com", "Amazon.co.uk", "Amazon EU S.à r.l.", "Amazon.com Services LLC", "Amazon Resale"]) {
    assert.ok(sellerTrust.isAmazonSeller(n), n);
  }
  for (const n of ["AmazingDeals", "Best Amazon Deals Store", "TechZone"]) {
    assert.ok(!sellerTrust.isAmazonSeller(n), n);
  }
});

test("return policy wording", () => {
  assert.strictEqual(sellerTrust.classifyReturns("Returnable until Jan 31, 2027"), "amazon");
  assert.strictEqual(sellerTrust.classifyReturns("FREE 30-day refund/replacement"), "amazon");
  assert.strictEqual(sellerTrust.classifyReturns("Seller's return policy"), "seller");
  assert.strictEqual(sellerTrust.classifyReturns("This item is non-returnable"), "none");
});

test("sold and shipped by Amazon scores 100", () => {
  const r = sellerTrust.analyze(fakeDoc({ [SOLD]: "Amazon.com", [SHIPS]: "Amazon.com", [RETURNS]: "Returnable until Jan 31, 2027" }));
  assert.strictEqual(r.score, 100);
  assert.ok(r.signals.some((s) => s.text === "Sold by Amazon"));
});

test("strong FBA seller stays high", () => {
  const r = sellerTrust.analyze(fakeDoc({
    [SOLD]: "TechZone", [SHIPS]: "Amazon", [RETURNS]: "FREE 30-day refund/replacement",
    [RATING]: "Sold by TechZone 97% positive over last 12 months (25,310 ratings)"
  }));
  assert.strictEqual(r.score, 100);
  assert.strictEqual(r.facts.fulfilledByAmazon, true);
});

test("weak merchant-fulfilled seller drops, with reasons", () => {
  const r = sellerTrust.analyze(fakeDoc({
    [SOLD]: "QuickShipDeals", [SHIPS]: "QuickShipDeals", [RETURNS]: "Non-returnable",
    [RATING]: "84% positive over last 12 months (37 ratings)"
  }));
  // 100 - 25 (84%) - 15 (37 ratings) - 10 (seller ships) - 15 (non-returnable)
  assert.strictEqual(r.score, 35);
  const bad = r.signals.filter((s) => s.level === "bad").map((s) => s.text);
  assert.ok(bad.includes("Low seller rating: 84% positive (−25)"));
  assert.ok(bad.includes("Only 37 seller ratings (−15)"));
  assert.ok(bad.includes("Shipped by the seller, not by Amazon (−10)"));
  assert.ok(bad.includes("Item cannot be returned (−15)"));
});

test("new seller with no ratings", () => {
  const r = sellerTrust.analyze(fakeDoc({ [SOLD]: "NewShop", [SHIPS]: "NewShop" }, ["Just launched"]));
  // 100 - 30 (new) - 10 (seller ships) - 5 (no return policy)
  assert.strictEqual(r.score, 55);
});

test("legacy one-line merchant info", () => {
  const amazon = sellerTrust.extract(fakeDoc({ "#merchant-info": "Ships from and sold by Amazon.com." }));
  assert.strictEqual(amazon.soldByAmazon, true);
  assert.strictEqual(amazon.fulfilledByAmazon, true);

  const fba = sellerTrust.extract(fakeDoc({ "#merchant-info": "Sold by GadgetHub and Fulfilled by Amazon." }));
  assert.strictEqual(fba.sellerName, "GadgetHub");
  assert.strictEqual(fba.soldByAmazon, false);
  assert.strictEqual(fba.fulfilledByAmazon, true);
});

test("older tabular buy box", () => {
  const f = sellerTrust.extract(fakeDoc({
    '.tabular-buybox-text[tabular-attribute-name="Sold by"]': "GadgetHub",
    '.tabular-buybox-text[tabular-attribute-name="Ships from"]': "Amazon",
    '.tabular-buybox-text[tabular-attribute-name="Returns"]': "Eligible for Return, Refund or Replacement within 30 days of receipt"
  }));
  assert.strictEqual(f.fulfilledByAmazon, true);
  assert.strictEqual(f.returns, "amazon");
});

test("no seller details: excluded from the Trust Score", () => {
  const r = sellerTrust.analyze(fakeDoc({}));
  assert.strictEqual(r.score, null);
  assert.strictEqual(computeTrustScore({ phishing: 100, seller: r.score, review: 50, ad: 50 }).score,
                     computeTrustScore({ phishing: 100, review: 50, ad: 50 }).score);
});

test("SellerScore counts for 15% of the Trust Score", () => {
  const base = { review: 80, phishing: 80, ad: 80 };
  assert.strictEqual(computeTrustScore({ ...base, seller: 80 }).score, 80);
  assert.strictEqual(computeTrustScore({ ...base, seller: 0 }).score, 68); // 80 - 0.15 * 80
});
