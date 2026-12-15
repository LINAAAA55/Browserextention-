// Background service worker:
//  - stores the latest report per tab (chrome.storage.session) for the popup
//  - shows the Trust Score on the toolbar badge
//  - forwards review texts to the FastAPI backend (stub until the model exists)

const BACKEND_URL = "http://localhost:8000";
const REVIEW_ENDPOINT = "/predict/reviews";
const BACKEND_TIMEOUT_MS = 400;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "TRUST_REPORT" && sender.tab) {
    saveReport(sender.tab.id, message.report);
    return false;
  }
  if (message.type === "PREDICT_REVIEWS") {
    predictReviews(message.reviews).then(sendResponse);
    return true; // keep the channel open for the async response
  }
  return false;
});

async function saveReport(tabId, report) {
  await chrome.storage.session.set({ [`report:${tabId}`]: report });

  const score = report.trustScore;
  const text = typeof score === "number" ? String(score) : "";
  const color = score == null ? "#888888" : score >= 70 ? "#1e8e3e" : score >= 40 ? "#f29900" : "#d93025";
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setBadgeBackgroundColor({ tabId, color });
}

// Stub call to the future FastAPI backend.
async function predictReviews(reviews) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BACKEND_TIMEOUT_MS);
  try {
    const res = await fetch(BACKEND_URL + REVIEW_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reviews }),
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
