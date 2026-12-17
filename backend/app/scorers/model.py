"""Trained model scorer (TF-IDF + Logistic Regression or LinearSVC).

Train a scikit-learn Pipeline whose last step is the classifier, save it with
joblib.dump(pipeline, "model.joblib"), then start the backend with
TRUSTGUARD_MODEL_PATH=model.joblib. Nothing else changes: the endpoint, the
response and the extension stay the same.

The fake class may be labelled 1, True, "fake" or "CG" (computer-generated, as
in the public Amazon fake review dataset). Classifiers without predict_proba
(LinearSVC) are turned into probabilities with a sigmoid of their decision
function.

A review is fake if it is computer-generated OR it shows the signs of a
human-written fake (paid, copied, spam), so the two probabilities are combined
as a noisy-OR:

    fake probability = 1 - (1 - model probability) x (1 - rules probability)

The training data only separates computer-generated reviews from ones written
by people, so a low model probability means "written by a person", not
"honest": on its own the model rates "AMAZING!!! BEST EVER!!! Buy now!" as
genuine. The noisy-OR keeps such a review flagged by the rules, while the model
adds what the rules cannot see. On the dataset's test split this costs 0.7
points of accuracy (94.7% -> 94.0%). Pass use_rules=False for the model alone.
"""
import logging
import math
import os
from typing import Any, Callable, List, Optional

from .base import ReviewScorer, ScoredReview
from .heuristic import BIAS, HeuristicScorer, sigmoid

try:
    from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS as STOP_WORDS
except ImportError:  # pragma: no cover - sklearn is needed to load a model anyway
    STOP_WORDS = frozenset()

log = logging.getLogger("trustguard")

FAKE_LABELS = (1, True, "fake", "FAKE", "CG", "cg", "computer-generated")


class ModelScorer(ReviewScorer):
    def __init__(self, pipeline: Any, name: str = "model", use_rules: bool = True):
        self.pipeline = pipeline
        self.name = name
        self.use_rules = use_rules
        self.explainer = HeuristicScorer()
        classes = list(getattr(pipeline, "classes_", [0, 1]))
        self.fake_index = next((classes.index(c) for c in FAKE_LABELS if c in classes), len(classes) - 1)

    def _probabilities(self, reviews: List[str], features: Any = None) -> List[float]:
        # With the features already computed, call the last step directly (saves a second transform).
        model = self.pipeline.steps[-1][1] if features is not None else self.pipeline
        x = features if features is not None else reviews
        if hasattr(model, "predict_proba"):
            return [float(row[self.fake_index]) for row in model.predict_proba(x)]
        margins = model.decision_function(x)
        sign = 1 if self.fake_index == 1 else -1
        return [1 / (1 + math.exp(-sign * float(m))) for m in margins]

    def _explainer(self):
        """(vectorizer, per-feature weight toward 'fake', feature names), built once; None if unavailable."""
        if not hasattr(self, "_explain_cache"):
            self._explain_cache = None
            steps = getattr(self.pipeline, "steps", None)
            if steps and len(steps) >= 2:
                vectorizer, clf = steps[0][1], steps[-1][1]
                coef = getattr(clf, "coef_", None)
                if coef is not None and hasattr(vectorizer, "get_feature_names_out"):
                    weights = coef[0] if self.fake_index == 1 else -coef[0]
                    names = vectorizer.get_feature_names_out()
                    self._explain_cache = (vectorizer, weights, names)
        return self._explain_cache

    def _top_words(self, matrix: Any, k: int = 3) -> List[List[str]]:
        """For each review, the words that push the linear model most toward 'fake'.

        Only whole-word features are shown (character n-grams mean nothing to a reader).
        """
        _, weights, names = self._explainer()
        matrix = matrix.tocsr()
        out = []
        for i in range(matrix.shape[0]):
            row = matrix.getrow(i)
            contrib = []
            for j, value in zip(row.indices, row.data):
                name = str(names[j])
                if "__" in name:  # FeatureUnion prefixes: keep word features only
                    prefix, name = name.split("__", 1)
                    if prefix != "words":
                        continue
                if all(w in STOP_WORDS for w in name.split()):  # "and the" explains nothing
                    continue
                c = value * weights[j]
                if c > 0:
                    contrib.append((c, name))
            contrib.sort(reverse=True)
            out.append([name for _, name in contrib[:k]])
        return out

    def score(self, reviews: List[str]) -> List[ScoredReview]:
        explainer = self._explainer()
        if explainer is not None:
            features = explainer[0].transform(reviews)
            probs = self._probabilities(reviews, features)
            top_words = self._top_words(features)
        else:
            probs = self._probabilities(reviews)
            top_words = [[] for _ in reviews]
        out = []
        for prob, (adjustment, reasons), words in zip(probs, self.explainer.rules(reviews), top_words):
            reasons = list(reasons)
            if prob >= 0.5:
                reasons.insert(0, "Reads like computer-generated text" + (" (" + ", ".join(words) + ")" if words else ""))
            rules_prob = sigmoid(BIAS + adjustment) if self.use_rules else 0.0
            combined = 1 - (1 - prob) * (1 - rules_prob)
            out.append(ScoredReview(fake_probability=round(combined, 3), reasons=reasons or ["No warning signs found"]))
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
