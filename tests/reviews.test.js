// Unit tests for the Fake Review Detector (extension side). Run with: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ctx = vm.createContext({});
ctx.self = ctx;
for (const file of ["src/shared/config.js", "src/shared/score.js", "src/modules/reviews.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ctx, { filename: file });
}
const { reviews, computeTrustScore } = ctx.TrustGuard;

// Minimal stand-in for a page. map: CSS selector -> [text, ...]
function fakeDoc(map) {
  return {
    querySelectorAll: (sel) => (map[sel] || []).map((text) => ({ textContent: text, contains: () => false }))
  };
}
const BODY = '[data-hook="review-body"]';
const REVIEWS = ["Works well after a month, but the cable is short.", "Great!!! Best ever!!!", "Decent quality for the price."];

function backend(data) {
  const calls = [];
  const predict = async (texts) => { calls.push(texts); return { ok: true, data }; };
  return { predict, calls };
}

test("review texts are cleaned and de-duplicated", () => {
  const doc = fakeDoc({
    [BODY]: ["  Good   kettle.\n Read more ", "The media could not be loaded. Nice lamp", "Good kettle.", ""],
    '[data-hook="cmps-review-body"]': ["Très bon produit Translate review to English"]
  });
  assert.deepStrictEqual([...reviews.extractReviews(doc)], ["Good kettle.", "Nice lamp", "Très bon produit"]);
});

test("French and Arabic Amazon page text is removed from reviews", () => {
  const doc = fakeDoc({
    [BODY]: ["Bonne qualité, livraison rapide. Lire la suite Signaler", "منتج ممتاز والتوصيل سريع اقرأ المزيد"]
  });
  assert.deepStrictEqual([...reviews.extractReviews(doc)], ["Bonne qualité, livraison rapide.", "منتج ممتاز والتوصيل سريع"]);
});

test("long reviews are cut and the count is capped", () => {
  const { MAX_REVIEWS, MAX_REVIEW_CHARS } = ctx.TrustGuard.config;
  const many = Array.from({ length: MAX_REVIEWS + 10 }, (_, i) => `Review number ${i} ` + "x".repeat(3000));
  const out = reviews.extractReviews(fakeDoc({ [BODY]: many }));
  assert.strictEqual(out.length, MAX_REVIEWS);
  assert.ok(out.every((t) => t.length <= MAX_REVIEW_CHARS));
});

test("only the review texts are sent to the backend", async () => {
  const { predict, calls } = backend({ status: "ok", review_score: 80, review_count: 3, reviews: [], scorer: "heuristic-v1" });
  await reviews.analyze(fakeDoc({ [BODY]: REVIEWS }), { predict });
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual([...calls[0]], REVIEWS);
  assert.ok(calls[0].every((t) => typeof t === "string"));
});

test("uses the backend ReviewScore and explains suspicious reviews", async () => {
  const { predict } = backend({
    status: "ok",
    review_score: 64,
    review_count: 3,
    scorer: "heuristic-v1",
    reviews: [
      { index: 0, fake_probability: 0.06, suspicious: false, reasons: ["Describes use over time"] },
      { index: 1, fake_probability: 0.93, suspicious: true, reasons: ["Very short and generic praise", "Many exclamation marks", "x"] },
      { index: 2, fake_probability: 0.1, suspicious: false, reasons: ["No warning signs found"] }
    ]
  });
  const r = await reviews.analyze(fakeDoc({ [BODY]: REVIEWS }), { predict });
  assert.strictEqual(r.status, "ok");
  assert.strictEqual(r.score, 64);
  const bad = r.signals.filter((s) => s.level === "bad").map((s) => s.text);
  assert.strictEqual(bad[0], "1 of 3 reviews look fake");
  assert.strictEqual(bad[1], '"\u2068Great!!! Best ever!!!\u2069" (93% fake): Very short and generic praise; Many exclamation marks');
});

test("all genuine: a good signal", async () => {
  const { predict } = backend({ status: "ok", review_score: 91, review_count: 3, reviews: [
    { index: 0, fake_probability: 0.1, suspicious: false, reasons: [] },
    { index: 1, fake_probability: 0.1, suspicious: false, reasons: [] },
    { index: 2, fake_probability: 0.1, suspicious: false, reasons: [] }
  ] });
  const r = await reviews.analyze(fakeDoc({ [BODY]: REVIEWS }), { predict });
  assert.strictEqual(r.signals[0].level, "good");
  assert.strictEqual(r.signals[0].text, "None of the 3 reviews look fake");
});

test("too few reviews: left out without calling the backend", async () => {
  const { predict, calls } = backend({});
  const r = await reviews.analyze(fakeDoc({ [BODY]: REVIEWS.slice(0, 2) }), { predict });
  assert.strictEqual(r.score, null);
  assert.strictEqual(r.status, "too-few");
  assert.strictEqual(calls.length, 0);
  assert.match(r.signals[0].text, /^Only 2 reviews on this page/);
});

test("no reviews at all", async () => {
  const r = await reviews.analyze(fakeDoc({}), { predict: async () => assert.fail("should not call") });
  assert.strictEqual(r.score, null);
  assert.strictEqual(r.status, "no-data");
});

test("backend says too few (blank texts dropped): left out", async () => {
  const { predict } = backend({ status: "too_few_reviews", review_score: null, review_count: 2, reviews: [] });
  const r = await reviews.analyze(fakeDoc({ [BODY]: REVIEWS }), { predict });
  assert.strictEqual(r.score, null);
  assert.strictEqual(r.status, "too-few");
});

test("backend offline, erroring or throwing: left out, not guessed", async () => {
  const doc = fakeDoc({ [BODY]: REVIEWS });
  for (const predict of [
    async () => ({ ok: false, error: "TypeError: Failed to fetch" }),
    async () => ({ ok: false, error: "HTTP 500" }),
    async () => null,
    async () => { throw new Error("Extension context invalidated"); }
  ]) {
    const r = await reviews.analyze(doc, { predict });
    assert.strictEqual(r.score, null);
    assert.strictEqual(r.status, "offline");
    assert.match(r.signals[0].text, /backend is offline/);
  }
});

test("ReviewScore counts for 50% of the Trust Score, and is left out when null", () => {
  const others = { phishing: 100, ad: 100, seller: 100 };
  assert.strictEqual(computeTrustScore({ ...others, review: 100 }).score, 100);
  assert.strictEqual(computeTrustScore({ ...others, review: 0 }).score, 50);
  assert.strictEqual(computeTrustScore({ ...others, review: 40 }).score, 70);
  assert.strictEqual(computeTrustScore({ ...others, review: null }).score, 100);
});
