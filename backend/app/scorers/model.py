"""Trained model scorer (TF-IDF + Logistic Regression or LinearSVC).

Train a scikit-learn Pipeline whose last step is the classifier, save it with
joblib.dump(pipeline, "model.joblib"), then start the backend with
TRUSTGUARD_MODEL_PATH=model.joblib. Nothing else changes: the endpoint, the
response and the extension stay the same.

The fake class may be labelled 1, True, "fake" or "CG" (computer-generated, as
in the public Amazon fake review dataset). Classifiers without predict_proba
(LinearSVC) are turned into probabilities with a sigmoid of their decision
function. The heuristic reasons are still returned next to the model's own top
words, so the popup can keep explaining each review.
"""
import logging
import math
import os
from typing import Any, Callable, List, Optional

from .base import ReviewScorer, ScoredReview
from .heuristic import HeuristicScorer

log = logging.getLogger("trustguard")

FAKE_LABELS = (1, True, "fake", "FAKE", "CG", "cg", "computer-generated")


class ModelScorer(ReviewScorer):
    def __init__(self, pipeline: Any, name: str = "model"):
        self.pipeline = pipeline
        self.name = name
        self.explainer = HeuristicScorer()
        classes = list(getattr(pipeline, "classes_", [0, 1]))
        self.fake_index = next((classes.index(c) for c in FAKE_LABELS if c in classes), len(classes) - 1)

    def _probabilities(self, reviews: List[str]) -> List[float]:
        if hasattr(self.pipeline, "predict_proba"):
            return [float(row[self.fake_index]) for row in self.pipeline.predict_proba(reviews)]
        margins = self.pipeline.decision_function(reviews)
        sign = 1 if self.fake_index == 1 else -1
        return [1 / (1 + math.exp(-sign * float(m))) for m in margins]

    def _top_words(self, review: str, k: int = 3) -> List[str]:
        """Words of the review that push the linear model most toward 'fake', if it exposes them."""
        steps = getattr(self.pipeline, "steps", None)
        if not steps or len(steps) < 2:
            return []
        vectorizer, clf = steps[0][1], steps[-1][1]
        coef = getattr(clf, "coef_", None)
        if coef is None or not hasattr(vectorizer, "get_feature_names_out"):
            return []
        weights = coef[0] if self.fake_index == 1 else -coef[0]
        row = vectorizer.transform([review])
        names = vectorizer.get_feature_names_out()
        contrib = sorted(((row[0, j] * weights[j], names[j]) for j in row.nonzero()[1]), reverse=True)
        return [name for value, name in contrib[:k] if value > 0]

    def score(self, reviews: List[str]) -> List[ScoredReview]:
        probs = self._probabilities(reviews)
        heuristic = self.explainer.score(reviews)
        out = []
        for review, prob, h in zip(reviews, probs, heuristic):
            reasons = [r for r in h.reasons if r != "No warning signs found"]
            words = self._top_words(review)
            if words:
                reasons.insert(0, "Words typical of fake reviews: " + ", ".join(words))
            out.append(ScoredReview(fake_probability=round(prob, 3), reasons=reasons or ["No warning signs found"]))
        return out


def load_scorer(model_path: Optional[str] = None, loader: Optional[Callable[[str], Any]] = None) -> ReviewScorer:
    """Return the trained model if one is configured and loads, else the heuristic scorer."""
    if model_path and os.path.exists(model_path):
        try:
            if loader is None:
                import joblib  # only needed once a model exists

                loader = joblib.load
            pipeline = loader(model_path)
            name = "model:" + os.path.splitext(os.path.basename(model_path))[0]
            log.info("Loaded review model from %s", model_path)
            return ModelScorer(pipeline, name=name)
        except Exception:  # a broken model file must not take the backend down
            log.exception("Could not load %s, using the heuristic scorer", model_path)
    elif model_path:
        log.warning("Model file %s not found, using the heuristic scorer", model_path)
    return HeuristicScorer()
