"""The trained model plugs in through TRUSTGUARD_MODEL_PATH without other changes."""
import pytest

from app.scorers import HeuristicScorer, ModelScorer, load_scorer


class FakePipeline:
    classes_ = ["OR", "CG"]  # labels of the public Amazon fake review dataset

    def predict_proba(self, reviews):
        return [[0.2, 0.8] if "!" in r else [0.9, 0.1] for r in reviews]


def test_falls_back_to_heuristic_without_model(tmp_path):
    assert isinstance(load_scorer(""), HeuristicScorer)
    assert isinstance(load_scorer(str(tmp_path / "missing.joblib")), HeuristicScorer)


def test_broken_model_file_falls_back(tmp_path):
    path = tmp_path / "broken.joblib"
    path.write_text("not a model")

    def loader(_):
        raise ValueError("bad file")

    assert isinstance(load_scorer(str(path), loader=loader), HeuristicScorer)


def test_model_probabilities_use_the_fake_class(tmp_path):
    path = tmp_path / "reviews_lr.joblib"
    path.write_text("x")
    scorer = load_scorer(str(path), loader=lambda _: FakePipeline())
    assert isinstance(scorer, ModelScorer)
    assert scorer.name == "model:reviews_lr"
    scorer.use_rules = False  # model alone
    out = scorer.score(["Wow!", "Works as described."])
    assert [o.fake_probability for o in out] == [0.8, 0.1]
    assert all(o.reasons for o in out)


def test_real_tfidf_pipelines():
    sklearn = pytest.importorskip("sklearn")
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import make_pipeline
    from sklearn.svm import LinearSVC

    texts = [
        "amazing best product ever highly recommend", "perfect love it five stars",
        "best purchase amazing must buy", "awesome perfect amazing",
        "the strap broke after two weeks", "battery lasts nine hours but the screen is dim",
        "fits well, a bit tight around the shoulders", "arrived late and the box was damaged",
    ]
    labels = ["CG"] * 4 + ["OR"] * 4
    for clf in (LogisticRegression(), LinearSVC()):
        pipeline = make_pipeline(TfidfVectorizer(), clf).fit(texts, labels)
        scorer = ModelScorer(pipeline)
        fake, real = scorer.score(["amazing perfect, best ever", "the strap broke after a week"])
        assert fake.fake_probability > 0.5 > real.fake_probability
        assert fake.reasons[0].startswith("Reads like computer-generated text")


def test_model_and_rules_combine_as_noisy_or():
    class SureItIsHuman:
        classes_ = [0, 1]

        def predict_proba(self, reviews):
            return [[0.99, 0.01] for _ in reviews]

    scorer = ModelScorer(SureItIsHuman())
    spam, detailed = scorer.score([
        "AMAZING!!! BEST LAMP EVER!!! Buy it now!",
        "After three months the hinge is loose, but the screen is still fine and it charges in 2 hours, "
        "which is what I expected for the price and size of this thing, though I wish it were lighter.",
    ])
    # Written by a person does not mean honest: the rules still flag the spam.
    assert spam.fake_probability > 0.8
    assert detailed.fake_probability < 0.05


# The model shipped in models/, trained on the Fake Reviews Dataset.

def test_shipped_model_loads():
    from app import config

    scorer = load_scorer(config.MODEL_PATH)
    assert isinstance(scorer, ModelScorer)
    assert list(scorer.pipeline.classes_) == ["CG", "OR"]


def test_shipped_model_separates_reviews():
    from app import config
    from tests.test_api import FAKE, GENUINE

    scorer = load_scorer(config.MODEL_PATH)
    genuine = [s.fake_probability for s in scorer.score(GENUINE)]
    fake = [s.fake_probability for s in scorer.score(FAKE)]
    assert max(genuine) < 0.5 < min(fake)


def test_only_english_reviews_go_to_the_model():
    from app.scorers.model import is_english

    assert is_english("The shoes fit well but the sole wore out after two months.")
    assert is_english("Great!")
    assert not is_english("Très bon produit, livré rapidement. La qualité est correcte pour le prix.")
    assert not is_english("Sehr gutes Produkt, schnelle Lieferung, aber die Anleitung ist schlecht.")
    assert not is_english("منتج رائع وجودة ممتازة")

    class Counting:
        classes_ = [0, 1]
        seen = []

        def predict_proba(self, reviews):
            self.seen.extend(reviews)
            return [[0.1, 0.9] for _ in reviews]

    model = Counting()
    english = "The handle broke after a week and the seller did not answer my emails."
    french = "Produit reçu cassé, le vendeur ne répond pas à mes messages. Je déconseille ce vendeur."
    out_en, out_fr = ModelScorer(model).score([english, french])
    assert model.seen == [english]
    assert out_en.fake_probability >= 0.9
    assert out_fr.reasons[-1] == "In French: checked with the rule signals only (no model for this language)"
    assert out_fr.fake_probability < 0.5
