"""Rule-based review scorer (used alone when no trained model is loaded).

Each review gets a set of features (generic praise, hype words, incentive
disclosures, near-duplicates of other reviews, ...). Each feature found adds a
weight to a log-odds value that starts at BIAS, and the sigmoid of the sum is
the fake probability, the same shape as a logistic regression. Every feature
that fired is returned as a human-readable reason.
"""
import math
import re
from typing import Dict, List, Optional, Set, Tuple

from .base import ReviewScorer, ScoredReview

# Log-odds of a review with no signal at all: sigmoid(-2.2) = 0.10.
BIAS = -2.2

WORD_RE = re.compile(r"[^\W_]+(?:'[^\W_]+)?", re.UNICODE)

HYPE_WORDS = {
    "amazing", "awesome", "best", "perfect", "perfectly", "excellent", "fantastic", "incredible",
    "outstanding", "wonderful", "superb", "great", "love", "loved", "loving", "flawless",
    "brilliant", "phenomenal", "exceptional", "unbelievable", "magnificent", "stunning",
    "parfait", "génial", "excellent", "super", "toll", "perfekt", "genial", "increíble", "perfecto",
}
HYPE_PHRASES = [
    "highly recommend", "highly recommended", "must buy", "must have", "five stars", "5 stars",
    "best purchase", "best product", "worth every penny", "exceeded my expectations",
    "exceeded expectations", "life changer", "game changer", "best ever", "love it",
    "je recommande", "sehr empfehlenswert", "lo recomiendo",
]
INCENTIVE_RE = re.compile(
    r"(received|got|was given|was sent|was provided)( (this|the|a))? (product|item|sample|unit)? ?"
    r"(for free|free of charge|at a (discount|discounted price|reduced price))"
    r"|in exchange for (my|an|a) (honest|unbiased|fair|truthful)? ?(review|opinion|feedback)"
    r"|(free|discounted) (sample|product|item) (for|in return for) (a |my )?review"
    r"|reçu gratuitement|kostenlos zur verfügung gestellt|recibido gratis",
    re.IGNORECASE,
)
PROMO_RE = re.compile(
    r"\b(buy (it )?now|order (it )?now|you won'?t regret|don'?t hesitate|don'?t think twice|"
    r"go for it|add (it )?to (your )?cart|grab (one|yours|it)|what are you waiting for)\b",
    re.IGNORECASE,
)
CONTACT_RE = re.compile(
    r"https?://|www\.|\b[\w.+-]+@[\w-]+\.[\w.]+\b|\+?\d[\d\s().-]{8,}\d|whatsapp|telegram",
    re.IGNORECASE,
)
CONTRAST_WORDS = {
    "but", "however", "although", "though", "except", "only", "wish", "downside", "cons",
    "unfortunately", "issue", "issues", "problem", "problems", "not", "didn't", "doesn't",
    "wasn't", "isn't", "mais", "aber", "pero",
}
USAGE_TIME_RE = re.compile(
    r"\b(after|for|over|since) (a |about |almost |nearly |\d+ |one |two |three |four |six |several |a few )?"
    r"(day|days|week|weeks|month|months|year|years)\b",
    re.IGNORECASE,
)

# Weights in log-odds. Positive pushes toward "fake", negative toward "genuine".
W = {
    "incentive": 3.0,
    "duplicate": 2.5,
    "short_generic": 1.6,
    "very_short": 0.8,
    "hype": 1.2,
    "praise_only": 0.5,
    "exclaim": 0.7,
    "caps": 0.7,
    "promo": 1.0,
    "contact": 1.5,
    "repetitive": 1.0,
    "usage_time": -0.8,
    "pros_cons": -0.5,
    "details": -0.4,
}


def sigmoid(x: float) -> float:
    return 1 / (1 + math.exp(-x))


def words_of(text: str) -> List[str]:
    return WORD_RE.findall(text)


def shingles(words: List[str], n: int = 3) -> Set[Tuple[str, ...]]:
    lowered = [w.lower() for w in words]
    if len(lowered) < n:
        return {tuple(lowered)} if lowered else set()
    return {tuple(lowered[i:i + n]) for i in range(len(lowered) - n + 1)}


def jaccard(a: Set, b: Set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


class HeuristicScorer(ReviewScorer):
    name = "heuristic-v1"

    # Two reviews sharing this share of their 3-word sequences are near-duplicates.
    DUPLICATE_SIMILARITY = 0.6

    def score(self, reviews: List[str]) -> List[ScoredReview]:
        return [
            ScoredReview(fake_probability=round(sigmoid(BIAS + adjustment), 3), reasons=reasons or ["No warning signs found"])
            for adjustment, reasons in self.rules(reviews)
        ]

    def rules(self, reviews: List[str]) -> List[Tuple[float, List[str]]]:
        """For each review: the sum of the weights of the rules that fired (log-odds), and their reasons."""
        tokens = [words_of(r) for r in reviews]
        duplicates = self._find_duplicates(tokens)
        out = []
        for i, (text, toks) in enumerate(zip(reviews, tokens)):
            found = self.features(text, toks, duplicates.get(i))
            # Warning signs first, then the signs of a genuine review.
            reasons = [r for f, r in found if W[f] > 0] + [r for f, r in found if W[f] < 0]
            out.append((sum(W[f] for f, _ in found), reasons))
        return out

    def _find_duplicates(self, tokens: List[List[str]]) -> Dict[int, int]:
        """Map each review to the first other review it nearly copies (index into the batch)."""
        sets = [shingles(t) for t in tokens]
        found: Dict[int, int] = {}
        for i in range(len(sets)):
            # Very short texts ("Great!") match each other by chance; they are handled as short_generic.
            if len(tokens[i]) < 5:
                continue
            for j in range(len(sets)):
                if i != j and len(tokens[j]) >= 5 and jaccard(sets[i], sets[j]) >= self.DUPLICATE_SIMILARITY:
                    found[i] = j
                    break
        return found

    def features(self, text: str, toks: Optional[List[str]] = None, duplicate_of: Optional[int] = None) -> List[Tuple[str, str]]:
        """Return (feature, reason) pairs for one review."""
        toks = words_of(text) if toks is None else toks
        lower = text.lower()
        n = len(toks)
        lower_words = [w.lower() for w in toks]
        out: List[Tuple[str, str]] = []

        if INCENTIVE_RE.search(text):
            out.append(("incentive", "Says the product was given for free or at a discount for the review"))
        if duplicate_of is not None:
            out.append(("duplicate", f"Nearly the same text as review #{duplicate_of + 1}"))

        hype_hits = sum(1 for w in lower_words if w in HYPE_WORDS) + sum(lower.count(p) for p in HYPE_PHRASES)
        has_contrast = any(w in CONTRAST_WORDS for w in lower_words) or "n't" in lower

        if n < 12 and hype_hits >= 1:
            out.append(("short_generic", "Very short and generic praise"))
        elif n < 5:
            out.append(("very_short", "Too short to say anything about the product"))
        if hype_hits >= 3 and hype_hits / max(n, 1) >= 0.12:
            out.append(("hype", f"Packed with hype words ({hype_hits})"))
        if hype_hits >= 2 and not has_contrast and n >= 8:
            out.append(("praise_only", "Only praise, no downside mentioned"))

        if text.count("!") >= 3 or "!!" in text:
            out.append(("exclaim", "Many exclamation marks"))
        caps = [w for w in toks if len(w) >= 3 and w.isupper()]
        if len(caps) >= 3 and len(caps) / max(n, 1) >= 0.3:
            out.append(("caps", "Many words in capital letters"))
        if PROMO_RE.search(text):
            out.append(("promo", "Reads like an advert"))
        if CONTACT_RE.search(text):
            out.append(("contact", "Contains a link or contact details"))
        if n >= 30 and len(set(lower_words)) / n < 0.4:
            out.append(("repetitive", "Repeats the same words over and over"))

        if USAGE_TIME_RE.search(text):
            out.append(("usage_time", "Describes use over time"))
        if has_contrast and n >= 25:
            out.append(("pros_cons", "Mentions downsides as well as upsides"))
        if n >= 60 and any(ch.isdigit() for ch in text):
            out.append(("details", "Gives concrete details"))
        return out
