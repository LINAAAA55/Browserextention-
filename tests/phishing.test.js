// Unit tests for the Phishing & URL Guard. Run with: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ctx = vm.createContext({ performance: { getEntriesByType: () => [] }, URL, URLSearchParams });
ctx.self = ctx;
for (const file of ["src/shared/config.js", "src/shared/score.js", "src/modules/phishing.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ctx, { filename: file });
}
const { phishing, computeTrustScore } = ctx.TrustGuard;
const loc = (href) => new URL(href);

test("official Amazon domains are recognised", () => {
  for (const h of ["www.amazon.com", "amazon.co.uk", "smile.amazon.de", "www.amazon.com.br",
                   "www.amazon.co.jp", "m.media-amazon.com", "amzn.to", "www.amazon.in"]) {
    assert.ok(phishing.isOfficialAmazonHost(h), h);
    assert.strictEqual(phishing.detectLookalike(h), null, h);
  }
});

test("lookalike domains are flagged", () => {
  const cases = {
    "amaz0n-deals.shop": "homoglyph",
    "www.amazon-deals.shop": "brand-in-domain",
    "amazon.com.secure-login.xyz": "brand-in-domain",
    "arnazon.com": "homoglyph",
    "amazn.com": "typo",
    "amzaon.net": "typo",
    "amazom-support.com": "typo",
    "xn--mazon-3ve.com": "homoglyph", // Cyrillic "а" + "mazon"
    "amzn-refund.top": "brand-in-domain",
    "amazon.verify.account-update.ru": "brand-in-domain"
  };
  for (const [host, kind] of Object.entries(cases)) {
    const r = phishing.detectLookalike(host);
    assert.ok(r, `${host} should be a lookalike`);
    assert.strictEqual(r.kind, kind, host);
  }
});

test("ordinary sites are not lookalikes", () => {
  for (const h of ["www.google.com", "amazing-deals.com", "github.com", "en.wikipedia.org",
                   "www.ebay.co.uk", "localhost", "192.168.0.1", "news.bbc.co.uk", "mazda.com"]) {
    assert.strictEqual(phishing.detectLookalike(h), null, h);
  }
});

test("punycode decoder", () => {
  assert.strictEqual(phishing.punycodeDecode("mnchen-3ya"), "münchen");
  assert.strictEqual(phishing.punycodeDecode("mazon-3ve"), "аmazon");
});

test("lookalike gets score 0 and caps Trust Score at 10", () => {
  const r = phishing.analyze(loc("https://amaz0n-deals.shop/login"), null);
  assert.strictEqual(r.lookalike, true);
  assert.strictEqual(r.score, 0);
  const t = computeTrustScore({ phishing: 95, review: 100, ad: 100, seller: 100 }, { lookalike: true });
  assert.strictEqual(t.score, 10);
  assert.strictEqual(t.gateReason, "lookalike");
});

test("genuine Amazon page over HTTPS scores 100", () => {
  const r = phishing.analyze(loc("https://www.amazon.com/dp/B000000000?ref=x&tag=" + "a".repeat(200)), null);
  assert.strictEqual(r.official, true);
  assert.strictEqual(r.score, 100);
});

test("URL heuristics on other sites", () => {
  const http = phishing.analyze(loc("http://example.com/"), null);
  assert.strictEqual(http.score, 60);

  const ip = phishing.analyze(loc("https://203.0.113.7/login"), null);
  assert.ok(ip.score <= 70);

  const at = phishing.analyze(loc("https://user@example.com/"), null);
  assert.ok(at.signals.some((s) => s.text.includes("@")));

  const redirect = phishing.analyze(loc("https://example.com/go?url=https://evil.example.net/x"), null);
  assert.ok(redirect.signals.some((s) => s.text.includes("points to another site")));

  const deep = phishing.analyze(loc("https://a.b.c.d.example.com/" + "x".repeat(160)), null);
  assert.ok(deep.score <= 75);
});

test("normal Trust Score without lookalike keeps the 30 cap rule", () => {
  assert.strictEqual(computeTrustScore({ phishing: 20, review: 100 }).score, 30);
  assert.strictEqual(computeTrustScore({ phishing: 100, review: 80 }).gated, false);
});
