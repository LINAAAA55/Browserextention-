# TrustGuard AI

A Chrome extension (Manifest V3) that gives Amazon product pages an explainable
**Trust Score (0–100)**, built from four sub-scores:

```
TrustScore = 0.50 × ReviewScore + 0.20 × PhishingScore + 0.15 × AdScore + 0.15 × SellerScore
```

If the Phishing score drops below 40, the final score is capped at 30
(a lookalike site should never look trustworthy). On pages that are not Amazon
product pages, only the Phishing check runs.

> Status: **skeleton**. The modules return placeholder scores (50). The only real
> check so far is HTTPS. The ML fake-review backend comes last.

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
src/modules/scamAds.js          Heuristic 2: Scam Ad Detector
src/modules/sellerTrust.js      Heuristic 3: Seller Trust Signals
src/modules/reviews.js          ML: Fake Review Detector (calls the backend)
src/content/content.js          runs the modules, computes the score
src/background/service-worker.js stores reports, badge, backend calls
src/popup/                      popup UI
```

Each module exposes `analyze(...)` and returns:

```js
{ score: 0-100 | null, signals: [{ level: "good" | "bad" | "info", text }], status }
```

## Backend (later)

The extension already calls `POST http://localhost:8000/predict/reviews` with
`{ "reviews": [...] }` and expects `{ "fake_probabilities": [...] }`. If the
backend is not running, the Review module falls back to the placeholder score.
