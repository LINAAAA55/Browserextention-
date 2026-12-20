// Background service worker:
//  - stores the latest report per tab (chrome.storage.session) for the popup
//  - shows the Trust Score on the toolbar badge
//  - forwards review texts and page addresses to the FastAPI backend (content
//    scripts cannot call localhost)

importScripts("/src/shared/config.js");
const { BACKEND_URL, REVIEW_ENDPOINT, BACKEND_TIMEOUT_MS, URL_CHECK_ENDPOINT, URL_CHECK_TIMEOUT_MS } = self.TrustGuard.config;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "TRUST_REPORT" && sender.tab) {
    saveReport(sender.tab.id, message.report);
    return false;
  }
  if (message.type === "PREDICT_REVIEWS") {
    predictReviews(message.reviews).then(sendResponse);
    return true; // keep the channel open for the async response
  }
  if (message.type === "CHECK_URL") {
    checkUrl(message.url).then(sendResponse);
    return true;
  }
  return false;
});

async function saveReport(tabId, report) {
  await chrome.storage.session.set({ [`report:${tabId}`]: report });

  const score = report.trustScore;
  const text = typeof score === "number" ? String(score) : "";
  const color = score == null ? "#888888" : score >= 70 ? "#1e8e3e" : score >= 40 ? "#e37400" : "#d93025";
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setBadgeBackgroundColor({ tabId, color });
}

// Sends only the review texts. Any failure (backend not started, timeout,
// error) returns ok: false, and the Review module is then left out.
async function predictReviews(reviews) {
  if (!Array.isArray(reviews) || !reviews.every((r) => typeof r === "string")) {
    return { ok: false, error: "bad request" };
  }
  return postToBackend(REVIEW_ENDPOINT, { reviews }, BACKEND_TIMEOUT_MS);
}

// Sends only the page address, without its #fragment, to the local backend,
// which checks it against the threat feeds and the URL model.
async function checkUrl(url) {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return { ok: false, error: "bad request" };
  return postToBackend(URL_CHECK_ENDPOINT, { url: url.split("#")[0].slice(0, 2048) }, URL_CHECK_TIMEOUT_MS);
}

async function postToBackend(endpoint, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(BACKEND_URL + endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true, data: await res.json() };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    clearTimeout(timer);
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(`report:${tabId}`);
});
