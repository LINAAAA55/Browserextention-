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

test("other big shops: official domains and lookalikes", () => {
  for (const [host, shop] of Object.entries({
    "www.ebay.co.uk": "eBay", "www.walmart.com": "Walmart", "fr.aliexpress.com": "AliExpress",
    "www.etsy.com": "Etsy", "www.temu.com": "Temu", "www.zalando.de": "Zalando", "www.jumia.com.tn": "Jumia"
  })) {
    assert.strictEqual(phishing.officialShopOf(host), shop, host);
    assert.strictEqual(phishing.detectLookalike(host), null, host);
  }
  const cases = {
    "ebay-account-verify.com": ["eBay", "brand-in-domain"],
    "3bay.co": ["eBay", "homoglyph"],
    "walmrat.com": ["Walmart", "typo"],
    "wa1mart-deals.shop": ["Walmart", "homoglyph"],
    "aliexprss.com": ["AliExpress", "typo"],
    "aliexpress-sale.top": ["AliExpress", "brand-in-domain"],
    "etsy-outlet.store": ["Etsy", "brand-in-domain"],
    "temu-gift.xyz": ["Temu", "brand-in-domain"],
    "zalnado.com": ["Zalando", "typo"],
    "jumia-promo.online": ["Jumia", "brand-in-domain"]
  };
  for (const [host, [brand, kind]] of Object.entries(cases)) {
    const r = phishing.detectLookalike(host);
    assert.ok(r, `${host} should be a lookalike`);
    assert.deepStrictEqual([r.brand, r.kind], [brand, kind], host);
  }
});

test("short shop names only match as a whole word", () => {
  for (const h of ["betsy.com", "temuco.cl", "sheinfeld.org", "debay.fr", "patsy-shop.com", "walmer.co.uk"]) {
    assert.strictEqual(phishing.detectLookalike(h), null, h);
  }
});

test("a fake shop domain is named in the signal", () => {
  const r = phishing.analyze(loc("https://ebay-account-verify.com/login"), null);
  assert.strictEqual(r.score, 0);
  assert.ok(r.signals.some((s) => s.text.includes("not an official eBay domain")));
  assert.strictEqual(phishing.analyze(loc("https://www.walmart.com/ip/123"), null).shop, "Walmart");
});

test("PayPal, Carrefour and Tunisian shops: official domains and lookalikes", () => {
  for (const [host, shop] of Object.entries({
    "www.paypal.com": "PayPal", "paypal.me": "PayPal", "www.carrefour.tn": "Carrefour",
    "www.mytek.tn": "Mytek", "www.tunisianet.com.tn": "Tunisianet", "spacenet.tn": "SpaceNet", "megapc.tn": "MegaPC"
  })) {
    assert.strictEqual(phishing.officialShopOf(host), shop, host);
    assert.strictEqual(phishing.detectLookalike(host), null, host);
  }
  const cases = {
    "paypal-secure-login.com": ["PayPal", "brand-in-domain"],
    "paypa1.com": ["PayPal", "homoglyph"],
    "paypall.com": ["PayPal", "typo"],
    "carrefour-cadeau.com": ["Carrefour", "brand-in-domain"],
    "mytek-promo.online": ["Mytek", "brand-in-domain"],
    "tunisianet-soldes.shop": ["Tunisianet", "brand-in-domain"],
    "tunisiant.com": ["Tunisianet", "typo"],
    "spacenet.tn.verify-account.ru": ["SpaceNet", "brand-in-domain"],
    "jumia-tn.xyz": ["Jumia", "brand-in-domain"]
  };
  for (const [host, [brand, kind]] of Object.entries(cases)) {
    const r = phishing.detectLookalike(host);
    assert.ok(r, `${host} should be a lookalike`);
    assert.deepStrictEqual([r.brand, r.kind], [brand, kind], host);
  }
});

test("a brand name with no lure word is not a lookalike", () => {
  for (const h of ["amazon-trees.org", "amazonrainforest.org", "carrefour-des-arts.fr", "ebay-collectors-club.org"]) {
    assert.strictEqual(phishing.detectLookalike(h), null, h);
  }
  const r = phishing.analyze(loc("https://amazon-trees.org/"), null);
  assert.strictEqual(r.lookalike, false);
  assert.strictEqual(r.score, 90);
  assert.ok(r.signals.some((s) => s.text.includes('uses the name "amazon"')));
  // With a lure word, the same name is a lookalike again.
  assert.ok(phishing.detectLookalike("amazon-trees-giftcard.org"));
  assert.ok(phishing.detectLookalike("amazonsupport.com"));
});

test("only public web pages that are not official shops are checked online", () => {
  for (const h of ["https://evil.example.com/login", "http://amazon-trees.org/"]) {
    assert.strictEqual(phishing.shouldCheckOnline(loc(h)), true, h);
  }
  for (const h of ["https://www.amazon.com/dp/X", "http://localhost:3000/", "http://192.168.1.1/",
                   "http://10.0.0.5/admin", "http://printer.local/", "http://intranet/", "file:///tmp/a.html"]) {
    assert.strictEqual(phishing.shouldCheckOnline(loc(h)), false, h);
  }
});

test("online check: threat feed hit, URL model tiers, backend off", () => {
  const base = phishing.analyze(loc("https://example.com/"), null);
  const remote = (feeds, model) => ({ ok: true, data: { feeds, model } });
  const clean = { listed: false, sources: [], checked: ["OpenPhish", "PhishTank"], errors: [] };

  const listed = phishing.applyOnlineCheck(base, remote(
    { listed: true, sources: ["OpenPhish"], checked: ["OpenPhish"], errors: [] }, { probability: 0.2, reasons: [] }));
  assert.strictEqual(listed.score, 0);
  assert.strictEqual(listed.online.reported, true);
  assert.ok(listed.signals.some((s) => s.text === "Reported phishing site: listed by OpenPhish"));

  const high = phishing.applyOnlineCheck(base, remote(clean, { probability: 0.97, reasons: ["random-looking domain name"] }));
  assert.strictEqual(high.score, base.score - 35);
  assert.ok(high.signals.some((s) => s.level === "bad" && s.text === "URL model: 97% likely phishing: random-looking domain name"));
  assert.ok(high.signals.some((s) => s.text === "Not reported by OpenPhish, PhishTank"));

  assert.strictEqual(phishing.applyOnlineCheck(base, remote(clean, { probability: 0.8, reasons: [] })).score, base.score - 15);
  assert.strictEqual(phishing.applyOnlineCheck(base, remote(clean, { probability: 0.6, reasons: [] })).score, base.score);
  const skipped = phishing.applyOnlineCheck(base, remote(clean, { probability: null, skipped: "well-known site" }));
  assert.strictEqual(skipped.score, base.score);

  const off = phishing.applyOnlineCheck(base, { ok: false });
  assert.strictEqual(off.score, base.score);
  assert.strictEqual(off.online.checked, false);
  assert.ok(off.signals.some((s) => s.text.includes("backend not running")));
});

test("a page reported by a threat feed caps the Trust Score at 10", () => {
  const t = computeTrustScore({ phishing: 0, review: 100, ad: 100, seller: 100 }, { reported: true });
  assert.strictEqual(t.score, 10);
  assert.strictEqual(t.gateReason, "reported");
});
