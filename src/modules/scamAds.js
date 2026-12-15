// Heuristic Module 2: Scam Ad Detector (Amazon product pages only).
//
// Looks for the pressure tricks that scam listings and ads use, and turns them
// into an AdScore (0-100):
//  - countdown timers in the seller's own text, and timers that restart when
//    the page is reloaded (a real deal has a fixed end time)
//  - extreme discount claims (more than 80% off), from the price block or
//    written into the title, description or an ad
//  - urgency wording ("hurry", "only 2 left", "today only", ...) written by
//    the seller or the advertiser
//  - sponsored ads whose link leaves Amazon
//
// The score starts at 100 and every problem takes points off. Each deduction
// is listed as a signal with its points, so the popup can show why it dropped.
//
// Amazon's own stock and deal messages ("Only 3 left in stock - order soon",
// the Lightning Deal timer) are not counted against the listing: only text the
// seller or advertiser controls is scanned for urgency and timers.
self.TrustGuard = self.TrustGuard || {};

(function () {
  // ---------------------------------------------------------------------------
  // Selectors
  // ---------------------------------------------------------------------------

  const SELECTORS = {
    // Text written by the seller.
    sellerText: [
      "#productTitle", "#feature-bullets", "#productDescription",
      "#productDescription_feature_div", "#aplus", "#aplus_feature_div",
      "#bookDescription_feature_div"
    ],
    // Sponsored products, sponsored brands and video ads on the product page.
    ads: [
      "[data-component-type='sp-sponsored-result']", "[cel_widget_id*='sp_detail']",
      "[cel_widget_id*='sp_atf']", "[cel_widget_id*='sp_btf']", "#sp_detail",
      "#sp_detail2", "[data-ad-details]", "[cel_widget_id*='sponsored']",
      "#amsDetailRight_feature_div", "#sb-video-product-ad", "[data-ad-id]"
    ],
    // Amazon's own deal badge and timer (Lightning Deals, Limited time deal).
    amazonDeal: [
      "#dealBadge_feature_div", "#dealBadgeSupportingText", "#deal_expiry_timer",
      "[id*='deal_expiry' i]", "[id*='dealExpiry' i]", "[id*='DealCountdown' i]",
      "#gb-dp-timer"
    ],
    // Price block, newest layout first.
    price: [
      "#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen",
      "#corePriceDisplay_desktop_feature_div .apexPriceToPay .a-offscreen",
      "#corePrice_desktop .apexPriceToPay .a-offscreen",
      "#corePrice_feature_div .a-price .a-offscreen",
      "#priceblock_dealprice", "#priceblock_ourprice", "#priceblock_saleprice",
      "#price_inside_buybox", "#newBuyBoxPrice"
    ],
    listPrice: [
      "#corePriceDisplay_desktop_feature_div .basisPrice .a-offscreen",
      "#corePriceDisplay_desktop_feature_div .a-text-price[data-a-strike='true'] .a-offscreen",
      "#corePriceDisplay_desktop_feature_div .a-text-price .a-offscreen",
      "#corePrice_desktop .a-text-price[data-a-strike='true'] .a-offscreen",
      "#corePrice_desktop .a-text-price .a-offscreen",
      "#listPrice", "#priceblock_listprice", ".priceBlockStrikePriceString"
    ],
    savings: [
      "#corePriceDisplay_desktop_feature_div .savingsPercentage",
      "#corePrice_desktop .savingsPercentage",
      "#regularprice_savings", "#dealprice_savings", ".savingsPercentage"
    ]
  };

  // ---------------------------------------------------------------------------
  // Text patterns (English first, plus the main European Amazon stores)
  // ---------------------------------------------------------------------------

  // A countdown must follow one of these words, so delivery times ("arrives
  // by 10:30") are not mistaken for timers.
  const TIMER_LEAD = "(?:ends?|ending|expires?|left|remaining|offer ends|deal ends|sale ends|countdown|time left|termine dans|se termine|finit dans|endet in|noch|termina en|termina tra|scade tra)";
  const CLOCK = new RegExp(TIMER_LEAD + "\\b[^\\d\\n]{0,20}?\\b(\\d{1,2}):([0-5]\\d)(?::([0-5]\\d))?\\b", "i");
  // "02:13:45 left" (the word comes after the clock).
  const CLOCK_AFTER = /\b(\d{1,2}):([0-5]\d):([0-5]\d)\s*(?:left|remaining|restantes?|übrig|rimanenti)\b/i;
  const UNIT_WORDS = "(?:days?|d|jours?|j|tage?|hours?|hrs?|h|heures?|std|stunden|minutes?|mins?|m|minuten|seconds?|secs?|s|secondes|sekunden)";
  const UNITS = new RegExp(TIMER_LEAD + "\\b[^\\d\\n]{0,20}?((?:\\d+\\s*" + UNIT_WORDS + "\\.?\\b[\\s,:]*){2,4})", "i");

  // "90% off", "save 85%", "-90%", "90 % de réduction", "90% Rabatt"
  const DISCOUNT_CLAIMS = [
    /(\d{2,3})\s*%\s*(?:off|discount|de r[ée]duction|de remise|rabatt|reduziert|de descuento|di sconto)/gi,
    /(?:save|saving|savings|up to|économisez|jusqu'à|spare|bis zu|ahorra|risparmia)\s*(\d{2,3})\s*%/gi,
    /(?:^|\s)-\s?(\d{2,3})\s*%/g
  ];

  // Pressure phrases. Each one is counted once, however often it appears.
  const URGENCY = [
    { re: /\bhurry\b/i, label: "hurry" },
    { re: /\b(?:act|order|buy) (?:now|today|fast)\b/i, label: "act now" },
    { re: /\blimited[- ]time (?:offer|deal|only|sale)\b/i, label: "limited time offer" },
    { re: /\b(?:today|tonight) only\b/i, label: "today only" },
    { re: /\blast chance\b/i, label: "last chance" },
    { re: /\bonly \d+ (?:left|remaining|pieces? left|units? left)\b/i, label: "only N left" },
    { re: /\b(?:selling|going) fast\b|\balmost (?:gone|sold out)\b/i, label: "selling fast" },
    { re: /\b(?:don'?t|do not) miss (?:out|this)\b/i, label: "don't miss out" },
    { re: /\bbefore it'?s (?:gone|too late)\b|\bwhile (?:stocks?|supplies) last\b/i, label: "while stocks last" },
    { re: /\b\d+ (?:people|others|customers) (?:are )?(?:viewing|watching|looking at) this\b/i, label: "N people viewing" },
    { re: /\b\d+ (?:sold|bought|orders?) in the (?:last|past) (?:\d+ )?(?:hours?|minutes?)\b/i, label: "N sold in the last hour" },
    { re: /\bprice (?:goes|will go) up\b|\bprices? increases? (?:soon|tomorrow)\b/i, label: "price goes up soon" },
    { re: /\bending soon\b|\boffer ends\b/i, label: "offer ends soon" },
    // French, German, Spanish, Italian
    { re: /dépêchez-vous|derniers? articles?|plus que \d+|offre (?:limitée|à durée limitée)|aujourd'hui seulement/i, label: "urgency (FR)" },
    { re: /\bbeeil(?:en sie sich|e dich)\b|nur noch \d+|nur heute|begrenzte zeit|solange der vorrat reicht/i, label: "urgency (DE)" },
    { re: /\bdate prisa\b|¡?solo hoy\b|últimas unidades|oferta por tiempo limitado/i, label: "urgency (ES)" },
    { re: /\baffrettati\b|solo oggi|ultimi pezzi|offerta a tempo limitato/i, label: "urgency (IT)" }
  ];

  // Query parameters Amazon (and ad networks) use to carry an ad's destination.
  const DESTINATION_PARAMS = ["url", "location", "redirect", "redirectUrl", "redirect_url", "u", "dest", "destination", "target", "landingPage"];

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  function clean(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  function all(doc, selectors) {
    const nodes = new Set();
    if (!doc || typeof doc.querySelectorAll !== "function") return [];
    for (const sel of selectors) {
      try { doc.querySelectorAll(sel).forEach((el) => nodes.add(el)); } catch (_) { /* unsupported selector */ }
    }
    // Drop nodes nested inside another matched node, so text is read once.
    const list = [...nodes];
    return list.filter((n) => !list.some((o) => o !== n && typeof o.contains === "function" && o.contains(n)));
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

  function snippet(text, index, length) {
    const start = Math.max(0, index - 25);
    const end = Math.min(text.length, index + length + 25);
    let quote = text.slice(start, end).trim();
    if (start > 0) quote = "..." + quote.replace(/^\S*\s/, "");
    if (end < text.length) quote = quote.replace(/\s\S*$/, "") + "...";
    return quote;
  }

  // "$1,299.99" / "1.299,99 €" / "12,99 €" / "¥1,980" -> number
  function parsePrice(text) {
    const m = /\d[\d.,\s  ]*/.exec(text || "");
    if (!m) return null;
    let s = m[0].replace(/[\s  ]/g, "");
    const lastDot = s.lastIndexOf(".");
    const lastComma = s.lastIndexOf(",");
    if (lastDot >= 0 && lastComma >= 0) {
      // Whichever comes last is the decimal separator.
      s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
    } else if (lastComma >= 0) {
      s = /,\d{2}$/.test(s) && (s.match(/,/g) || []).length === 1 ? s.replace(",", ".") : s.replace(/,/g, "");
    } else if (lastDot >= 0 && !/\.\d{1,2}$/.test(s)) {
      s = s.replace(/\./g, ""); // "1.299" = thousands
    }
    const n = parseFloat(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function unitSeconds(word) {
    const w = word.toLowerCase();
    if (/^(d|days?|jours?|j|tage?)$/.test(w)) return 86400;
    if (/^(h|hrs?|hours?|heures?|std|stunden)$/.test(w)) return 3600;
    if (/^(m|mins?|minutes?|minuten)$/.test(w)) return 60;
    return 1;
  }

  // Finds a countdown ("Ends in 02:13:45", "Offer ends in 5h 12m 3s") and
  // returns the seconds left, or null.
  function parseCountdown(text) {
    text = clean(text);
    let m = CLOCK.exec(text) || CLOCK_AFTER.exec(text);
    if (m) {
      const [a, b, c] = [m[1], m[2], m[3]].map((x) => (x == null ? null : parseInt(x, 10)));
      const seconds = c == null ? a * 60 + b : a * 3600 + b * 60 + c; // mm:ss or hh:mm:ss
      return { seconds, text: snippet(text, m.index, m[0].length) };
    }
    m = UNITS.exec(text);
    if (m) {
      let seconds = 0;
      const re = new RegExp("(\\d+)\\s*(" + UNIT_WORDS + ")\\.?\\b", "gi");
      let u;
      while ((u = re.exec(m[1]))) seconds += parseInt(u[1], 10) * unitSeconds(u[2]);
      if (seconds > 0) return { seconds, text: snippet(text, m.index, m[0].length) };
    }
    return null;
  }

  // Highest "N% off" claim written in a piece of text.
  function findDiscountClaim(text) {
    text = clean(text);
    let best = null;
    for (const re of DISCOUNT_CLAIMS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        const pct = parseInt(m[1], 10);
        if (pct > 0 && pct <= 100 && (!best || pct > best.percent)) {
          best = { percent: pct, text: snippet(text, m.index, m[0].length) };
        }
      }
    }
    return best;
  }

  function findUrgency(text) {
    text = clean(text);
    const found = [];
    for (const { re, label } of URGENCY) {
      const m = re.exec(text);
      if (m) found.push({ label, text: snippet(text, m.index, m[0].length) });
    }
    return found;
  }

  function isAmazonHost(host) {
    const phishing = TrustGuard.phishing;
    if (phishing && typeof phishing.isOfficialAmazonHost === "function") return phishing.isOfficialAmazonHost(host);
    return /(^|\.)amazon\.[a-z.]+$|(^|\.)amazon-adsystem\.com$|(^|\.)media-amazon\.com$/i.test(host);
  }

  // Where does an ad link really lead? Amazon ad links go through
  // /sspa/click?...&url=%2Fdp%2F... or an amazon-adsystem.com redirect, so the
  // destination carried in the link is checked as well as the link's own host.
  // Returns the external host name, or null when the link stays on Amazon.
  function adDestination(href, base) {
    let url;
    try { url = new URL(href, base || "https://www.amazon.com/"); } catch (_) { return null; }
    if (!/^https?:$/.test(url.protocol)) return null;
    if (!isAmazonHost(url.hostname)) return url.hostname.toLowerCase();

    for (const name of DESTINATION_PARAMS) {
      const value = url.searchParams.get(name);
      if (!value || !/^https?:\/\//i.test(value)) continue;
      try {
        const dest = new URL(value);
        if (!isAmazonHost(dest.hostname)) return dest.hostname.toLowerCase();
      } catch (_) { /* not a URL */ }
    }
    // A full URL embedded in the path (some ad redirectors do this).
    let decoded = url.pathname + url.search;
    try { decoded = decodeURIComponent(decoded); } catch (_) { /* keep raw */ }
    const embedded = /https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/i.exec(decoded);
    if (embedded && !isAmazonHost(embedded[1])) return embedded[1].toLowerCase();
    return null;
  }

  function linksOf(node) {
    if (!node) return [];
    const links = [];
    if (typeof node.getAttribute === "function" && node.tagName === "A" && node.getAttribute("href")) links.push(node);
    if (typeof node.querySelectorAll === "function") links.push(...node.querySelectorAll("a[href]"));
    return links;
  }

  // ---------------------------------------------------------------------------
  // Extraction: DOM -> plain facts
  // ---------------------------------------------------------------------------

  // options.previousTimers: what this module stored for the same product on an
  // earlier visit ({ seller: { endAt, reset }, amazon: { endAt, reset } }).
  // options.now: current time in ms (for tests).
  function extract(doc, options = {}) {
    const now = options.now ?? Date.now();
    const facts = {
      sellerTextFound: false,
      adsFound: 0,
      priceFound: false,
      timers: [], // { area: "seller" | "amazon", seconds, endAt, text, reset }
      price: null,
      listPrice: null,
      shownSavings: null, // % in Amazon's savings badge
      discount: null, // % off, from the badge or computed from the prices
      claim: null, // highest "N% off" written by the seller or an ad: { percent, text, area }
      urgency: [], // { label, text, area }
      externalAds: [] // host names
    };
    if (!doc || typeof doc.querySelectorAll !== "function") return facts;

    const sellerNodes = all(doc, SELECTORS.sellerText);
    const adNodes = all(doc, SELECTORS.ads);
    const dealNodes = all(doc, SELECTORS.amazonDeal);
    facts.sellerTextFound = sellerNodes.length > 0;
    facts.adsFound = adNodes.length;

    const sellerText = sellerNodes.map((n) => clean(n.textContent)).join(" \n ");
    const adText = adNodes.map((n) => clean(n.textContent)).join(" \n ");

    // Countdown timers
    const previous = options.previousTimers || {};
    const addTimer = (area, found) => {
      if (!found) return;
      const endAt = now + found.seconds * 1000;
      const prev = previous[area];
      // A timer that should already have ended but is still running, or that
      // ends more than 2 minutes later than last time, was restarted.
      const reset = Boolean(prev && typeof prev.endAt === "number" &&
        (prev.reset || now > prev.endAt + 60 * 1000 || endAt > prev.endAt + 120 * 1000));
      facts.timers.push({ area, seconds: found.seconds, endAt, text: found.text, reset });
    };
    addTimer("seller", parseCountdown(sellerText) || parseCountdown(adText));
    addTimer("amazon", parseCountdown(dealNodes.map((n) => clean(n.textContent)).join(" \n ")));

    // Prices and discount
    facts.price = parsePrice(textOf(doc, SELECTORS.price));
    facts.listPrice = parsePrice(textOf(doc, SELECTORS.listPrice));
    const savings = /(\d{1,3})\s*%/.exec(textOf(doc, SELECTORS.savings));
    facts.shownSavings = savings ? parseInt(savings[1], 10) : null;
    facts.priceFound = facts.price != null;
    let computed = null;
    if (facts.price != null && facts.listPrice != null && facts.listPrice > facts.price) {
      computed = Math.round((1 - facts.price / facts.listPrice) * 100);
    }
    facts.computedDiscount = computed;
    facts.discount = Math.max(facts.shownSavings ?? 0, computed ?? 0) || null;

    // Discount claims written in the listing or an ad
    const sellerClaim = findDiscountClaim(sellerText);
    const adClaim = findDiscountClaim(adText);
    if (sellerClaim) facts.claim = { ...sellerClaim, area: "listing" };
    if (adClaim && (!facts.claim || adClaim.percent > facts.claim.percent)) facts.claim = { ...adClaim, area: "ad" };

    // Urgency wording
    const seen = new Set();
    for (const [area, text] of [["listing", sellerText], ["ad", adText]]) {
      for (const u of findUrgency(text)) {
        if (seen.has(u.label)) continue;
        seen.add(u.label);
        facts.urgency.push({ ...u, area });
      }
    }

    // Sponsored links that leave Amazon
    const base = doc.baseURI || (doc.location && doc.location.href);
    const hosts = new Set();
    for (const node of adNodes) {
      for (const a of linksOf(node)) {
        const host = adDestination(a.getAttribute("href"), base);
        if (host) hosts.add(host);
      }
    }
    facts.externalAds = [...hosts];

    return facts;
  }

  // ---------------------------------------------------------------------------
  // Scoring: plain facts -> AdScore with explanations
  // ---------------------------------------------------------------------------

  function formatDuration(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h >= 48) return `${Math.round(h / 24)} days`;
    if (h > 0) return `${h} h ${m} min`;
    return `${m} min`;
  }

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

    if (!facts.sellerTextFound && !facts.priceFound && facts.adsFound === 0) {
      return {
        score: null,
        signals: [{ level: "info", text: "Listing text, price and ads not found on this page (not counted in the Trust Score)" }],
        status: "no-data",
        facts
      };
    }

    // 1. Countdown timers
    const sellerTimer = facts.timers.find((t) => t.area === "seller");
    const amazonTimer = facts.timers.find((t) => t.area === "amazon");
    if (facts.timers.some((t) => t.reset)) {
      out.penalty(35, "Countdown timer restarted after reload: the deadline is fake");
    }
    if (sellerTimer) {
      out.penalty(25, `Countdown timer in the seller's or advertiser's own text ("${sellerTimer.text}")`);
    }
    if (amazonTimer && !amazonTimer.reset) {
      out.info(`Amazon deal timer: ends in ${formatDuration(amazonTimer.seconds)} (checked again on reload)`);
    }
    if (facts.timers.length === 0) out.good("No countdown timers");

    // 2. Discount
    const d = facts.discount;
    if (d != null) {
      const prices = facts.listPrice != null && facts.price != null
        ? ` (${facts.listPrice} → ${facts.price})` : "";
      if (d > 80) out.penalty(30, `Extreme discount: ${d}% off${prices}`);
      else if (d >= 70) out.penalty(10, `Unusually large discount: ${d}% off${prices}`);
      else out.good(`Discount of ${d}% is within a normal range`);

      if (facts.shownSavings != null && facts.computedDiscount != null &&
          Math.abs(facts.shownSavings - facts.computedDiscount) > 5) {
        out.penalty(10, `Shown discount (${facts.shownSavings}%) does not match the prices (${facts.computedDiscount}%)`);
      }
    } else if (facts.priceFound) {
      out.good("No discount claimed in the price");
    }
    if (facts.claim && facts.claim.percent > 80) {
      const where = facts.claim.area === "ad" ? "a sponsored ad" : "the listing text";
      out.penalty(20, `Claims ${facts.claim.percent}% off in ${where} ("${facts.claim.text}")`);
    }

    // 3. Urgency wording
    const u = facts.urgency;
    if (u.length > 0) {
      const points = u.length >= 3 ? 25 : u.length === 2 ? 15 : 10;
      const quotes = u.slice(0, 2).map((x) => `"${x.text}"`).join("; ");
      const where = u.every((x) => x.area === "ad") ? "sponsored ads" : "listing";
      out.penalty(points, `Pressure wording in the ${where}: ${u.length} phrase${u.length > 1 ? "s" : ""} (${quotes}${u.length > 2 ? "; ..." : ""})`);
    } else if (facts.sellerTextFound) {
      out.good("No pressure wording in the listing text");
    }

    // 4. Sponsored ads leaving Amazon
    const ext = facts.externalAds;
    if (ext.length > 0) {
      const points = ext.length >= 3 ? 30 : 20;
      out.penalty(points, `Sponsored ad links leave Amazon (${ext.slice(0, 2).join(", ")}${ext.length > 2 ? ", ..." : ""})`);
    } else if (facts.adsFound > 0) {
      out.good(`All sponsored ads on the page (${facts.adsFound}) stay on Amazon`);
    }

    return {
      score: Math.max(0, Math.min(100, value)),
      signals,
      status: "ok",
      facts
    };
  }

  // What to remember for the next visit to the same product, so a restarted
  // timer can be caught. A timer already caught resetting keeps its first end time.
  function timerState(facts, previousTimers = {}) {
    const state = {};
    for (const t of facts.timers) {
      const prev = previousTimers[t.area];
      state[t.area] = t.reset && prev ? { endAt: prev.endAt, reset: true } : { endAt: t.endAt, reset: false };
    }
    return state;
  }

  // ---------------------------------------------------------------------------
  // Module
  // ---------------------------------------------------------------------------

  TrustGuard.scamAds = {
    name: "Scam Ad Detector",

    // Exposed for tests.
    SELECTORS,
    parsePrice,
    parseCountdown,
    findDiscountClaim,
    findUrgency,
    adDestination,
    extract,
    score,
    timerState,

    // Returns the usual { score, signals, status }, plus timerState for the
    // caller to store and pass back as options.previousTimers next time.
    analyze(doc, options = {}) {
      const facts = extract(doc, options);
      const result = score(facts);
      result.timerState = timerState(facts, options.previousTimers);
      return result;
    }
  };
})();
