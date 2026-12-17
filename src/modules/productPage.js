// Product page detection, for any online shop.
//
// Amazon product pages are recognised by their URL (/dp/ASIN). On any other
// site, a page counts as a product page when it describes a product in the
// structured data that shops publish for search engines:
//  - JSON-LD (<script type="application/ld+json">) with @type "Product"
//    (Shopify, WooCommerce, Magento, PrestaShop, eBay, Walmart, Etsy, ...)
//  - schema.org microdata (itemtype=".../Product")
//  - Open Graph product tags (og:type "product", product:price:amount)
self.TrustGuard = self.TrustGuard || {};

(function () {
  const PRODUCT_TYPES = new Set(["Product", "ProductGroup", "IndividualProduct", "ProductModel"]);

  function typesOf(item) {
    const t = item && item["@type"];
    return (Array.isArray(t) ? t : [t]).filter((x) => typeof x === "string").map((x) => x.replace(/^.*[/#]/, ""));
  }

  // Every object in the page's JSON-LD blocks, nested ones included (@graph, offers, reviews, ...).
  function jsonLdItems(doc) {
    const items = [];
    const walk = (value, depth) => {
      if (depth > 6 || value === null || typeof value !== "object") return;
      if (Array.isArray(value)) { value.forEach((v) => walk(v, depth + 1)); return; }
      items.push(value);
      for (const v of Object.values(value)) if (v && typeof v === "object") walk(v, depth + 1);
    };
    for (const script of doc.querySelectorAll('script[type="application/ld+json" i]')) {
      try { walk(JSON.parse(script.textContent), 0); } catch (_) { /* invalid JSON-LD: skip */ }
    }
    return items;
  }

  function meta(doc, name) {
    const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
    return el ? (el.getAttribute("content") || "").trim() : "";
  }

  function isAmazonProduct(loc) {
    return TrustGuard.phishing.isAmazonStoreHost(loc.hostname) && /\/(dp|gp\/product)\/[A-Z0-9]{10}/i.test(loc.pathname);
  }

  // Returns { isProduct, platform: "amazon" | "shop" | null, source, shop }.
  function detect(loc, doc) {
    const shop = TrustGuard.phishing.officialShopOf(loc.hostname);
    if (isAmazonProduct(loc)) return { isProduct: true, platform: "amazon", source: "url", shop: "Amazon" };
    if (TrustGuard.phishing.isAmazonStoreHost(loc.hostname)) return { isProduct: false, platform: null, source: null, shop };

    const name = shop || meta(doc, "og:site_name") || loc.hostname.replace(/^www\./, "");
    const found = (source) => ({ isProduct: true, platform: "shop", source, shop: name });

    if (jsonLdItems(doc).some((item) => typesOf(item).some((t) => PRODUCT_TYPES.has(t)))) return found("json-ld");
    if (doc.querySelector('[itemtype*="schema.org/Product" i]')) return found("microdata");
    if (/product/i.test(meta(doc, "og:type")) || meta(doc, "product:price:amount") || meta(doc, "og:price:amount")) {
      return found("open-graph");
    }
    return { isProduct: false, platform: null, source: null, shop };
  }

  TrustGuard.productPage = { detect, jsonLdItems, typesOf };
})();
