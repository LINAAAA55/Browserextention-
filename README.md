# TrustGuard AI

A Chrome extension (Manifest V3) that gives Amazon product pages an explainable
**Trust Score (0–100)**, built from four sub-scores:

```
TrustScore = 0.50 × ReviewScore + 0.20 × PhishingScore + 0.15 × AdScore + 0.15 × SellerScore
```

If the domain imitates Amazon (e.g. `amaz0n-deals.shop`), the final score is
capped at **10** and a red warning bar is shown on the page. Otherwise, if the
Phishing score drops below 40, the final score is capped at 30. On pages that
are not Amazon product pages, only the Phishing check runs.

> Status: the **Phishing & URL Guard**, **Scam Ad Detector** and **Seller
> Trust Signals** are implemented. The Review module still returns a
> placeholder score (50). The ML fake-review backend comes last.

## Phishing & URL Guard

Runs on every page (`src/modules/phishing.js`):

| Check | Effect |
|---|---|
| Official Amazon domain (amazon.com, .co.uk, .de, .co.jp, ... and amzn.to, media-amazon.com, ...) | confirmed as genuine |
| Lookalike domain: brand name in a non-Amazon domain (`amazon-deals.shop`), homoglyphs (`amaz0n`, `arnazon`, Cyrillic `а` via punycode), one-letter typos (`amazn`, `amzaon`) | score 0, Trust Score capped at 10, in-page warning |
| No HTTPS | −40 |
| IP address as host, `@` in the URL | −30 each |
| Punycode (`xn--`) domain | −15 |
| 3+ subdomain levels, 2+ hyphens in the domain, risky TLD (.shop, .xyz, .top, ...) | −10 each |
| URL length (without query) > 75 / > 150 characters | −5 / −15 |
| Query parameter pointing to another site (open redirect), meta refresh to another site | −15 / −20 |
| HTTP redirects before the page | shown as info |

On genuine Amazon store pages it also scans the seller description, Q&A and
sponsored ads for:

| Finding | Effect |
|---|---|
| Link to a non-Amazon site | −15 |
| WhatsApp / Telegram / phone number | −25 |
| "Contact me directly / off Amazon" text | −25 |
| Off-platform payment (Western Union, Zelle, gift cards, crypto, ...) | −25 |
| Email address | −10 |

## Scam Ad Detector

Runs on Amazon product pages (`src/modules/scamAds.js`) and gives the
**AdScore** (0–100), worth 15% of the Trust Score. It starts at 100 and each
problem takes points off; the popup lists every deduction with its points,
problems first.

| Signal | Effect |
|---|---|
| Countdown timer that restarts on reload (end time later than on the last visit, or still running after it should have ended) | −35 |
| Countdown timer in the seller's own text (title, bullets, description, A+ content) or in an ad | −25 |
| Amazon's own deal timer (Lightning / Limited time deal) | shown as info, checked again on every reload |
| Discount over 80% (savings badge, or list price vs. price) | −30 |
| Discount of 70–80% | −10 |
| Savings badge that does not match the prices (more than 5 points apart) | −10 |
| "N% off" claim over 80% written in the listing or an ad | −20 |
| Urgency wording ("hurry", "only 2 left", "today only", "limited time offer", "N people viewing this", ... in EN, FR, DE, ES, IT): 1 / 2 / 3+ phrases | −10 / −15 / −25 |
| Sponsored ad links that leave Amazon: 1–2 / 3+ sites | −20 / −30 |

Only text the seller or advertiser controls is scanned for urgency and timers,
so Amazon's own "Only 3 left in stock" message never counts. Ad links are
followed through Amazon's own ad redirects (`/sspa/click?url=...`,
`amazon-adsystem.com`) to the real destination. To catch timers that restart,
the end time of each countdown is kept per product (ASIN) in
`chrome.storage.local` and compared on the next visit.

If no listing text, price or ads are found, the AdScore is left out and the
other weights are scaled up.

## Seller Trust Signals

Runs on Amazon product pages (`src/modules/sellerTrust.js`) and gives the
**SellerScore** (0–100), worth 15% of the Trust Score. It starts at 100 and
each problem takes points off; the popup lists every deduction with its points,
problems first.

| Signal | Effect |
|---|---|
| Sold by Amazon | no rating check needed |
| Seller rating ≥ 95% / 90–94% / 80–89% / below 80% positive | 0 / −10 / −25 / −40 |
| Seller ratings ≥ 1,000 / 100–999 / 20–99 / below 20 / none ("Just launched") | 0 / −5 / −15 / −25 / −30 |
| Third-party seller with no rating shown / no rating count shown | −15 / −5 |
| Seller name not shown | −10 |
| Fulfilled by Amazon / shipped by the seller | 0 / −10 |
| Returns through Amazon (free returns, "Returnable until ...", 30-day refund/replacement) | 0 |
| Seller's own return policy / no return policy shown / non-returnable | −5 / −5 / −15 |

If no seller details are found at all, the SellerScore is left out and the
other weights are scaled up, instead of guessing.

Amazon uses several buy-box layouts, so each value is looked up through a list
of selectors (the current `offer-display-feature` layout, the older tabular buy
box, and the one-line `#merchant-info` text), then read with text patterns that
also cover amazon.de, .fr, .es and .it wording. The seller rating is only read
next to the words "% positive", so the product's own review count is never
mistaken for the seller's.

## Tests

```
node --test tests/*.test.js
```

Needs Node 18 or later, no packages to install.

## Load the extension in Chrome

1. Clone the repository (in VS Code: *Source Control → Clone Repository*, or
   `git clone https://github.com/LINAAAA55/Browserextention-.git`).
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the repository folder (the one containing `manifest.json`).
5. Pin TrustGuard AI from the puzzle-piece menu.
6. Open any Amazon product page (a URL with `/dp/XXXXXXXXXX`), wait for it to load,
   then click the TrustGuard icon. The toolbar badge also shows the score.

After editing any file, click the **reload** arrow on the extension card in
`chrome://extensions`, then reload the web page.

**Debugging:** content script logs appear in the page's DevTools console
(look for `[TrustGuard]`). Service worker logs: click *service worker* on the
extension card. Popup: right-click the popup → *Inspect*.

## Project structure

```
manifest.json                   MV3 manifest
src/shared/config.js            weights, phishing gate, backend URL
src/shared/score.js             Trust Score formula
src/modules/phishing.js         Heuristic 1: Phishing & URL Guard (all pages)
src/modules/scamAds.js          Heuristic 2: Scam Ad Detector (AdScore)
src/modules/sellerTrust.js      Heuristic 3: Seller Trust Signals (SellerScore)
src/modules/reviews.js          ML: Fake Review Detector (calls the backend)
src/content/banner.js           red warning bar for lookalike domains
src/content/content.js          runs the modules, computes the score
src/background/service-worker.js stores reports, badge, backend calls
src/popup/                      popup UI
tests/                          unit tests (node --test)
```

Each module exposes `analyze(...)` and returns:

```js
{ score: 0-100 | null, signals: [{ level: "good" | "bad" | "info", text }], status }
```

## Backend (later)

The extension already calls `POST http://localhost:8000/predict/reviews` with
`{ "reviews": [...] }` and expects `{ "fake_probabilities": [...] }`. If the
backend is not running, the Review module falls back to the placeholder score.
