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
        assert fake.reasons[0].startswith("Words typical of fake reviews")
