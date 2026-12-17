"""Backend settings. Every value can be overridden with an environment variable."""
import os
from pathlib import Path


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
MAX_REVIEW_CHARS = _int("TRUSTGUARD_MAX_REVIEW_CHARS", 2000)

# A review at or above this probability counts as suspicious.
SUSPICIOUS_THRESHOLD = 0.5

# Trained scikit-learn pipeline saved with joblib (see training/train.py).
# Set TRUSTGUARD_MODEL_PATH to use another file, or to "none" to use the
# heuristic scorer. If the file is missing or cannot be loaded, the heuristic
# scorer is used too.
DEFAULT_MODEL_PATH = Path(__file__).resolve().parent.parent / "models" / "review_model.joblib"
MODEL_PATH = os.environ.get("TRUSTGUARD_MODEL_PATH", str(DEFAULT_MODEL_PATH))
if MODEL_PATH.lower() in ("", "none", "heuristic"):
    MODEL_PATH = ""
