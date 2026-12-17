import time

import pytest
from fastapi.testclient import TestClient

from app import config
from app.main import app

client = TestClient(app)

GENUINE = [
    "I have used this kettle for about six months now. It boils 1.5 litres in under four minutes, "
    "but the lid hinge feels a bit flimsy and the cord could be longer. Still good value for the price.",
    "The fit is true to size. After two weeks of daily wear the stitching on the left shoe started "
    "to come loose, so I would only give it three stars. Comfortable though.",
    "Arrived quickly and well packed. The battery lasts roughly 9 hours with the screen at half "
    "brightness, which matches the description. The speakers are not very loud.",
]
FAKE = [
    "AMAZING!!! BEST PRODUCT EVER!!! Highly recommend, buy it now!",
    "Perfect! Love it!",
    "I received this product for free in exchange for my honest review. It is amazing, perfect "
    "and the best purchase I have made. Highly recommend!",
]


def post(reviews):
    return client.post("/predict/reviews", json={"reviews": reviews})


def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_response_shape():
    r = post(GENUINE + FAKE)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["review_count"] == 6
    assert 0 <= body["review_score"] <= 100
    assert len(body["fake_probabilities"]) == 6
    assert [x["index"] for x in body["reviews"]] == list(range(6))
    for item in body["reviews"]:
        assert 0 <= item["fake_probability"] <= 1
        assert item["reasons"]
        assert item["suspicious"] == (item["fake_probability"] >= config.SUSPICIOUS_THRESHOLD)
    assert body["scorer"] == "model:review_model"


def test_genuine_reviews_score_high_and_fake_ones_low():
    genuine = post(GENUINE).json()
    fake = post(FAKE).json()
    assert genuine["review_score"] >= 75
    assert genuine["suspicious_count"] == 0
    assert fake["review_score"] <= 40
    assert fake["suspicious_count"] == 3


def test_review_score_is_100_times_one_minus_mean():
    body = post(GENUINE + FAKE).json()
    probs = body["fake_probabilities"]
    assert body["review_score"] == round(100 * (1 - sum(probs) / len(probs)))


def test_too_few_reviews_gives_no_score():
    body = post(GENUINE[:2]).json()
    assert body["status"] == "too_few_reviews"
    assert body["review_score"] is None
    assert body["min_reviews"] == config.MIN_REVIEWS
    # Each review is still scored, so the popup can explain it.
    assert len(body["reviews"]) == 2


def test_empty_and_blank_reviews():
    body = post([]).json()
    assert body["status"] == "too_few_reviews"
    assert body["review_count"] == 0
    assert post(["   ", "", GENUINE[0]]).json()["review_count"] == 1


def test_only_review_texts_are_accepted():
    # No URL, product id or reviewer data may be sent.
    r = client.post("/predict/reviews", json={"reviews": GENUINE, "url": "https://www.amazon.com/dp/B000000000"})
    assert r.status_code == 422
    r = client.post("/predict/reviews", json={"reviews": [{"text": "x", "author": "Jane"}]})
    assert r.status_code == 422


def test_limits():
    assert post(["Fine."] * (config.MAX_REVIEWS + 1)).status_code == 422
    long_text = "word " * config.MAX_REVIEW_CHARS
    body = post([long_text] * 3).json()
    assert body["status"] == "ok"


@pytest.mark.parametrize("reviews", [
    (GENUINE + FAKE) * (config.MAX_REVIEWS // 6),  # a busy page
    [("The lid hinge feels flimsy and the cord is short. " * 60)[: config.MAX_REVIEW_CHARS]] * config.MAX_REVIEWS,  # the largest request allowed
], ids=["typical", "largest"])
def test_latency_under_500_ms(reviews):
    started = time.perf_counter()
    r = post(reviews)
    elapsed_ms = (time.perf_counter() - started) * 1000
    assert r.status_code == 200
    assert elapsed_ms < 500, f"took {elapsed_ms:.0f} ms"


def test_cors_only_for_extension_pages():
    ext = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
    r = client.options("/predict/reviews", headers={"Origin": ext, "Access-Control-Request-Method": "POST"})
    assert r.headers.get("access-control-allow-origin") == ext
    r = client.options("/predict/reviews", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in r.headers
