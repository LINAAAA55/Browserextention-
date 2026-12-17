// Heuristic Module 3b: Seller Trust Signals outside Amazon.
//
// Gives the SellerScore (0-100) on two kinds of pages:
//  - marketplaces (eBay, Etsy, AliExpress): the third-party seller's rating,
//    how many ratings or sales it has, and whether returns are accepted
//  - independent shops (Shopify, WooCommerce, ...): the shop is the seller, so
//    the checks are what a real business shows: contact details, a contact
//    page, return/refund, terms and privacy policies, and no requests for
//    payment by gift card, crypto or money transfer
//
// Like the Amazon module, the score starts at 100 and every problem takes
// points off, each listed as a signal with its points.
self.TrustGuard = self.TrustGuard || {};

(function () {
  // ---------------------------------------------------------------------------
  // Marketplace layouts
  // ---------------------------------------------------------------------------

  const MARKETPLACES = {
    eBay: {
      sellerName: [".x-sellercard-atf__info__about-seller a span", ".x-sellercard-atf__info__about-seller", ".ux-seller-section__item--seller a"],
      sellerCard: [".x-sellercard-atf", "[data-testid='x-sellercard-atf']", ".ux-seller-section", ".x-store-information"],
      returns: [".x-returns-minview", "[data-testid='x-returns-minview']", ".ux-labels-values--returns"],
      protection: /ebay money back guarantee/i,
      hasCount: true
    },
    Etsy: {
      sellerName: ["#listing-page-cart a[href*='/shop/']", "[data-appears-component-name='shop_owners'] a[href*='/shop/']", "a[href*='etsy.com/shop/']"],
      sellerCard: ["#listing-page-cart", "[data-appears-component-name='shop_owners']", "[data-appears-component-name='shop_info']", "[data-buy-box-region]"],
      returns: ["[data-appears-component-name='shipping_and_policies']", "#shipping-and-returns-div", "[data-id='returns-and-exchanges']"],
      protection: /etsy purchase protection/i,
      hasCount: true
    },
    AliExpress: {
      sellerName: ["[class*='store-info--name' i]", "[class*='store-header--storeName' i]", "[data-pl='store-name']", "[class*='shop-name' i]"],
      sellerCard: ["[class*='store-info' i]", "[class*='store-header' i]", "[class*='store-detail' i]", "[class*='shop-info' i]"],
      returns: ["[class*='service--wrap' i]", "[class*='buyer-protection' i]", "[class*='return' i]"],
      protection: /buyer protection/i,
      hasCount: false
    }
  };

  const PERCENT = /(\d{1,3}(?:[.,]\d+)?)\s*%\s*(?:positive|positiv|positif|positivo|positive feedback)/i;
  const STARS = /(\d(?:[.,]\d)?)\s*(?:out of 5|\/\s*5|★|stars?)/i;
  // eBay feedback score right after the seller's name: "TechZone (12,345)"
  const EBAY_SCORE = /\((\d[\d,.]*)\)/;
  const SALES = /(\d[\d,.]*)\s*(k)?\s*(?:sales|ventes|verkäufe|ventas|vendite)\b/i;
  const NEW_SELLER = /new seller|no feedback|just launched|nouveau vendeur|neuer verkäufer|nuevo vendedor/i;

  const RETURNS_NONE = /(?:seller )?does not accept returns|no returns(?: accepted)?|returns? (?:&|and) exchanges not accepted|returns not accepted|non-?returnable|not returnable|all sales (?:are )?final|no refunds?|non-?refundable|keine rücknahme|retours non acceptés|no se aceptan devoluciones/i;
  const RETURNS_OK = /\d+[- ]days? (?:free )?returns?|returns? (?:&|and) exchanges accepted|free returns|returns? accepted|returns? within \d+ days|return(?:s)? policy|\d+[- ]day (?:refund|money[- ]back)|refund within|retours? gratuits?|kostenlose rücksendung|devoluciones gratuitas/i;

  // ---------------------------------------------------------------------------
  // Independent shops
  // ---------------------------------------------------------------------------

  // Pages a real business links to, matched on the link's address or text.
  const POLICY_LINKS = {
    contact: /contact|kontakt|nous[- ]contacter|contacto|contatti|customer[- ]service|support/i,
    returns: /refund|return|retour|rückgabe|rücksendung|widerruf|devoluci|reso|exchange|remboursement/i,
    terms: /terms|conditions|cgv|cgu|agb|t[ée]rminos|condizioni|tos\b/i,
    privacy: /privacy|confidentialit|datenschutz|privacidad|données personnelles/i,
    about: /about|impressum|imprint|mentions[- ]l[ée]gales|legal[- ]notice|qui[- ]sommes|chi[- ]siamo|sobre[- ]nosotros|über[- ]uns|our[- ]story/i
  };
  const EMAIL = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;
  const PHONE = /(?:\+|\b00)\d[\d\s().-]{7,}\d|\b(?:tel|phone|call us|téléphone|telefon|teléfono)\b[^\d\n]{0,10}\d[\d\s().-]{7,}\d/i;
  const MESSENGER_LINK = /wa\.me|api\.whatsapp|whatsapp\.com|t\.me\/|telegram\.me/i;
  const RISKY_PAYMENT = /\b(?:western union|moneygram)\b|\b(?:pay|payment|paying|accept|accepted)\b[^.!?\n]{0,40}\b(?:gift ?cards?|bitcoin|crypto(?:currency)?|usdt|zelle|cash ?app|wire transfer|bank transfer only)\b/i;

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
  const fmt = (n) => Number(n).toLocaleString("en-US");

  function textOf(doc, selectors) {
    for (const sel of selectors) {
      let el = null;
      try { el = doc.querySelector(sel); } catch (_) { /* unsupported selector */ }
      const text = el && clean(el.textContent);
      if (text) return text;
    }
    return "";
  }

  function allText(doc, selectors) {
    const out = [];
    for (const sel of selectors) {
      try { doc.querySelectorAll(sel).forEach((el) => out.push(clean(el.textContent))); } catch (_) { /* unsupported */ }
    }
    return out.filter(Boolean).join(" \n ");
  }

  function bodyText(doc) {
    const body = doc.body || (doc.querySelector && doc.querySelector("body"));
    return clean(body ? body.textContent : "").slice(0, 300000);
  }

  function number(digits, kilo) {
    const n = parseFloat(String(digits).replace(/[,\s]/g, ""));
    if (!Number.isFinite(n)) return null;
    return Math.round(kilo ? n * 1000 : n);
  }

  function classifyReturns(text) {
    if (!text) return null;
    if (RETURNS_NONE.test(text)) return "none";
    if (RETURNS_OK.test(text)) return "accepted";
    return null;
  }

  // ---------------------------------------------------------------------------
  // Marketplaces
  // ---------------------------------------------------------------------------

  function extractMarketplace(doc, platform) {
    const L = MARKETPLACES[platform];
    const facts = { kind: "marketplace", platform, sellerName: null, percent: null, stars: null, count: null, sales: null, newSeller: false, returns: null, protection: false };
    if (!doc || typeof doc.querySelector !== "function") return facts;

    facts.sellerName = textOf(doc, L.sellerName).replace(/\s*\(\d[\d,.]*\).*$/, "") || null;
    const card = allText(doc, L.sellerCard);
    const pct = PERCENT.exec(card);
    if (pct) facts.percent = parseFloat(pct[1].replace(",", "."));
    const stars = !pct && STARS.exec(card);
    if (stars) facts.stars = parseFloat(stars[1].replace(",", "."));
    if (platform === "eBay") {
      const m = EBAY_SCORE.exec(card);
      if (m) facts.count = number(m[1]);
    }
    const sales = SALES.exec(card);
    if (sales) facts.sales = number(sales[1], sales[2]);
    facts.newSeller = NEW_SELLER.test(card);

    facts.returns = classifyReturns(allText(doc, L.returns));
    const body = bodyText(doc);
    if (!facts.returns) facts.returns = classifyReturns(body);
    facts.protection = L.protection.test(body);
    return facts;
  }

  function scoreMarketplace(facts, out) {
    const p = facts.platform;
    if (facts.sellerName) out.info(`${p} seller: ${facts.sellerName}`);
    else out.penalty(10, "Seller name not shown");

    // Rating, as % positive (eBay, AliExpress) or stars out of 5 (Etsy).
    const percent = facts.percent ?? (facts.stars != null ? facts.stars * 20 : null);
    const shown = facts.percent != null ? `${facts.percent}% positive` : facts.stars != null ? `${facts.stars} out of 5 stars` : "";
    if (facts.newSeller && percent == null) {
      out.penalty(30, "New seller with no ratings yet");
    } else if (percent == null) {
      out.penalty(15, "Seller rating not shown");
    } else if (percent >= 95) out.good(`Seller rating ${shown}`);
    else if (percent >= 90) out.penalty(10, `Seller rating only ${shown}`);
    else if (percent >= 80) out.penalty(25, `Low seller rating: ${shown}`);
    else out.penalty(40, `Very low seller rating: ${shown}`);

    // How much history the rating rests on: feedback count (eBay) or sales (Etsy).
    const history = facts.count ?? facts.sales;
    const what = facts.count != null ? "ratings" : "sales";
    if (history != null) {
      if (history === 0) out.penalty(30, `Seller has no ${what} yet`);
      else if (history < 20) out.penalty(25, `Only ${fmt(history)} seller ${what}`);
      else if (history < 100) out.penalty(15, `Only ${fmt(history)} seller ${what}`);
      else if (history < 1000) out.penalty(5, `${fmt(history)} seller ${what} (fairly few)`);
      else out.good(`${fmt(history)} seller ${what}`);
    } else if (MARKETPLACES[p].hasCount && percent != null) {
      out.penalty(5, "Number of seller ratings not shown");
    }

    if (facts.returns === "accepted") out.good("Seller accepts returns");
    else if (facts.returns === "none") out.penalty(15, "Seller does not accept returns");
    else out.penalty(5, "No return policy shown");

    if (facts.protection) out.info(`Covered by ${p}'s buyer protection`);
  }

  // ---------------------------------------------------------------------------
  // Independent shops
  // ---------------------------------------------------------------------------

  // options.jsonLd: the page's JSON-LD items (TrustGuard.productPage.jsonLdItems).
  function extractShop(doc, options = {}) {
    const facts = { kind: "shop", shopName: options.shopName || null, links: {}, email: false, phone: false, address: false, messengerOnly: false, riskyPayment: null, returnsText: null };
    if (!doc || typeof doc.querySelectorAll !== "function") return facts;

    let links = [];
    try { links = [...doc.querySelectorAll("a[href]")]; } catch (_) { /* no links */ }
    let messenger = false;
    for (const a of links) {
      const href = a.getAttribute("href") || "";
      const label = `${href} ${clean(a.textContent)}`;
      for (const [kind, re] of Object.entries(POLICY_LINKS)) if (!facts.links[kind] && re.test(label)) facts.links[kind] = true;
      if (/^mailto:/i.test(href)) facts.email = true;
      if (/^tel:/i.test(href)) facts.phone = true;
      if (MESSENGER_LINK.test(href)) messenger = true;
    }

    for (const item of options.jsonLd || []) {
      if (item.email) facts.email = true;
      if (item.telephone) facts.phone = true;
      if (item.address) facts.address = true;
    }

    const body = bodyText(doc);
    if (EMAIL.test(body)) facts.email = true;
    if (PHONE.test(body)) facts.phone = true;
    facts.messengerOnly = messenger && !facts.email && !facts.phone;
    const pay = RISKY_PAYMENT.exec(body);
    facts.riskyPayment = pay ? clean(pay[0]).slice(0, 80) : null;
    facts.returnsText = classifyReturns(body);
    facts.linkCount = links.length;
    return facts;
  }

  function scoreShop(facts, out) {
    out.info(`Independent shop${facts.shopName ? `: ${facts.shopName}` : ""} (the shop is the seller)`);
    const l = facts.links;

    if (facts.email || facts.phone || facts.address) {
      const how = [facts.email && "email", facts.phone && "phone", facts.address && "address"].filter(Boolean).join(", ");
      out.good(`Contact details shown (${how})`);
    } else {
      out.penalty(15, "No email, phone number or address shown");
    }
    if (facts.messengerOnly) out.penalty(10, "Only reachable through WhatsApp or Telegram");
    if (l.contact) out.good("Has a contact page");
    else out.penalty(10, "No contact page");

    if (facts.returnsText === "none") out.penalty(15, "Says items cannot be returned or refunded");
    if (l.returns) out.good("Has a return/refund policy");
    else if (facts.returnsText !== "none") out.penalty(15, "No return or refund policy");

    if (!l.terms) out.penalty(5, "No terms and conditions");
    if (!l.privacy) out.penalty(5, "No privacy policy");
    if (l.about) out.good("Has an about/legal notice page");

    if (facts.riskyPayment) out.penalty(30, `Asks for payment that cannot be refunded ("${facts.riskyPayment}")`);
  }

  // ---------------------------------------------------------------------------
  // Module
  // ---------------------------------------------------------------------------

  function score(facts) {
    const signals = [];
    let value = 100;
    const out = {
      penalty(points, text) { value -= points; signals.push({ level: "bad", text: `${text} (−${points})`, points: -points }); },
      good(text) { signals.push({ level: "good", text }); },
      info(text) { signals.push({ level: "info", text }); }
    };

    if (facts.kind === "shop" && !facts.linkCount) {
      return { score: null, signals: [{ level: "info", text: "Shop details not found on this page (not counted in the Trust Score)" }], status: "no-data", facts };
    }
    if (facts.kind === "marketplace" && !facts.sellerName && facts.percent == null && facts.stars == null && facts.returns == null) {
      return { score: null, signals: [{ level: "info", text: "Seller details not found on this page (not counted in the Trust Score)" }], status: "no-data", facts };
    }

    if (facts.kind === "marketplace") scoreMarketplace(facts, out);
    else scoreShop(facts, out);
    return { score: Math.max(0, Math.min(100, value)), signals, status: "ok", facts };
  }

  TrustGuard.shopSeller = {
    name: "Seller Trust Signals",
    MARKETPLACES,
    classifyReturns,
    extractMarketplace,
    extractShop,
    score,

    // platform: "eBay", "Etsy" or "AliExpress" for a marketplace, anything else for an independent shop.
    analyze(doc, options = {}) {
      const facts = MARKETPLACES[options.platform]
        ? extractMarketplace(doc, options.platform)
        : extractShop(doc, options);
      return score(facts);
    }
  };
})();
