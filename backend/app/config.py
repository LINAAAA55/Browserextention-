"""Backend settings. Every value can be overridden with an environment variable."""
import os
from pathlib import Path


def _load_env_file(path: Path) -> None:
    """Read KEY=value lines from backend/.env (kept out of git) into the
    environment. Variables already set in the shell win."""
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key.lower().startswith("export "):
            key = key[7:].strip()
        value = value.strip().strip('"').strip("'")
        if key:
            os.environ.setdefault(key, value)


_load_env_file(Path(__file__).resolve().parent.parent / ".env")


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

# Models for other languages, used when the file exists (train one with
# training/train.py --lang ar). Reviews in a language with no model are scored
# by the rules alone, which cover English, French, Arabic and Tunisian dialect.
MODELS_DIR = DEFAULT_MODEL_PATH.parent
OTHER_MODEL_PATHS = {
    lang: os.environ.get(f"TRUSTGUARD_MODEL_{lang.upper()}_PATH", str(MODELS_DIR / f"review_model_{lang}.joblib"))
    for lang in ("ar", "fr")
}
OTHER_MODEL_PATHS = {lang: p for lang, p in OTHER_MODEL_PATHS.items() if p.lower() not in ("", "none")}


# --- Phishing URL check (POST /check/url) ---

def _flag(name: str, default: bool) -> bool:
    return os.environ.get(name, "1" if default else "0").strip().lower() not in ("0", "false", "no", "off", "")


# URL model saved by training/train_url_model.py; "none" turns it off.
DEFAULT_URL_MODEL_PATH = Path(__file__).resolve().parent.parent / "models" / "url_model.joblib"
URL_MODEL_PATH = os.environ.get("TRUSTGUARD_URL_MODEL_PATH", str(DEFAULT_URL_MODEL_PATH))
if URL_MODEL_PATH.lower() in ("", "none"):
    URL_MODEL_PATH = ""

# Threat feeds. OpenPhish and PhishTank are downloaded and checked locally;
# Google Safe Browsing is only used when a key is set, and then receives the
# URLs of the pages checked.
OPENPHISH_ENABLED = _flag("TRUSTGUARD_OPENPHISH", True)
OPENPHISH_URL = os.environ.get("TRUSTGUARD_OPENPHISH_URL", "https://openphish.com/feed.txt")
PHISHTANK_ENABLED = _flag("TRUSTGUARD_PHISHTANK", True)
PHISHTANK_KEY = os.environ.get("TRUSTGUARD_PHISHTANK_KEY", "").strip()
PHISHTANK_URL = os.environ.get(
    "TRUSTGUARD_PHISHTANK_URL",
    f"https://data.phishtank.com/data/{PHISHTANK_KEY + '/' if PHISHTANK_KEY else ''}online-valid.csv",
)
GSB_KEY = os.environ.get("TRUSTGUARD_GSB_KEY", "").strip()
FEED_REFRESH_HOURS = float(os.environ.get("TRUSTGUARD_FEED_REFRESH_HOURS", "6") or 6)
FEED_CACHE_DIR = Path(os.environ.get(
    "TRUSTGUARD_FEED_CACHE_DIR", Path(__file__).resolve().parent.parent / "data" / "feeds"))
# Set to 0 in tests, so nothing is downloaded.
FEEDS_AUTO_START = _flag("TRUSTGUARD_FEEDS_AUTO_START", True)

MAX_URL_CHARS = 2048
