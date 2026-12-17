# TrustGuard AI

A Chrome extension (Manifest V3) that gives product pages of online shops an
explainable **Trust Score (0–100)**, built from four sub-scores:

```
TrustScore = 0.50 × ReviewScore + 0.20 × PhishingScore + 0.15 × AdScore + 0.15 × SellerScore
```

If the domain imitates a big shop (e.g. `amaz0n-deals.shop`,
`ebay-account-verify.com`), the final score is capped at **10** and a red
warning bar is shown on the page. Otherwise, if the Phishing score drops below
40, the final score is capped at 30.

Where each module runs:

| Page | Phishing | Reviews | Ads | Seller |
|---|---|---|---|---|
| Product page on Amazon, eBay, Etsy, AliExpress (their own page layouts) | ✓ | ✓ | ✓ | ✓ |
| Product page of any other shop (Shopify, WooCommerce, ..., generic layout) | ✓ | ✓ | ✓ | ✓ |
| Any other page | ✓ | – | – | – |

When a module finds nothing to judge on a page, it is left out and the other
weights are scaled up.

> Status: the **Phishing & URL Guard**, **Scam Ad Detector** and **Seller
> Trust Signals** are implemented. The **Fake Review Detector** calls a local
> FastAPI backend that scores reviews with a TF-IDF + Logistic Regression model
> combined with rule-based signals.

## Phishing & URL Guard

Runs on every page (`src/modules/phishing.js`):

| Check | Effect |
|---|---|
| Official domain of a big shop: Amazon (amazon.com, .co.uk, .de, ... and amzn.to, media-amazon.com, ...), eBay, Walmart, AliExpress, Etsy, Temu, Shein, Zalando, Cdiscount, Best Buy, Jumia | confirmed as genuine |
| Lookalike domain: shop name in another domain (`amazon-deals.shop`, `ebay-account-verify.com`), homoglyphs (`amaz0n`, `wa1mart`, Cyrillic `а` via punycode), one-letter typos (`amazn`, `walmrat`) | score 0, Trust Score capped at 10, in-page warning naming the shop |

Short or common shop names (eBay, Etsy, Temu, Shein) are only matched as a
whole word, so `betsy.com` is not taken for Etsy, and typos are only checked
for names of 6 letters or more.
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

Runs on product pages of any shop (`src/modules/scamAds.js`) and gives the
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

### Ads outside Amazon

The same checks and points apply, read through the layout of each shop:

| Shop | Seller's own text | Platform deal timer (info only) | Prices |
|---|---|---|---|
| eBay | item title | auction / deal end time | price, strikethrough price |
| Etsy | title, description | sale countdown | price, strikethrough price |
| AliExpress | title, description | sale countdown | current, original and discount price |
| Any other shop | heading, description, announcement bar, and countdown, "N people viewing", stock-counter and sales-pop widgets | – | sale and compare-at price (Shopify, WooCommerce, ...), or the JSON-LD offer price |

On an independent shop the whole page is the seller's, so a countdown widget
counts against it even when it only shows digits (`00 : 09 : 59`). Its end time
is kept per page address, so a timer that restarts on reload is caught there too.

## Seller Trust Signals

Runs on product pages of any shop and gives the **SellerScore** (0–100),
worth 15% of the Trust Score. On Amazon it reads the buy box
(`src/modules/sellerTrust.js`, below); on other shops see *Seller checks
outside Amazon*. It starts at 100 and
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

### Seller checks outside Amazon

`src/modules/shopSeller.js`, same 100-point start.

**eBay, Etsy, AliExpress** (the third-party seller):

| Signal | Effect |
|---|---|
| Seller rating ≥ 95% / 90–94% / 80–89% / below 80% positive (Etsy stars × 20, so 4.8★ = 96%) | 0 / −10 / −25 / −40 |
| Ratings (eBay feedback score) or sales (Etsy): ≥ 1,000 / 100–999 / 20–99 / below 20 / none | 0 / −5 / −15 / −25 / −30 |
| No rating shown / new seller | −15 / −30 |
| Seller name not shown | −10 |
| Returns accepted / no return policy shown / returns not accepted | 0 / −5 / −15 |
| eBay Money Back Guarantee, Etsy Purchase Protection, AliExpress Buyer Protection | shown as info |

**Any other shop** (the shop is the seller), from its links, structured data and text:

| Signal | Effect |
|---|---|
| No email, phone number or address anywhere (links, page, JSON-LD) | −15 |
| Reachable only through WhatsApp or Telegram | −10 |
| No contact page | −10 |
| No return or refund policy / says all sales are final | −15 / −15 |
| No terms and conditions / no privacy policy | −5 / −5 |
| Asks for payment by gift card, crypto, Western Union, Zelle, ... | −30 |

These selectors were written from the shops' current page markup but could
not be checked against the live sites from the build environment; if a shop
changes its layout, the module finds nothing and is left out rather than
guessing.

## Fake Review Detector

Runs on product pages of any shop (`src/modules/reviews.js`) and gives the
**ReviewScore** (0–100), worth 50% of the Trust Score:

```
ReviewScore = 100 × (1 − mean fake probability of the reviews on the page)
```

A page counts as a product page when it is an Amazon `/dp/` page, or when the
shop describes a product in its structured data: JSON-LD `@type: Product`,
schema.org microdata, or Open Graph product tags (`src/modules/productPage.js`).
Most shop platforms publish these for search engines.

Review texts are read from, in this order:

1. Amazon's review markup (`data-hook="review-body"`, ...)
2. the shop's structured data: JSON-LD `Review` items and microdata `reviewBody`
3. common review widgets: Judge.me, Yotpo, Stamped, Okendo, Loox, Shopify
   Product Reviews, Reviews.io, WooCommerce, Bazaarvoice, PowerReviews, eBay, Etsy
4. only if fewer than 3 were found: elements whose class name marks them as a
   review's text (`review-body`, `ReviewText`, ...), keeping the innermost one,
   at least 4 words, and never a write-a-review form

The extension reads up to 50 reviews, each cut to 2,000 characters, and the
service worker sends them to the backend at
`http://localhost:8000/predict/reviews`. **Only the texts are sent**: no URL,
product id, reviewer name, rating or anything about the user. The backend
rejects any other field.

| Situation | Effect |
|---|---|
| Backend answers | ReviewScore from the backend; the popup shows how many reviews look fake and the reasons for the worst three |
| Fewer than 3 reviews on the page | left out of the Trust Score (the backend is not called) |
| No reviews found | left out of the Trust Score |
| Backend not running, error, or no answer within 400 ms | left out of the Trust Score, the popup says the backend is offline |

When the Review module is left out, the other weights are scaled up, as for the
other modules, instead of guessing a score.

## Review backend

A small FastAPI service in `backend/`. Each review gets a fake probability
(0–1) and the reasons behind it; the page gets the ReviewScore.

### Run it

Needs Python 3.12 or later (for scikit-learn 1.10, which the saved model was trained with).

```
cd backend
python -m venv .venv
.venv\Scripts\activate          # Windows
source .venv/bin/activate         # macOS / Linux
pip install -r requirements.txt
uvicorn app.main:app --port 8000
```

Leave it running while you browse. Check it at http://localhost:8000/health,
and try the endpoint at http://localhost:8000/docs.

### API

`POST /predict/reviews`

```json
{ "reviews": ["Great!!! Best ever!!!", "The strap broke after two weeks, but the shop replaced it ...", "Bright enough for reading."] }
```

```json
{
  "review_score": 46,
  "status": "ok",
  "review_count": 3,
  "min_reviews": 3,
  "suspicious_count": 2,
  "fake_probabilities": [0.792, 0.27, 0.567],
  "reviews": [
    { "index": 0, "fake_probability": 0.792, "suspicious": true,
      "reasons": ["Very short and generic praise", "Packed with hype words (3)", "Many exclamation marks"] },
    { "index": 1, "fake_probability": 0.27, "suspicious": false,
      "reasons": ["Describes use over time"] },
    { "index": 2, "fake_probability": 0.567, "suspicious": true,
      "reasons": ["Too short to say anything about the product"] }
  ],
  "scorer": "model:review_model",
  "latency_ms": 3.3
}
```

With fewer than 3 non-blank reviews, `status` is `too_few_reviews` and
`review_score` is `null` (each review is still scored). A review counts as
suspicious from a probability of 0.5. At most 100 reviews per call (more gives
HTTP 422); longer texts than 2,000 characters are cut. Review texts are never
logged or stored.

### How reviews are scored

A review counts as fake if it looks computer-generated (the trained model)
**or** shows the signs of a human-written fake: paid, copied or spam (the
rules). The two probabilities are combined as a noisy-OR:

```
fake probability = 1 − (1 − model probability) × (1 − rules probability)
```

**The model** (`backend/models/review_model.joblib`) is TF-IDF (word 1–2 grams
and character 3–5 grams) + Logistic Regression, trained on the
[Fake Reviews Dataset](https://osf.io/tyue9/) (Salminen et al., 2022, CC BY 4.0):
40,432 Amazon reviews, half written by people (OR) and half computer-generated
(CG). On a held-out 20% (8,087 reviews):

| Model | Accuracy | Precision (fake) | Recall (fake) | F1 (fake) | ROC AUC | Brier |
|---|---|---|---|---|---|---|
| **TF-IDF + Logistic Regression** (used) | 94.7% | 95.3% | 94.0% | 94.7% | 0.988 | 0.041 |
| TF-IDF + LinearSVC | 95.1% | 95.7% | 94.5% | 95.1% | 0.990 | 0.084 |

LinearSVC is half a point more accurate, but it gives no real probabilities,
and the ReviewScore averages probabilities, so the model with the lowest Brier
score (most accurate probabilities) is kept. Full results are in
`backend/models/review_model.json`.

**The rules** are needed because the dataset only separates computer-generated
text from text written by people. A low model probability means "written by a
person", not "honest": on its own the model rates "AMAZING!!! BEST LAMP EVER!!!
Buy it now!" as 99% human. With the rules it is 86% fake. Combining them costs
0.7 points of accuracy on the dataset's test split (94.7% → 94.0%).

The rules start from a probability of 0.10, and each signal found adds its
weight in log-odds (rules probability = sigmoid(−2.2 + sum of the weights)):

| Signal | Weight (log-odds) |
|---|---|
| Says the product was free or discounted in exchange for the review | +3.0 |
| Nearly the same text as another review on the page | +2.5 |
| Very short and generic praise ("Perfect, love it") | +1.6 |
| Contains a link, email, phone number, WhatsApp or Telegram | +1.5 |
| Packed with hype words ("amazing", "best", "highly recommend", ...) | +1.2 |
| Reads like an advert ("buy it now", "you won't regret", ...) | +1.0 |
| Repeats the same words over and over | +1.0 |
| Too short to say anything (under 5 words) | +0.8 |
| Many exclamation marks / many words in capitals | +0.7 each |
| Only praise, no downside mentioned | +0.5 |
| Describes use over time ("after three months") | −0.8 |
| Mentions downsides as well as upsides | −0.5 |
| Long review with concrete details (numbers) | −0.4 |

**Other languages:** the model only learned English, so reviews in another
language (checked by script and by the share of English function words) get
the rules alone, with the reason "Not in English: checked with the rule
signals only". The check lets through 99.6% of the English training reviews.
The rules include some French, German and Spanish hype words.

The reasons shown for each review are the rules that fired, plus "Reads like
computer-generated text" with the words that pushed the model most when the
model alone rates it 50% or more.

If the model file is missing or cannot be loaded (for example with another
scikit-learn version), the backend logs it and uses the rules alone
(`scorer` is then `heuristic-v1`). Check which one
is running at http://localhost:8000/health.

### Retraining the model

Download `fake reviews dataset.csv` from https://osf.io/tyue9/ (the dataset is
not stored in this repository), then:

```
cd backend
python training/train.py "path/to/fake reviews dataset.csv"
```

It trains both pipelines on the same 80/20 split (about a minute), prints
their reports, and overwrites `models/review_model.joblib` and
`models/review_model.json`. Restart the backend to use the new model.

To use another file, set `TRUSTGUARD_MODEL_PATH` (macOS / Linux:
`TRUSTGUARD_MODEL_PATH=other.joblib uvicorn app.main:app --port 8000`;
PowerShell: `$env:TRUSTGUARD_MODEL_PATH = "other.joblib"` first). Set it to
`none` to use the rules alone. Any scikit-learn pipeline works: the fake class
may be labelled `1`, `"fake"` or `"CG"`, and LinearSVC scores are turned into
probabilities with a sigmoid.

Other settings (environment variables): `TRUSTGUARD_MIN_REVIEWS` (3),
`TRUSTGUARD_MAX_REVIEWS` (100), `TRUSTGUARD_MAX_REVIEW_CHARS` (2000).

## Tests

Extension (Node 18 or later, no packages to install):

```
node --test tests/*.test.js
```

Backend (includes checks that the largest request allowed, 100 reviews of
2,000 characters, is scored in under 500 ms):

```
cd backend
pip install -r requirements-dev.txt
python -m pytest
```

## Load the extension in Chrome

1. Clone the repository (in VS Code: *Source Control → Clone Repository*, or
   `git clone https://github.com/LINAAAA55/Browserextention-.git`).
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the repository folder (the one containing `manifest.json`).
5. Pin TrustGuard AI from the puzzle-piece menu.
6. Start the review backend (see *Review backend → Run it*). Without it the
   extension still works, but the Review score is left out.
7. Open a product page on Amazon (a URL with `/dp/XXXXXXXXXX`) or on any other
   shop, wait for it to load, then click the TrustGuard icon. The toolbar badge
   also shows the score.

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
src/modules/phishing.js         Heuristic 1: Phishing & URL Guard (all pages, 11 big shops)
src/modules/scamAds.js          Heuristic 2: Scam Ad Detector (AdScore)
src/modules/sellerTrust.js      Heuristic 3: Seller Trust Signals on Amazon (SellerScore)
src/modules/shopSeller.js       Heuristic 3b: Seller Trust Signals on eBay, Etsy, AliExpress and other shops
src/modules/productPage.js      product page detection on any shop (structured data)
src/modules/reviews.js          Fake Review Detector (ReviewScore, calls the backend)
src/content/banner.js           red warning bar for lookalike domains
src/content/content.js          runs the modules, computes the score
src/background/service-worker.js stores reports, badge, backend calls
src/popup/                      popup UI
tests/                          unit tests (node --test)
backend/app/main.py             FastAPI app: /predict/reviews, /health
backend/app/scorers/            rule-based scorer, trained-model scorer
backend/models/                 trained model (joblib) and its test results
backend/training/train.py       trains and compares the two pipelines
backend/tests/                  backend tests (pytest)
```

Each module exposes `analyze(...)` and returns:

```js
{ score: 0-100 | null, signals: [{ level: "good" | "bad" | "info", text }], status }
```
