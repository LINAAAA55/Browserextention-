// Heuristic Module 3: Seller Trust Signals (Amazon product pages only).
//
// Reads the buy box of an Amazon product page and turns what it finds into a
// SellerScore (0-100):
//  - who sells the item (Amazon itself or a third-party seller)
//  - the seller's positive rating % and how many ratings it is based on
//  - who ships it (Fulfilled by Amazon or shipped by the seller)
//  - the return policy (Amazon returns, seller returns, non-returnable)
//
// The score starts at 100 and every problem takes points off. Each deduction
// is listed as a signal with its points, so the popup can show why it dropped.
//
// Amazon changes its markup often and shows several buy-box layouts, so every
// value is looked up through a list of selectors (newest layout first), and
// the text itself is parsed with patterns rather than relying on one element.
self.TrustGuard = self.TrustGuard || {};

(function () {
  // ---------------------------------------------------------------------------
  // Selectors, newest layout first
  // ---------------------------------------------------------------------------

  const SELECTORS = {
    soldBy: [
      "#merchantInfoFeature_feature_div .offer-display-feature-text-message",
      "#merchantInfoFeature_feature_div .offer-display-feature-text",
      '.tabular-buybox-text[tabular-attribute-name="Sold by"]',
      "#sellerProfileTriggerId"
    ],
    shipsFrom: [
      "#fulfillerInfoFeature_feature_div .offer-display-feature-text-message",
      "#fulfillerInfoFeature_feature_div .offer-display-feature-text",
      '.tabular-buybox-text[tabular-attribute-name="Ships from"]'
    ],
    returns: [
      "#returnsInfoFeature_feature_div .offer-display-feature-text-message",
      "#returnsInfoFeature_feature_div .offer-display-feature-text",
      "#returnsInfoFeature_feature_div",
      '.tabular-buybox-text[tabular-attribute-name="Returns"]',
      "#productSupportAndReturnPolicy_feature_div",
      "#returnPolicyFeature_feature_div"
    ],
    // Legacy one-line layout: "Ships from and sold by Amazon.com." /
    // "Sold by X and Fulfilled by Amazon."
    merchantLine: ["#merchant-info", "#merchantInfo"],
    // Places where Amazon prints "95% positive over last 12 months (1,234 ratings)".
    // Product star ratings (#acrCustomerReviewText, #averageCustomerReviews) are
    // never read: they rate the product, not the seller.
    sellerRating: [
      "#aod-offer-seller-rating",
      "#seller-info-feedback-summary",
      "#merchantInfoFeature_feature_div",
      "#offerDisplayFeatures_desktop",
      "#offerDisplayFeatures_mobile",
      "#tabular-buybox",
      "#merchant-info"
    ],
    // Elements whose id or class mentions a seller rating, for layouts we do not know yet.
    sellerRatingFuzzy:
      '[id*="seller-rating" i], [class*="seller-rating" i], [id*="sellerRating" i], ' +
      '[class*="sellerRating" i], [id*="feedback-summary" i]',
    // Whole buy box, used only to look for fulfilment and return wording.
    buyBox: ["#desktop_buybox", "#buybox", "#qualifiedBuybox", "#exports_desktop_qualifiedBuybox", "#rightCol"]
  };

  // ---------------------------------------------------------------------------
  // Text patterns (English first, plus the main European Amazon stores)
  // ---------------------------------------------------------------------------

  const AMAZON_SELLER = /^amazon(\.[a-z]{2,3}(\.[a-z]{2})?)?(\s+(eu|us|uk|export sales|services|retail|resale|warehouse|media eu)\b.*)?$/i;

  const FBA_PATTERNS = [
    /fulfilled by amazon/i,
    /ships from and sold by amazon/i,
    /dispatched from and sold by amazon/i,
    /versand durch amazon/i,
    /exp[ée]di[ée] par amazon/i,
    /enviado por amazon/i,
    /spedito da amazon/i
  ];

  const LABELS = /^(sold by|ships from|dispatches from|shipper \/ seller|returns|verkäufer|versand|vendu par|expédié par|vendido por|enviado desde|venduto da|spedito da)\s*:?\s*/i;

  const NON_RETURNABLE = /non-?returnable|not returnable|not eligible for return|no returns|cannot be returned|nicht retournierbar|keine rückgabe|non retournable|no se admiten devoluciones|no admite devoluci|non restituibile|non è possibile restituire/i;
  const AMAZON_RETURNS = /free returns|returnable until|\d+-day (?:free )?(?:refund|return|replacement)|refund\/replacement|amazon'?s? return policy|eligible for return, refund or replacement|returnable within \d+ days|return(s)? within \d+ days|refund or replacement within \d+ days|kostenlose rückgabe|retours gratuits|devoluciones gratuitas|reso gratuito|resi gratuiti/i;
  const SELLER_RETURNS = /seller'?s? return policy|return policy of the seller|rückgaberichtlinie des verkäufers|politique de retour du vendeur|política de devoluciones del vendedor|politica di reso del venditore/i;

  const NEW_SELLER = /just launched|no feedback|new seller|noch keine bewertungen|nouveau vendeur|nuevo vendedor|nuovo venditore/i;
  const PERCENT = /(\d{1,3})\s*%\s*(?:positive|positiv|positives|positivas|positivi|positivo)/i;
  const COUNT = /(\d[\d.,   ]*)\s*(k\+?)?\s*(?:ratings?|bewertungen|évaluations|evaluations|valoraciones|valutazioni)/i;

  function clean(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  function textOf(doc, selectors) {
    for (const sel of selectors) {
      let el = null;
      try { el = doc.querySelector(sel); } catch (_) { /* unsupported selector */ }
      const text = el && clean(el.textContent);
      if (text) return text;
    }
    return "";
  }

  function stripLabel(text) {
    return clean(text).replace(LABELS, "").trim();
  }

  // "1,234" / "1.234" / "1 234" / "12K+" -> number
  function parseCount(digits, kilo) {
    const n = parseInt(String(digits).replace(/[^\d]/g, ""), 10);
    if (!Number.isFinite(n)) return null;
    return kilo ? n * 1000 : n;
  }

  // Finds "95% positive ... (1,234 ratings)" in a piece of text.
  // The count is only taken from around the percentage so that a product's
  // review count elsewhere on the page is never mistaken for a seller count.
  function parseSellerRating(text) {
    text = clean(text);
    if (!text) return null;
    const pct = PERCENT.exec(text);
    if (!pct) {
      if (NEW_SELLER.test(text)) return { percent: null, count: 0, newSeller: true };
      return null;
    }
    const percent = parseInt(pct[1], 10);
    if (percent > 100) return null;

    const start = Math.max(0, pct.index - 80);
    const end = Math.min(text.length, pct.index + pct[0].length + 80);
    const around = text.slice(start, end);
    const cnt = COUNT.exec(around);
    const count = cnt ? parseCount(cnt[1], cnt[2]) : null;
    return { percent, count, newSeller: false };
  }

  function isAmazonSeller(name) {
    return AMAZON_SELLER.test(clean(name).replace(/\.$/, ""));
  }

  function mentionsFba(text) {
    return FBA_PATTERNS.some((re) => re.test(text || ""));
  }

  function classifyReturns(text) {
    text = clean(text);
    if (!text) return null;
    if (NON_RETURNABLE.test(text)) return "none";
    if (SELLER_RETURNS.test(text)) return "seller";
    if (AMAZON_RETURNS.test(text)) return "amazon";
    return null;
  }

  // ---------------------------------------------------------------------------
  // Extraction: DOM -> plain facts
  // ---------------------------------------------------------------------------

  function extract(doc) {
    const facts = {
      sellerName: null,
      soldByAmazon: null, // true / false / null (unknown)
      fulfilledByAmazon: null, // true / false / null
      rating: null, // { percent, count, newSeller }
      returns: null // "amazon" / "seller" / "none" / null
    };
    if (!doc || typeof doc.querySelector !== "function") return facts;

    const merchantLine = textOf(doc, SELECTORS.merchantLine);

    // Seller
    const soldBy = stripLabel(textOf(doc, SELECTORS.soldBy));
    if (soldBy) {
      facts.sellerName = soldBy;
      facts.soldByAmazon = isAmazonSeller(soldBy);
    } else if (merchantLine) {
      if (/sold by amazon/i.test(merchantLine)) {
        facts.sellerName = "Amazon";
        facts.soldByAmazon = true;
      } else {
        const m = /sold by\s+(.+?)(?:\s+and\s+(?:fulfilled|ships)|\.\s|$)/i.exec(merchantLine);
        if (m) {
          facts.sellerName = clean(m[1]);
          facts.soldByAmazon = isAmazonSeller(m[1]);
        }
      }
    }

    // Fulfilment
    const shipsFrom = stripLabel(textOf(doc, SELECTORS.shipsFrom));
    if (shipsFrom) {
      facts.fulfilledByAmazon = isAmazonSeller(shipsFrom) || /^amazon\b/i.test(shipsFrom);
    } else if (merchantLine) {
      facts.fulfilledByAmazon = mentionsFba(merchantLine);
    } else if (facts.soldByAmazon) {
      facts.fulfilledByAmazon = true;
    } else if (mentionsFba(textOf(doc, SELECTORS.buyBox))) {
      facts.fulfilledByAmazon = true;
    }

    // Seller rating (only meaningful for third-party sellers)
    if (facts.soldByAmazon !== true) {
      const texts = SELECTORS.sellerRating.map((sel) => textOf(doc, [sel]));
      if (typeof doc.querySelectorAll === "function") {
        try {
          for (const el of doc.querySelectorAll(SELECTORS.sellerRatingFuzzy)) texts.push(clean(el.textContent));
        } catch (_) { /* old browser without the "i" flag */ }
      }
      let newSeller = null;
      for (const t of texts) {
        const r = parseSellerRating(t);
        if (!r) continue;
        if (r.newSeller) { newSeller = newSeller || r; continue; }
        // Prefer a reading that has both values.
        if (!facts.rating || (facts.rating.count == null && r.count != null)) facts.rating = r;
        if (facts.rating.count != null) break;
      }
      if (!facts.rating && newSeller) facts.rating = newSeller;
    }

    // Returns
    facts.returns = classifyReturns(textOf(doc, SELECTORS.returns));
    if (!facts.returns) facts.returns = classifyReturns(textOf(doc, SELECTORS.buyBox));

    return facts;
  }

  // ---------------------------------------------------------------------------
  // Scoring: plain facts -> SellerScore with explanations
  // ---------------------------------------------------------------------------

  const fmt = (n) => Number(n).toLocaleString("en-US");

  function score(facts) {
    const signals = [];
    let value = 100;
    const out = {
      penalty(points, text) {
        value -= points;
        signals.push({ level: "bad", text: `${text} (−${points})`, points: -points });
      },
      good(text) { signals.push({ level: "good", text }); },
      info(text) { signals.push({ level: "info", text }); }
    };

    const found = facts.soldByAmazon !== null || facts.fulfilledByAmazon !== null ||
      facts.rating !== null || facts.returns !== null;
    if (!found) {
      return {
        score: null,
        signals: [{ level: "info", text: "Seller details not found on this page (not counted in the Trust Score)" }],
        status: "no-data",
        facts
      };
    }

    // Who sells it
    if (facts.soldByAmazon === true) {
      out.good("Sold by Amazon");
    } else if (facts.soldByAmazon === false) {
      out.info(`Third-party seller: ${facts.sellerName}`);
    } else {
      out.penalty(10, "Seller name not shown");
    }

    // Seller rating
    if (facts.soldByAmazon !== true) {
      const r = facts.rating;
      if (!r) {
        out.penalty(15, "Seller rating not shown");
      } else if (r.newSeller) {
        out.penalty(30, "New seller with no ratings yet");
      } else {
        const p = r.percent;
        if (p >= 95) out.good(`${p}% positive seller rating`);
        else if (p >= 90) out.penalty(10, `Seller rating only ${p}% positive`);
        else if (p >= 80) out.penalty(25, `Low seller rating: ${p}% positive`);
        else out.penalty(40, `Very low seller rating: ${p}% positive`);

        const c = r.count;
        if (c == null) out.penalty(5, "Number of seller ratings not shown");
        else if (c === 0) out.penalty(30, "Seller has no ratings yet");
        else if (c < 20) out.penalty(25, `Only ${fmt(c)} seller ratings`);
        else if (c < 100) out.penalty(15, `Only ${fmt(c)} seller ratings`);
        else if (c < 1000) out.penalty(5, `${fmt(c)} seller ratings (fairly few)`);
        else out.good(`${fmt(c)} seller ratings`);
      }
    }

    // Fulfilment
    if (facts.fulfilledByAmazon === true) {
      if (facts.soldByAmazon !== true) out.good("Fulfilled by Amazon (Amazon ships it and handles delivery problems)");
    } else if (facts.fulfilledByAmazon === false) {
      out.penalty(10, "Shipped by the seller, not by Amazon");
    } else {
      out.info("Could not tell who ships this item");
    }

    // Returns
    if (facts.returns === "amazon") out.good("Returnable through Amazon's return process");
    else if (facts.returns === "seller") out.penalty(5, "Returns handled by the seller's own policy");
    else if (facts.returns === "none") out.penalty(15, "Item cannot be returned");
    else out.penalty(5, "No return policy shown");

    return {
      score: Math.max(0, Math.min(100, value)),
      signals,
      status: "ok",
      facts
    };
  }

  // ---------------------------------------------------------------------------
  // Module
  // ---------------------------------------------------------------------------

  TrustGuard.sellerTrust = {
    name: "Seller Trust Signals",

    // Exposed for tests.
    SELECTORS,
    parseSellerRating,
    isAmazonSeller,
    classifyReturns,
    extract,
    score,

    analyze(doc) {
      return score(extract(doc));
    }
  };
})();
