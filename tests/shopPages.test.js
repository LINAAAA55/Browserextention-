// Unit tests for product page detection and review reading on any shop. Run with: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ctx = vm.createContext({ performance: { getEntriesByType: () => [] }, URL, URLSearchParams });
ctx.self = ctx;
for (const file of ["src/shared/config.js", "src/modules/phishing.js", "src/modules/productPage.js", "src/modules/reviews.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ctx, { filename: file });
}
const { productPage, reviews } = ctx.TrustGuard;

// Minimal stand-in for a page.
//  jsonLd: [object, ...]   meta: { "og:type": "product", ... }
//  nodes: { selector: [text, ...] }   nested: { selector: [{ text, inner: [selector] }] }
function el(text, matches = [], opts = {}) {
  return {
    textContent: text,
    contains: (other) => (opts.children || []).includes(other),
    closest: (sel) => (opts.inForm && /form/.test(sel) ? {} : null),
    _matches: matches
  };
}
function fakeDoc({ jsonLd = [], meta = {}, nodes = {}, elements = [] } = {}) {
  const scripts = jsonLd.map((obj) => ({ textContent: typeof obj === "string" ? obj : JSON.stringify(obj) }));
  return {
    querySelector(sel) {
      const m = /meta\[property="([^"]+)"\]/.exec(sel);
      if (m && meta[m[1]] !== undefined) return { getAttribute: () => meta[m[1]] };
      if (sel.startsWith("[itemtype") && nodes.__productMicrodata) return {};
      return null;
    },
    querySelectorAll(sel) {
      if (sel.startsWith("script")) return scripts;
      const direct = (nodes[sel] || []).map((t) => el(t));
      const custom = elements.filter((e) => e._matches.includes(sel));
      return [...direct, ...custom];
    }
  };
}
const loc = (href) => new URL(href);

test("Amazon product pages are still recognised by URL", () => {
  const r = productPage.detect(loc("https://www.amazon.de/dp/B0TEST1234"), fakeDoc());
  assert.deepStrictEqual({ ...r }, { isProduct: true, platform: "amazon", source: "url", shop: "Amazon" });
  assert.strictEqual(productPage.detect(loc("https://www.amazon.com/s?k=lamp"), fakeDoc()).isProduct, false);
});

test("any shop: JSON-LD Product, also inside @graph and with a type list", () => {
  const shopify = fakeDoc({ jsonLd: [{ "@context": "https://schema.org", "@type": "Product", name: "Lamp" }], meta: { "og:site_name": "Lumen Store" } });
  assert.deepStrictEqual({ ...productPage.detect(loc("https://lumen-store.com/products/lamp"), shopify) },
    { isProduct: true, platform: "shop", source: "json-ld", shop: "Lumen Store" });

  const yoast = fakeDoc({ jsonLd: [{ "@graph": [{ "@type": "WebPage" }, { "@type": ["Product", "Thing"] }] }] });
  assert.strictEqual(productPage.detect(loc("https://shop.example.fr/p/1"), yoast).source, "json-ld");

  const ebay = fakeDoc({ jsonLd: [{ "@type": "http://schema.org/Product" }] });
  assert.strictEqual(productPage.detect(loc("https://www.ebay.com/itm/123"), ebay).shop, "eBay");
});

test("any shop: microdata and Open Graph product pages", () => {
  assert.strictEqual(productPage.detect(loc("https://a.example/p"), fakeDoc({ nodes: { __productMicrodata: true } })).source, "microdata");
  assert.strictEqual(productPage.detect(loc("https://b.example/p"), fakeDoc({ meta: { "og:type": "og:product" } })).source, "open-graph");
  assert.strictEqual(productPage.detect(loc("https://c.example/p"), fakeDoc({ meta: { "product:price:amount": "19.99" } })).source, "open-graph");
});

test("ordinary pages and broken JSON-LD are not product pages", () => {
  const blog = fakeDoc({ jsonLd: ["{ not json", { "@type": "Article" }], meta: { "og:type": "article" } });
  assert.strictEqual(productPage.detect(loc("https://blog.example/post"), blog).isProduct, false);
});

test("reviews from JSON-LD: Product.review and stand-alone Review items", () => {
  const doc = fakeDoc({ jsonLd: [{
    "@type": "Product",
    review: [
      { "@type": "Review", reviewBody: "Sturdy lamp, the arm holds its position well." },
      { "@type": "Review", description: "Bulb died after a month." }
    ]
  }, { "@type": "Review", reviewBody: "Nice colour." }] });
  assert.deepStrictEqual([...reviews.extractReviews(doc)],
    ["Sturdy lamp, the arm holds its position well.", "Bulb died after a month.", "Nice colour."]);
});

test("reviews from microdata and review widgets", () => {
  const doc = fakeDoc({ nodes: {
    '[itemprop="reviewBody"]': ["Great fit."],
    ".jdgm-rev__body": ["Judge.me review text here."],
    ".bv-content-summary-body-text": ["Bazaarvoice review text."],
    "#reviews .commentlist .description": ["WooCommerce review.", "Great fit."]
  } });
  assert.deepStrictEqual([...reviews.extractReviews(doc)],
    ["Great fit.", "Judge.me review text here.", "WooCommerce review.", "Bazaarvoice review text."]);
});

test("fallback class names: innermost text only, sentences only, never forms", () => {
  const FALLBACK = '[class*="review" i][class*="body" i], [class*="review" i][class*="text" i], [class*="review" i][class*="content" i], [class*="review" i][class*="comment" i]';
  const text1 = el("The handle broke after two weeks of use.", [FALLBACK]);
  const card = el("Jane D. · 5 stars · The handle broke after two weeks of use.", [FALLBACK], { children: [text1] });
  const text2 = el("Works fine for small rooms, a bit noisy.", [FALLBACK]);
  const text3 = el("Arrived quickly and looks just like the photos.", [FALLBACK]);
  const counter = el("124 reviews", [FALLBACK]);
  const form = el("Write your review here and tell us more", [FALLBACK], { inForm: true });
  const doc = fakeDoc({ elements: [card, text1, text2, text3, counter, form] });
  assert.deepStrictEqual([...reviews.extractReviews(doc)], [
    "The handle broke after two weeks of use.",
    "Works fine for small rooms, a bit noisy.",
    "Arrived quickly and looks just like the photos."
  ]);
});

test("fallback is skipped when structured reviews are enough", () => {
  const FALLBACK_HIT = el("Some unrelated review content block text", ['[class*="review" i][class*="body" i], [class*="review" i][class*="text" i], [class*="review" i][class*="content" i], [class*="review" i][class*="comment" i]']);
  const doc = fakeDoc({
    jsonLd: [{ "@type": "Product", review: ["A", "B", "C"].map((x) => ({ "@type": "Review", reviewBody: `Review ${x} text.` })) }],
    elements: [FALLBACK_HIT]
  });
  assert.deepStrictEqual([...reviews.extractReviews(doc)], ["Review A text.", "Review B text.", "Review C text."]);
});
