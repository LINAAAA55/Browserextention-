// Unit tests for the combined Trust Score explanation shown in the popup.
// Run with: node --test tests/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ctx = vm.createContext({});
ctx.self = ctx;
for (const file of ["src/shared/config.js", "src/shared/score.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ctx, { filename: file });
}
const { explainTrustScore, trustVerdict, computeTrustScore } = ctx.TrustGuard;

const ok = (score, ...bad) => ({
  score,
  signals: [...bad.map((text) => ({ level: "bad", text })), { level: "good", text: "Looks fine" }]
});

test("verdict badge follows the score colours", () => {
  assert.strictEqual(trustVerdict(85).level, "good");
  assert.strictEqual(trustVerdict(70).level, "good");
  assert.strictEqual(trustVerdict(69).level, "mid");
  assert.strictEqual(trustVerdict(40).level, "mid");
  assert.strictEqual(trustVerdict(39).level, "bad");
  assert.strictEqual(trustVerdict(null).level, "none");
});

test("explanation score matches computeTrustScore", () => {
  const modules = { review: ok(60, "4 of 10 reviews look fake"), phishing: ok(100), ad: ok(70, "Urgency wording (−30)"), seller: ok(90) };
  const e = explainTrustScore(modules);
  assert.strictEqual(e.score, computeTrustScore({ review: 60, phishing: 100, ad: 70, seller: 90 }).score);
  assert.strictEqual(e.score, 74); // 30 + 20 + 10.5 + 13.5 = 74
  assert.strictEqual(e.verdict.level, "good");
});

test("each detector gets its share and the points it cost", () => {
  const e = explainTrustScore({ review: ok(60, "4 of 10 reviews look fake"), phishing: ok(100), ad: ok(70, "Urgency (−30)"), seller: ok(90) });
  const by = Object.fromEntries(e.detectors.map((d) => [d.key, d]));
  assert.strictEqual(by.review.share, 0.5);
  assert.strictEqual(by.review.pointsLost, 20);
  assert.strictEqual(by.ad.pointsLost, 4.5);
  assert.strictEqual(by.phishing.pointsLost, 0);
  assert.strictEqual(by.phishing.summary, "Looks fine");
  assert.strictEqual(by.review.summary, "4 of 10 reviews look fake");
});

test("reasons list the costliest detectors first", () => {
  const e = explainTrustScore({ review: ok(60, "4 of 10 reviews look fake"), phishing: ok(100), ad: ok(70, "Urgency (−30)"), seller: ok(90) });
  assert.strictEqual(e.reasons.length, 2); // seller has no problem text
  assert.match(e.reasons[0], /^Fake reviews \(−20\)/);
  assert.match(e.reasons[1], /^Scam ads \(−5\)/);
});

test("detectors that did not run are left out and the shares rescaled", () => {
  const e = explainTrustScore({
    phishing: ok(80, "No HTTPS"),
    review: { score: null, signals: [{ level: "info", text: "Backend offline" }] }
  });
  const by = Object.fromEntries(e.detectors.map((d) => [d.key, d]));
  assert.strictEqual(by.phishing.share, 1);
  assert.strictEqual(by.review.counted, false);
  assert.strictEqual(by.review.summary, "Backend offline");
  assert.strictEqual(by.ad.summary, "Did not run on this page");
  assert.strictEqual(e.score, 80);
});

test("several problems are summed up with the worst first", () => {
  const e = explainTrustScore({ seller: ok(50, "No contact page (−10)", "No return policy (−15)") });
  assert.strictEqual(e.detectors.find((d) => d.key === "seller").summary, "2 problems, worst: No contact page (−10)");
});

test("a cap is the first reason and keeps the raw score", () => {
  const e = explainTrustScore(
    { phishing: ok(0, "Lookalike domain"), review: ok(90), ad: ok(90), seller: ok(90) },
    { lookalike: true, lookalikeBrand: "Amazon" }
  );
  assert.strictEqual(e.score, 10);
  assert.strictEqual(e.rawScore, 72);
  assert.strictEqual(e.gateReason, "lookalike");
  assert.match(e.reasons[0], /imitates Amazon: score capped at 10/);
  assert.strictEqual(e.verdict.level, "bad");
});

test("no detector with a score gives no verdict", () => {
  const e = explainTrustScore({});
  assert.strictEqual(e.score, null);
  assert.strictEqual(e.verdict.level, "none");
  assert.strictEqual(e.reasons.length, 0);
});

test("reasons show Trust Score points, not the detector's own deduction", () => {
  const e = explainTrustScore({ ad: ok(65, "Countdown timer restarts on reload (−35)"), phishing: ok(100) });
  assert.strictEqual(e.reasons[0], "Scam ads (−15): Countdown timer restarts on reload");
});
