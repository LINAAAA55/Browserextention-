from app.scorers import HeuristicScorer

scorer = HeuristicScorer()


def reasons_of(text):
    return [r for _, r in scorer.features(text)]


def test_incentive_disclosure():
    assert any("free or at a discount" in r for r in reasons_of("I got this item at a discount in exchange for my honest review."))


def test_short_generic_praise():
    assert "Very short and generic praise" in reasons_of("Great product, love it")


def test_advert_and_contact():
    reasons = reasons_of("Best charger. Don't hesitate, contact me on whatsapp for a better price")
    assert "Reads like an advert" in reasons
    assert "Contains a link or contact details" in reasons


def test_near_duplicates_are_linked():
    text = "This blender is powerful and easy to clean, the jar is sturdy and the blades are sharp."
    other = "Bought it for my mother. The motor is quiet but the jar scratches easily after a month."
    scored = scorer.score([text, other, text.replace("sharp", "very sharp")])
    assert any("review #3" in r for r in scored[0].reasons)
    assert any("review #1" in r for r in scored[2].reasons)
    assert not any("Nearly the same" in r for r in scored[1].reasons)


def test_short_identical_praise_is_not_a_duplicate():
    scored = scorer.score(["Great!", "Great!"])
    assert not any("Nearly the same" in r for s in scored for r in s.reasons)


def test_genuine_signs_lower_the_probability():
    detailed = (
        "After three months of use the vacuum still works well on carpets, but the battery now lasts "
        "about 25 minutes instead of 40. The brush tangles with long hair, which is annoying. "
        "For 120 dollars it is decent, though I expected the battery to hold up better."
    )
    result = scorer.score([detailed])[0]
    assert result.fake_probability < 0.1
    assert "Describes use over time" in result.reasons


def test_no_signal_gives_base_probability():
    result = scorer.score(["The colour is slightly darker than in the photos and it fits my desk."])[0]
    assert result.reasons == ["No warning signs found"]
    assert 0.05 < result.fake_probability < 0.15


def test_heuristic_endpoint_scores(monkeypatch):
    """The rule-based scorer alone still separates the samples (used when no model loads)."""
    from fastapi.testclient import TestClient

    from app import main
    from tests.test_api import FAKE, GENUINE

    monkeypatch.setattr(main, "scorer", scorer)
    client = TestClient(main.app)
    genuine = client.post("/predict/reviews", json={"reviews": GENUINE}).json()
    fake = client.post("/predict/reviews", json={"reviews": FAKE}).json()
    assert genuine["scorer"] == "heuristic-v1"
    assert genuine["review_score"] >= 75 and genuine["suspicious_count"] == 0
    assert fake["review_score"] <= 40 and fake["suspicious_count"] == 3
