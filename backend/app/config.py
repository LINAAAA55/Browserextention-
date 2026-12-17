"""Backend settings. Every value can be overridden with an environment variable."""
import os


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


# Fewer reviews than this and no ReviewScore is given: a handful of reviews
# says too little about a product to judge it.
MIN_REVIEWS = _int("TRUSTGUARD_MIN_REVIEWS", 3)

# Request limits, so one call can never take long to score.
MAX_REVIEWS = _int("TRUSTGUARD_MAX_REVIEWS", 100)
MAX_REVIEW_CHARS = _int("TRUSTGUARD_MAX_REVIEW_CHARS", 5000)

# A review at or above this probability counts as suspicious.
SUSPICIOUS_THRESHOLD = 0.5

# Path to a trained scikit-learn pipeline saved with joblib. When it is not
# set (or the file is missing), the heuristic scorer is used instead.
MODEL_PATH = os.environ.get("TRUSTGUARD_MODEL_PATH", "")
