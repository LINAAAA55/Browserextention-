// Heuristic Module 1: Phishing & URL Guard.
// Runs on EVERY page (not only Amazon).
//
//  1. Domain check: is this an official domain of a big shop (Amazon, eBay,
//     Walmart, AliExpress, Etsy, ...), or a lookalike that imitates one (shop
//     name in the domain, digit/Unicode homoglyphs, one-letter typos)? A
//     lookalike caps the final Trust Score (see score.js).
//  2. URL checks: HTTPS, IP address as host, "@" in the URL, punycode,
//     too many subdomains or hyphens, URL length, risky TLDs.
//  3. Redirect checks: HTTP redirects, meta refresh to another site,
//     another website's URL hidden in the query string.
//  4. On genuine Amazon pages: scan seller descriptions, Q&A and ads for
//     outbound links, WhatsApp/Telegram/phone numbers and
//     "contact me off Amazon" or off-platform payment text.
//  5. Online check (applyOnlineCheck, through the backend): is the URL listed
//     by a threat feed (OpenPhish, PhishTank, Google Safe Browsing), and how
//     likely is it phishing according to the URL model?
self.TrustGuard = self.TrustGuard || {};

(function () {
  // ---------------------------------------------------------------------------
  // Reference data
  // ---------------------------------------------------------------------------

  // Official Amazon storefronts (registrable domains).
  const AMAZON_STORES = [
    "amazon.com", "amazon.ca", "amazon.com.mx", "amazon.com.br",
    "amazon.co.uk", "amazon.de", "amazon.fr", "amazon.it", "amazon.es",
    "amazon.nl", "amazon.se", "amazon.pl", "amazon.com.be", "amazon.ie",
    "amazon.com.tr", "amazon.ae", "amazon.sa", "amazon.eg", "amazon.in",
    "amazon.co.jp", "amazon.com.au", "amazon.sg", "amazon.cn", "amazon.co.za"
  ];

  // Other domains Amazon really owns (short links, images, ads, services).
  const AMAZON_OTHER = [
    "amzn.to", "amzn.com", "amzn.eu", "amzn.asia", "a.co",
    "media-amazon.com", "ssl-images-amazon.com", "images-amazon.com",
    "amazon-adsystem.com", "amazonaws.com", "amazontrust.com",
    "aboutamazon.com", "amazon.jobs", "a2z.com", "primevideo.com", "audible.com"
  ];

  const OFFICIAL_DOMAINS = new Set([...AMAZON_STORES, ...AMAZON_OTHER]);

  // Big online shops that fake sites imitate. For each: its official
  // registrable domains, the names flagged anywhere in a domain label
  // ("contains"), and the short or common names flagged only as a whole word
  // ("exact", so "betsy.com" is not taken for Etsy). One-letter typos are only
  // checked for "contains" names of 6 letters or more, where they cannot
  // happen by chance.
  const SHOP_BRANDS = [
    { name: "Amazon", domains: [...OFFICIAL_DOMAINS], contains: ["amazon"], exact: ["amzn"] },
    {
      name: "eBay",
      domains: ["ebay.com", "ebay.co.uk", "ebay.de", "ebay.fr", "ebay.it", "ebay.es", "ebay.ca", "ebay.com.au",
        "ebay.at", "ebay.ch", "ebay.be", "ebay.nl", "ebay.ie", "ebay.pl", "ebay.us", "ebayimg.com", "ebaystatic.com", "ebay.to"],
      contains: [], exact: ["ebay"]
    },
    { name: "Walmart", domains: ["walmart.com", "walmart.ca", "walmart.com.mx", "walmartimages.com"], contains: ["walmart"], exact: [] },
    {
      name: "AliExpress",
      domains: ["aliexpress.com", "aliexpress.us", "aliexpress.ru", "alicdn.com", "alibaba.com", "a.aliexpress.com"],
      contains: ["aliexpress"], exact: []
    },
    { name: "Etsy", domains: ["etsy.com", "etsy.me", "etsystatic.com"], contains: [], exact: ["etsy"] },
    { name: "Temu", domains: ["temu.com", "kwcdn.com"], contains: [], exact: ["temu"] },
    {
      name: "Shein",
      domains: ["shein.com", "shein.co.uk", "shein.fr", "shein.de", "shein.es", "shein.it", "shein.com.mx", "ltwebstatic.com"],
      contains: [], exact: ["shein"]
    },
    {
      name: "Zalando",
      domains: ["zalando.com", "zalando.de", "zalando.fr", "zalando.co.uk", "zalando.it", "zalando.es", "zalando.nl",
        "zalando.be", "zalando.at", "zalando.ch", "zalando.pl", "zalando.se", "zalando.dk", "zalando.fi", "zalando.no",
        "zalando.ie", "zalando-prive.com", "ztat.net"],
      contains: ["zalando"], exact: []
    },
    { name: "Cdiscount", domains: ["cdiscount.com"], contains: ["cdiscount"], exact: [] },
    { name: "Best Buy", domains: ["bestbuy.com", "bestbuy.ca"], contains: ["bestbuy"], exact: [] },
    {
      name: "Jumia",
      domains: ["jumia.com", "jumia.com.ng", "jumia.co.ke", "jumia.com.tn", "jumia.ma", "jumia.com.eg", "jumia.ci",
        "jumia.com.gh", "jumia.sn", "jumia.ug", "jumia.dz", "jumia.is"],
      contains: ["jumia"], exact: []
    },
    {
      name: "PayPal",
      domains: ["paypal.com", "paypal.me", "paypalobjects.com", "paypal-community.com", "paypal.fr", "paypal.de", "paypal.co.uk"],
      contains: ["paypal"], exact: []
    },
    {
      name: "Carrefour",
      domains: ["carrefour.fr", "carrefour.com", "carrefour.tn", "carrefour.es", "carrefour.it", "carrefour.be"],
      contains: ["carrefour"], exact: []
    },
    // Tunisian online shops.
    { name: "Mytek", domains: ["mytek.tn"], contains: ["mytek"], exact: [] },
    { name: "Tunisianet", domains: ["tunisianet.com.tn"], contains: ["tunisianet"], exact: [] },
    { name: "SpaceNet", domains: ["spacenet.tn"], contains: [], exact: ["spacenet"] },
    { name: "MegaPC", domains: ["megapc.tn"], contains: [], exact: ["megapc"] }
  ];

  // Words that fake shop domains put next to the brand name ("amazon-deals",
  // "paypal-verify", "jumia-promo"), in English and French. A brand name with
  // none of them and no disguise ("amazon-trees.org", "carrefour-des-arts.fr")
  // is probably a site about something else, so it only costs a few points.
  const LURE_WORDS = [
    "login", "logon", "signin", "verify", "verification", "secure", "security", "account", "update",
    "confirm", "support", "help", "service", "customer", "care", "refund", "billing", "payment", "invoice",
    "order", "gift", "card", "prime", "deal", "offer", "promo", "coupon", "discount", "sale", "outlet",
    "shop", "store", "official", "online", "unlock", "suspend", "alert", "notice", "wallet", "reward",
    "prize", "winner", "free", "bonus", "claim", "track", "delivery", "shipping", "parcel", "recover",
    "reset", "password", "center", "centre", "team", "check", "client", "mail", "cash", "best", "cheap",
    "market", "black", "friday", "auth", "compte", "connexion", "securite", "paiement", "facture",
    "livraison", "colis", "remboursement", "cadeau", "gagnant", "offre", "soldes", "aide",
    // short ones only count as a whole word
    "pay", "app", "web", "id", "my", "vip", "win", "buy", "tn"
  ];

  function hasLureWord(pieces) {
    return pieces.some((piece) => LURE_WORDS.some((w) => piece === w || (w.length >= 4 && piece.includes(w))));
  }
  const BRAND_OF_DOMAIN = new Map();
  for (const brand of SHOP_BRANDS) for (const d of brand.domains) BRAND_OF_DOMAIN.set(d, brand.name);

  // TLDs that are cheap and very common in scam campaigns.
  const RISKY_TLDS = new Set([
    "shop", "xyz", "top", "click", "live", "buzz", "icu", "cyou", "rest",
    "monster", "cfd", "sbs", "online", "site", "store", "vip", "work", "fit",
    "loan", "win", "bid", "zip", "mov", "gq", "tk", "ml", "cf", "ga"
  ]);

  // Characters that look like Latin letters (digits, Cyrillic, Greek, ...).
  const HOMOGLYPHS = {
    "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g",
    "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x",
    "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ӏ": "l", "к": "k", "м": "m",
    "н": "h", "т": "t", "в": "b", "п": "n", "ɑ": "a", "ı": "i", "ɡ": "g",
    "ο": "o", "α": "a", "ν": "v", "ε": "e", "ρ": "p", "τ": "t", "κ": "k",
    "à": "a", "á": "a", "â": "a", "ä": "a", "ã": "a", "å": "a", "ā": "a",
    "è": "e", "é": "e", "ê": "e", "ë": "e", "ì": "i", "í": "i", "î": "i", "ï": "i",
    "ò": "o", "ó": "o", "ô": "o", "ö": "o", "õ": "o", "ø": "o", "ō": "o",
    "ù": "u", "ú": "u", "û": "u", "ü": "u", "ñ": "n", "ç": "c", "ż": "z", "ž": "z", "ź": "z"
  };
  // Letter pairs that read as one letter ("arnazon" -> "amazon").
  const DIGRAPHS = [["rn", "m"], ["vv", "w"]];

  // Second-level labels used under country TLDs (amazon.co.uk, amazon.com.br).
  const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu", "ne", "or"]);

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  // Registrable domain, e.g. "www.amazon.co.uk" -> "amazon.co.uk".
  function registrableDomain(host) {
    const labels = host.toLowerCase().replace(/\.$/, "").split(".");
    if (labels.length <= 2) return labels.join(".");
    const tld = labels[labels.length - 1];
    const sld = labels[labels.length - 2];
    const take = tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
    return labels.slice(-take).join(".");
  }

  function isOfficialAmazonHost(host) {
    return OFFICIAL_DOMAINS.has(registrableDomain(host));
  }

  // Name of the shop that owns this host ("eBay"), or null.
  function officialShopOf(host) {
    return BRAND_OF_DOMAIN.get(registrableDomain(host)) || null;
  }

  function isAmazonStoreHost(host) {
    return AMAZON_STORES.includes(registrableDomain(host));
  }

  function isIpAddress(host) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":") || /^\[.*\]$/.test(host);
  }

  // RFC 3492 punycode decoder, used to read "xn--" labels as Unicode.
  function punycodeDecode(input) {
    const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
    const output = [];
    let n = 128, i = 0, bias = 72;
    let basic = input.lastIndexOf("-");
    if (basic < 0) basic = 0;
    for (let j = 0; j < basic; j++) output.push(input.charCodeAt(j));
    const adapt = (delta, numPoints, first) => {
      let k = 0;
      delta = first ? Math.floor(delta / damp) : delta >> 1;
      delta += Math.floor(delta / numPoints);
      for (; delta > ((base - tMin) * tMax) >> 1; k += base) delta = Math.floor(delta / (base - tMin));
      return Math.floor(k + ((base - tMin + 1) * delta) / (delta + skew));
    };
    for (let index = basic > 0 ? basic + 1 : 0; index < input.length; ) {
      const oldi = i;
      for (let w = 1, k = base; ; k += base) {
        if (index >= input.length) return null;
        const c = input.charCodeAt(index++);
        const digit = c - 48 < 10 ? c - 22 : c - 65 < 26 ? c - 65 : c - 97 < 26 ? c - 97 : base;
        if (digit >= base) return null;
        i += digit * w;
        const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
        if (digit < t) break;
        w *= base - t;
      }
      const len = output.length + 1;
      bias = adapt(i - oldi, len, oldi === 0);
      n += Math.floor(i / len);
      i %= len;
      output.splice(i++, 0, n);
    }
    return String.fromCodePoint(...output);
  }

  function decodeLabel(label) {
    if (!label.startsWith("xn--")) return label;
    return punycodeDecode(label.slice(4)) || label;
  }

  // Map homoglyphs to the Latin letters they imitate.
  function skeleton(text) {
    let out = "";
    for (const ch of text.toLowerCase().normalize("NFC")) out += HOMOGLYPHS[ch] || ch;
    for (const [from, to] of DIGRAPHS) out = out.split(from).join(to);
    return out;
  }

  // Edit distance that counts a swap of two neighbouring letters as one edit.
  function editDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
      }
    }
    return d[a.length][b.length];
  }

  // Decide whether a host imitates a known shop.
  // Returns null or { brand: "Amazon", name: "amazon", kind, token }.
  // kind "brand-mention" is the weak case: the name with no lure word and no
  // disguise (see LURE_WORDS); it is not treated as a lookalike.
  function detectLookalike(host) {
    const match = findBrand(host);
    return match && match.kind !== "brand-mention" ? match : null;
  }

  function findBrand(host) {
    if (officialShopOf(host) || isIpAddress(host)) return null;
    const labels = host.toLowerCase().split(".");
    const suffixLength = registrableDomain(host).split(".").length - 1;
    const named = labels.slice(0, labels.length - suffixLength); // drop the TLD part

    const labelSkeletons = named.map((l) => skeleton(decodeLabel(l)));
    let mention = null;

    for (const rawLabel of named) {
      const label = decodeLabel(rawLabel);
      const parts = label.split("-").filter(Boolean);
      const tokens = new Set([label, label.replace(/-/g, ""), ...parts]);
      for (const token of tokens) {
        if (!token) continue;
        const skel = skeleton(token);
        const disguised = skel !== token;

        for (const shop of SHOP_BRANDS) {
          const found = (kind, name) => ({ brand: shop.name, name, token, kind });
          // The brand name written plainly: a lookalike only with a lure word
          // around it, or as a whole label of its own ("amazon.verify-account.ru").
          const plain = (name) => {
            if (disguised) return found("homoglyph", name);
            const others = [
              ...labelSkeletons.flatMap((l) => l.split("-")).flatMap((p) => p.split(name)),
              ...labelSkeletons.filter((l) => l !== skeleton(label))
            ].filter(Boolean);
            if (labelSkeletons.includes(name) || hasLureWord(others)) return found("brand-in-domain", name);
            return found("brand-mention", name);
          };
          for (const name of shop.contains) {
            if (skel.includes(name)) {
              // One or two letters added to the name ("paypall", "amazons"): a typo-squat.
              if (!disguised && skel !== name && skel.length <= name.length + 2 && name.length >= 5) return found("typo", name);
              const result = plain(name);
              if (result.kind !== "brand-mention") return result;
              mention = mention || result;
            } else if (name.length >= 6 && skel.length >= name.length - 1 && editDistance(skel, name) === 1) {
              return found("typo", name);
            }
          }
          for (const name of shop.exact) {
            if (skel === name) {
              const result = plain(name);
              if (result.kind !== "brand-mention") return result;
              mention = mention || result;
            }
          }
        }
      }
    }
    return mention;
  }

  // ---------------------------------------------------------------------------
  // URL and redirect checks
  // ---------------------------------------------------------------------------

  function checkUrl(loc, official, out) {
    const host = loc.hostname.toLowerCase();

    if (loc.protocol !== "https:") {
      out.penalty(40, "Page is not served over HTTPS");
    } else {
      out.good("Connection uses HTTPS");
    }

    // Long Amazon URLs are normal (tracking parameters), so the generic URL
    // heuristics only run on other sites.
    if (official) return;

    if (isIpAddress(host)) out.penalty(30, "Site uses a bare IP address instead of a domain name");
    if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(loc.href)) {
      out.penalty(30, "URL hides the real site behind an \"@\" sign");
    }
    if (host.split(".").some((l) => l.startsWith("xn--"))) {
      out.penalty(15, "Domain uses punycode (international characters), a common disguise");
    }

    const extraLabels = host.split(".").length - registrableDomain(host).split(".").length;
    if (extraLabels >= 3) out.penalty(10, `Domain has ${extraLabels} levels of subdomains`);
    const hyphens = (registrableDomain(host).match(/-/g) || []).length;
    if (hyphens >= 2) out.penalty(10, `Domain name contains ${hyphens} hyphens`);

    const tld = host.split(".").pop();
    if (RISKY_TLDS.has(tld)) out.penalty(10, `Domain ends in ".${tld}", a TLD often used by scam sites`);

    // Length of the address without the query string.
    const length = (loc.origin + loc.pathname).length;
    if (length > 150) out.penalty(15, `URL is very long (${length} characters)`);
    else if (length > 75) out.penalty(5, `URL is long (${length} characters)`);
  }

  function checkRedirects(loc, doc, out) {
    // HTTP redirects that led to this page (same-site only; browsers hide the rest).
    try {
      const [nav] = performance.getEntriesByType("navigation");
      if (nav && nav.redirectCount > 0) {
        out.info(`Page was reached after ${nav.redirectCount} redirect(s)`);
      }
    } catch (_) { /* performance API not available */ }

    const siteOf = (h) => registrableDomain(h);
    const here = siteOf(loc.hostname);

    // Another website's address hidden in a query parameter (open-redirect trick).
    try {
      const params = new URLSearchParams(loc.search);
      for (const [key, value] of params) {
        if (!/^https?:\/\//i.test(value)) continue;
        const target = new URL(value);
        if (siteOf(target.hostname) !== here && !officialShopOf(target.hostname)) {
          out.penalty(15, `URL parameter "${key}" points to another site (${target.hostname})`);
          break;
        }
      }
    } catch (_) { /* malformed URL in a parameter: ignore */ }

    // <meta http-equiv="refresh"> that sends the visitor to another site.
    if (doc) {
      const meta = doc.querySelector('meta[http-equiv="refresh" i]');
      const match = meta && /url\s*=\s*['"]?([^'";]+)/i.exec(meta.getAttribute("content") || "");
      if (match) {
        try {
          const target = new URL(match[1], loc.href);
          if (siteOf(target.hostname) !== here) {
            out.penalty(20, `Page auto-redirects to another site (${target.hostname})`);
          }
        } catch (_) { /* ignore */ }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Off-Amazon contact scan (genuine Amazon pages only)
  // ---------------------------------------------------------------------------

  // Parts of an Amazon page written by sellers, buyers or advertisers.
  const SCAN_AREAS = {
    "seller description": [
      "#feature-bullets", "#productDescription", "#productDescription_feature_div",
      "#aplus", "#aplus_feature_div", "#bookDescription_feature_div",
      "#seller-profile-container", "#about-seller", "#page-section-detail-seller-info"
    ],
    "Q&A": [
      "#ask-btf_feature_div", "#ask-btf-container", "[data-hook='ask-btf']",
      ".askTeaserQuestions", "#askDPSearchResults", ".a-section.askQuestionsSection"
    ],
    ads: [
      "[data-component-type='sp-sponsored-result']", "[cel_widget_id*='sp_detail']",
      "[cel_widget_id*='sp_atf']", "[cel_widget_id*='sp_btf']",
      "#sp_detail", "#sp_detail2", ".sp_desktop_sponsored_label", "[data-ad-details]"
    ]
  };

  const OFF_PLATFORM_PATTERNS = [
    /\b(contact|reach|message|email|text|call|dm)\s+(me|us)\s+(directly|outside|off|via|on|at)\b/i,
    /\b(off|outside( of)?)\s+amazon\b/i,
    /\bnot\s+through\s+amazon\b/i,
    /\b(buy|order|purchase)\s+(it\s+)?directly\s+from\s+(me|us|our\s+(web)?site)\b/i,
    /\bcheaper\s+on\s+our\s+(web)?site\b/i
  ];

  const PAYMENT_PATTERN =
    /\b(pay|payment|send money)\b[^.!?\n]{0,40}\b(western union|moneygram|zelle|cash ?app|venmo|paypal friends|bank transfer|wire transfer|gift ?cards?|bitcoin|crypto|usdt)\b/i;

  const MESSENGER_PATTERN = /\b(whats\s?app|wa\.me|telegram|t\.me\/|signal app|wechat|viber)\b/i;
  // Phone number with an international prefix, or near a "call/text" word.
  const PHONE_PATTERN =
    /(?:\+|\b00)\d[\d\s().-]{7,}\d|\b(?:call|text|phone|tel|whats\s?app)\b[^\d\n]{0,15}\d[\d\s().-]{7,}\d/i;
  const EMAIL_PATTERN = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;

  // Short quote around a match, cut on word boundaries.
  function snippet(text, match) {
    const start = Math.max(0, match.index - 25);
    const end = Math.min(text.length, match.index + match[0].length + 25);
    let quote = text.slice(start, end).replace(/\s+/g, " ").trim();
    if (start > 0) quote = "..." + quote.replace(/^\S*\s/, "");
    if (end < text.length) quote = quote.replace(/\s\S*$/, "") + "...";
    return quote;
  }

  function scanAmazonPage(doc, out) {
    const findings = { links: [], messengers: [], offPlatform: [], payments: [], emails: [] };
    let areasFound = 0;

    for (const [area, selectors] of Object.entries(SCAN_AREAS)) {
      const nodes = new Set();
      for (const sel of selectors) doc.querySelectorAll(sel).forEach((el) => nodes.add(el));
      if (nodes.size === 0) continue;
      areasFound++;

      for (const node of nodes) {
        for (const a of node.querySelectorAll("a[href]")) {
          let url;
          try { url = new URL(a.getAttribute("href"), doc.baseURI); } catch (_) { continue; }
          if (!/^https?:$/.test(url.protocol) || isOfficialAmazonHost(url.hostname)) continue;
          findings.links.push(`${area}: link to ${url.hostname}`);
        }

        const text = node.innerText || node.textContent || "";
        let m;
        if ((m = MESSENGER_PATTERN.exec(text)) || (m = PHONE_PATTERN.exec(text))) {
          findings.messengers.push(`${area}: "${snippet(text, m)}"`);
        }
        for (const p of OFF_PLATFORM_PATTERNS) {
          if ((m = p.exec(text))) { findings.offPlatform.push(`${area}: "${snippet(text, m)}"`); break; }
        }
        if ((m = PAYMENT_PATTERN.exec(text))) findings.payments.push(`${area}: "${snippet(text, m)}"`);
        if ((m = EMAIL_PATTERN.exec(text))) findings.emails.push(`${area}: "${m[0]}"`);
      }
    }

    const report = (list, points, label) => {
      if (list.length === 0) return;
      const unique = [...new Set(list)];
      out.penalty(points, `${label} (${unique.slice(0, 2).join("; ")}${unique.length > 2 ? "; ..." : ""})`);
    };
    report(findings.links, 15, "Outbound link to a non-Amazon site");
    report(findings.messengers, 25, "WhatsApp/Telegram or phone number in the listing");
    report(findings.offPlatform, 25, "Seller asks to deal outside Amazon");
    report(findings.payments, 25, "Asks for off-platform payment");
    report(findings.emails, 10, "Email address in the listing");

    const total = Object.values(findings).reduce((n, l) => n + l.length, 0);
    if (areasFound > 0 && total === 0) {
      out.good("No off-Amazon links or contact requests in seller text, Q&A or ads");
    }
    return findings;
  }

  // ---------------------------------------------------------------------------
  // Online check: threat feeds and URL model (backend, POST /check/url)
  // ---------------------------------------------------------------------------

  // Pages worth sending to the backend: web pages that are not an official
  // shop and not on the local network (router pages, dev servers).
  function shouldCheckOnline(location) {
    if (!/^https?:$/.test(location.protocol)) return false;
    const host = location.hostname.toLowerCase();
    if (!host || officialShopOf(host)) return false;
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".localhost") || !host.includes(".")) return false;
    if (/^(10|127)\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    if (/^169\.254\./.test(host) || host.startsWith("[")) return false;
    return true;
  }

  // Adds the backend's answer to the result of analyze():
  //  - a threat feed lists the page: score 0, and the Trust Score is capped
  //    like on a lookalike domain;
  //  - URL model probability >= MODEL_HIGH: -35, >= MODEL_MEDIUM: -15,
  //    lower: shown as info only.
  // remote: { ok: true, data: <UrlResponse> } or { ok: false } (backend off).
  function applyOnlineCheck(result, remote, cfg = {}) {
    const high = cfg.URL_MODEL_HIGH ?? 0.9;
    const medium = cfg.URL_MODEL_MEDIUM ?? 0.75;
    const signals = [...result.signals];
    let score = result.score;
    const online = { checked: false, reported: false, sources: [], probability: null };

    if (!remote || !remote.ok || !remote.data) {
      signals.push({ level: "info", text: "Threat feeds and URL model not checked (backend not running)" });
      return { ...result, signals, online };
    }
    const { feeds, model } = remote.data;
    online.checked = true;

    if (feeds && feeds.listed) {
      online.reported = true;
      online.sources = feeds.sources;
      score = 0;
      signals.push({ level: "bad", text: `Reported phishing site: listed by ${feeds.sources.join(", ")}` });
    } else if (feeds && feeds.checked.length) {
      signals.push({ level: "good", text: `Not reported by ${feeds.checked.join(", ")}` });
    }

    if (model && typeof model.probability === "number") {
      const p = model.probability;
      online.probability = p;
      const pct = Math.round(p * 100);
      const why = model.reasons && model.reasons.length ? `: ${model.reasons.join(", ")}` : "";
      if (p >= high) {
        score -= 35;
        signals.push({ level: "bad", text: `URL model: ${pct}% likely phishing${why}` });
      } else if (p >= medium) {
        score -= 15;
        signals.push({ level: "bad", text: `URL model: ${pct}% likely phishing${why}` });
      } else {
        signals.push({ level: p >= 0.5 ? "info" : "good", text: `URL model: ${pct}% likely phishing` });
      }
    }

    return { ...result, score: Math.max(0, Math.min(100, score)), signals, online };
  }

  // ---------------------------------------------------------------------------
  // Module
  // ---------------------------------------------------------------------------

  TrustGuard.phishing = {
    name: "Phishing & URL Guard",

    // Exposed for content.js and tests.
    registrableDomain,
    isOfficialAmazonHost,
    isAmazonStoreHost,
    officialShopOf,
    SHOP_BRANDS,
    detectLookalike,
    findBrand,
    shouldCheckOnline,
    applyOnlineCheck,
    skeleton,
    editDistance,
    punycodeDecode,

    analyze(location, doc) {
      const signals = [];
      let score = 100;
      const out = {
        penalty(points, text) { score -= points; signals.push({ level: "bad", text }); },
        good(text) { signals.push({ level: "good", text }); },
        info(text) { signals.push({ level: "info", text }); }
      };

      const host = location.hostname.toLowerCase();
      const shop = officialShopOf(host);
      const official = Boolean(shop);
      const lookalike = detectLookalike(host);

      if (official) {
        out.good(`${registrableDomain(host)} is an official ${shop} domain`);
      } else if (lookalike) {
        const how = {
          homoglyph: `disguises "${lookalike.name}" with lookalike characters ("${lookalike.token}")`,
          typo: `is a misspelling of "${lookalike.name}" ("${lookalike.token}")`,
          "brand-in-domain": `uses the name "${lookalike.name}" but is not an official ${lookalike.brand} domain`
        }[lookalike.kind];
        out.penalty(100, `Lookalike domain: ${host} ${how}`);
      } else {
        const mention = findBrand(host);
        if (mention) {
          out.penalty(10, `${host} uses the name "${mention.name}" but is not an official ${mention.brand} domain`);
        }
      }

      checkUrl(location, official, out);
      checkRedirects(location, doc, out);

      let offAmazon = null;
      if (official && doc && isAmazonStoreHost(host)) offAmazon = scanAmazonPage(doc, out);

      return {
        score: Math.max(0, Math.min(100, score)),
        signals,
        status: "ok",
        official,
        shop,
        lookalike: Boolean(lookalike),
        lookalikeDetail: lookalike,
        offAmazon
      };
    }
  };
})();
