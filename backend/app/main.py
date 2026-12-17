"""FastAPI backend that scores the reviews of a product page.

Run:  uvicorn app.main:app --port 8000   (from the backend folder)
Docs: http://localhost:8000/docs
"""
import logging
import time

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import config
from .schemas import ReviewRequest, ReviewResponse, ReviewResult
from .scorers import load_scorer

logging.basicConfig(level=logging.INFO)

app = FastAPI(title="TrustGuard review backend", version="0.1.0")

# The extension calls from its service worker, which host_permissions already
# allow; CORS is only opened to extension pages, never to websites.
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)

scorer = load_scorer(config.MODEL_PATH)
scorer.score(["warm-up"])  # the first call is slower; pay it at startup, not on a user's page


def review_score(probabilities):
    """ReviewScore = 100 x (1 - mean fake probability)."""
    return round(100 * (1 - sum(probabilities) / len(probabilities)))


@app.get("/health")
def health():
    return {"status": "ok", "scorer": scorer.name, "min_reviews": config.MIN_REVIEWS}


@app.post("/predict/reviews", response_model=ReviewResponse)
def predict_reviews(body: ReviewRequest) -> ReviewResponse:
    # Review texts are never logged or stored.
    started = time.perf_counter()
    reviews = body.reviews
    scored = scorer.score(reviews) if reviews else []
    probs = [s.fake_probability for s in scored]
    results = [
        ReviewResult(
            index=i,
            fake_probability=s.fake_probability,
            suspicious=s.fake_probability >= config.SUSPICIOUS_THRESHOLD,
            reasons=s.reasons,
        )
        for i, s in enumerate(scored)
    ]
    enough = len(reviews) >= config.MIN_REVIEWS
    return ReviewResponse(
        review_score=review_score(probs) if enough else None,
        status="ok" if enough else "too_few_reviews",
        review_count=len(reviews),
        min_reviews=config.MIN_REVIEWS,
        suspicious_count=sum(r.suspicious for r in results),
        fake_probabilities=probs,
        reviews=results,
        scorer=scorer.name,
        latency_ms=round((time.perf_counter() - started) * 1000, 2),
    )
