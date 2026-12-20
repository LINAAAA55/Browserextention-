"""Rule-based review scorer (used alone when no trained model is loaded).

Each review gets a set of features (generic praise, hype words, incentive
disclosures, near-duplicates of other reviews, ...). Each feature found adds a
weight to a log-odds value that starts at BIAS, and the sigmoid of the sum is
the fake probability, the same shape as a logistic regression. Every feature
that fired is returned as a human-readable reason.
"""
import math
import re
from functools import lru_cache
from typing import Dict, Iterable, List, Optional, Set, Tuple

from ..lang import AR, ARABIZI, detect_language, normalize
from ..lang import words_of as _words_of
from .base import ReviewScorer, ScoredReview

# Log-odds of a review with no signal at all: sigmoid(-2.2) = 0.10.
BIAS = -2.2

# Every word list below covers English, French, Arabic (Modern Standard and
# Tunisian / Gulf dialect, in Arabic script) and Tunisian Arabizi (Latin
# letters with digits: "3jebni", "sa7a"). They are all checked on every
# review, because one review often mixes them ("produit behi barcha, je
# recommande"). Texts and lists go through lang.normalize() first.


def _norm_set(words: Iterable[str]) -> Set[str]:
    return {normalize(w) for w in words}


HYPE_WORDS = _norm_set("""
amazing awesome best perfect perfectly excellent fantastic incredible outstanding wonderful superb great
love loved loving flawless brilliant phenomenal exceptional unbelievable magnificent stunning
toll perfekt genial increíble perfecto
super top parfait parfaite parfaits parfaites génial géniale géniaux excellente excellents magnifique
magnifiques incroyable incroyables formidable extraordinaire impeccable merveilleux merveilleuse
fantastique sublime superbe adore adoré j'adore nickel génialissime bluffant exceptionnelle meilleur meilleure
رائع رائعة روعة ممتاز ممتازة مذهل مذهلة خرافي خرافية مثالي مثالية أفضل أحسن جميل جميلة جبار رهيب
تحفة يجنن تجنن يهبل تهبل عجيب فخم فخمة أسطوري خيالي خيالية مبدع ابداع توب هايل هايلة مريقل
hayel hayla mrigel mriguel roo3a rou3a raw3a ra2i3 rai3 momtaz momtez mmtaz a7sen ahsen yhabel t7abel yahbel
nensa7kom nansa7kom ansa7kom nsa7kom nensa7 nansa7 ansa7
""".split())
HYPE_PHRASES = [normalize(p) for p in [
    "highly recommend", "highly recommended", "must buy", "must have", "five stars", "5 stars",
    "best purchase", "best product", "worth every penny", "exceeded my expectations",
    "exceeded expectations", "life changer", "game changer", "best ever", "love it",
    "sehr empfehlenswert", "lo recomiendo",
    "je recommande", "je vous le recommande", "je le recommande", "à recommander", "cinq étoiles",
    "5 étoiles", "meilleur achat", "meilleur produit", "au top", "vaut chaque centime", "dépassé mes attentes",
    "dépasse mes attentes", "les yeux fermés", "coup de cœur", "trop bien", "10/10",
    "أنصح به", "أنصح فيه", "أنصحكم", "أنصح الجميع", "أنصح بشدة", "ننصح به", "ننصح بيه", "ننصحكم",
    "خمس نجوم", "5 نجوم", "يستاهل كل", "يستحق كل", "أفضل منتج", "أفضل شراء", "فوق التوقعات",
    "فاق توقعاتي", "فاق التوقعات", "لا يعلى عليه", "عشرة على عشرة",
    "5 etoiles",
]]
# Arabic phrases may carry a prefix ("وأنصح به"), so they are matched anywhere; the others as whole words.
# A plain substring test first keeps this fast on long reviews.
_HYPE_PHRASES = [
    (p, None if re.match(r"[\u0600-\u06ff]", p) else re.compile(r"(?<!\w)" + re.escape(p) + r"(?!\w)"))
    for p in HYPE_PHRASES
]


def _count_phrases(text: str) -> int:
    return sum((text.count(p) if rx is None else len(rx.findall(text))) for p, rx in _HYPE_PHRASES if p in text)


INCENTIVE_RE = re.compile(
    r"(received|got|was given|was sent|was provided)( (this|the|a))? (product|item|sample|unit)? ?"
    r"(for free|free of charge|at a (discount|discounted price|reduced price))"
    r"|in exchange for (my|an|a) (honest|unbiased|fair|truthful)? ?(review|opinion|feedback)"
    r"|(free|discounted) (sample|product|item) (for|in return for) (a |my )?review"
    r"|kostenlos zur verfügung gestellt|recibido gratis"
    # French
    r"|reçu (gratuitement|gratuit|offert)|(produit|article) (offert|reçu gratuitement)"
    r"|offert (par la marque|par le vendeur|en échange)|en échange d'(un|une) (avis|test|évaluation)"
    r"|contre (un|mon) avis|en contrepartie d'un avis|testé gratuitement|dans le cadre d'un test"
    # Arabic (normalised: ة -> ه, أ -> ا)
    r"|(مجانا|مجانيا|ببلاش|بلاش|بخصم)\S*\s+(\S+\s+){0,3}?(مقابل|بمقابل)"
    r"|مقابل\s+(تقييمي|رايي|تقييم|مراجعه|كتابه|تعليق)"
    # Arabizi
    r"|(blech|bla4|belech|bilech|majanan|gratuit)\b.{0,40}\b(m9abel|mo9abel|9bel|en échange)"
    r"|m9abel (avis|ta9yim|commentaire)",
    re.IGNORECASE,
)
# Every incentive pattern contains one of these; the regex only runs when one is there.
_INCENTIVE_KEYS = ("free", "discount", "exchange", "review", "gratuit", "offert", "échange", "avis", "test",
                   "مجان", "بلاش", "خصم", "مقابل", "blech", "bla4", "belech", "bilech", "majanan", "m9abel",
                   "kostenlos", "gratis")

PROMO_RE = re.compile(
    r"\b(buy (it )?now|order (it )?now|you won'?t regret|don'?t hesitate|don'?t think twice|"
    r"go for it|add (it )?to (your )?cart|grab (one|yours|it)|what are you waiting for)\b"
    r"|\b(achetez(-le)?|commandez(-le)?|n'h[ée]sitez pas|foncez|vous ne (le )?regretterez pas|"
    r"ajoutez(-le)? (au|à votre) panier|qu'attendez-vous|profitez(-en)? vite)\b"
    r"|اشتري الان|اشتروا|اطلب الان|اطلبوه|اطلبوا|لا تتردد|ما تتردد|ماتتردد|ما راح تندم|ماراح تندم|"
    r"مش باش تندم|موش باش تندم|لن تندم|سارعوا|سارع |اسرعوا|بادروا|لا تفوت|ما تفوتوش|ماتفوتوش"
    r"|\b(ma ?tetradd?(ech|douch|ich)|m[eo]u?ch b[ie]?ch tendm\w*|ochriw|ma ?tfawtouch)\b",
    re.IGNORECASE,
)
CONTACT_RE = re.compile(
    r"https?://|www\.|\b[\w.+-]+@[\w-]+\.[\w.]+\b|\+?\d[\d\s().-]{8,}\d|whatsapp|telegram|viber|messenger"
    r"|contactez[- ]moi|appelez[- ]moi|[ée]crivez[- ]moi|en privé|\binbox\b"
    r"|واتساب|واتس اب|وتساب|واتس|تيليجرام|تلغرام|تليجرام|فايبر|ماسنجر|انبوكس|راسلني|راسلوني|"
    r"تواصل معي|تواصلوا معي|كلمني|اتصل بي|اتصلوا بي|رقمي",
    re.IGNORECASE,
)
CONTRAST_WORDS = _norm_set("""
but however although though except only wish downside cons unfortunately issue issues problem problems
not didn't doesn't wasn't isn't aber pero
mais cependant pourtant sauf dommage malheureusement bémol hélas toutefois néanmoins pas problème
problèmes défaut défauts déçu déçue seulement
لكن لاكن بس أما للأسف مشكلة مشكل مشاكل عيب عيوب سيء سيئ سيئة خايب خايبة ناقص مش موش مو ليس لا لم لن ما شوية
ama ema amma mech mich moch mouch khayeb 5ayeb mochkla mochkel chwaya chwaia chwia
""".split())
# Negation wrapped around a verb in Tunisian: "ما خدمش" written "ماخدمش", Arabizi "ma5edmetch".
_DIALECT_NEGATION_RE = re.compile(r"^(ما\w{2,}ش|ma\w{3,}(ch|ech|ich))$")
ARABIC_PREFIXES = ("وال", "بال", "فال", "كال", "لل", "ال", "و", "ف", "ب", "ل", "ك")

USAGE_TIME_RE = re.compile(
    r"\b(after|for|over|since) (a |about |almost |nearly |\d+ |one |two |three |four |six |several |a few )?"
    r"(day|days|week|weeks|month|months|year|years)\b"
    r"|\b(après|depuis|pendant|au bout d[e'u]|cela fait|ça fait|ca fait)\s+(\S+\s+){0,2}?"
    r"(jours?|semaines?|mois|ans?|années?)\b"
    r"|(?<!\S)(بعد|منذ|مده|لمده|من|عندي|صارلي|استخدمته|استعملته|جربته)\s+(\S+\s+)?"
    r"(يوم|ايام|اسبوع|اسبوعين|اسابيع|جمعه|جمعتين|شهر|شهرين|شهور|اشهر|سنه|سنتين|سنين|سنوات|عام|عامين|اعوام)(?!\S)"
    r"|\b(ba3d|ba3ed|men|mel|3andi|9a3ed|sarli)\s+(\S+\s+)?(nhar|ayem|jem3a|jom3a|jem3at|chhar|chhor|3am|3amin|snin|sna)\b",
    re.IGNORECASE,
)

# Arabic and Arabizi attach articles, prepositions and pronouns to the word
# ("وبالمنتج"), so the same review has about a quarter fewer words than in
# English or French. Their word counts are scaled up before the length rules.
ARABIC_LENGTH_FACTOR = 1.3

# A number on its own ("25 minutes", "٣٠ كيلو"), not the digits of Arabizi words ("3jebni").
NUMBER_RE = re.compile(r"(?<![^\W\d_])\d+(?![^\W\d_])")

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
    """Words of the normalised text (lower case, Arabic variants unified)."""
    return _words_of(normalize(text))


def _in(words: Set[str], word: str) -> bool:
    """The word is in the list, also after an Arabic prefix ("والممتاز" -> "ممتاز")."""
    if word in words:
        return True
    if not "\u0600" <= word[0] <= "\u06ff":
        return False
    return any(word.startswith(p) and len(word) - len(p) >= 2 and word[len(p):] in words for p in ARABIC_PREFIXES)


@lru_cache(maxsize=50_000)
def _is_hype(word: str) -> bool:
    return _in(HYPE_WORDS, word)


@lru_cache(maxsize=50_000)
def _is_contrast(word: str) -> bool:
    return _in(CONTRAST_WORDS, word) or bool(_DIALECT_NEGATION_RE.match(word))


def shingles(words: List[str], n: int = 3) -> Set[Tuple[str, ...]]:
    lowered = list(words)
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
        lower = normalize(text)
        lower_words = _words_of(lower) if toks is None else toks
        n = len(lower_words)
        if detect_language(text) in (AR, ARABIZI):
            n = round(n * ARABIC_LENGTH_FACTOR)
        out: List[Tuple[str, str]] = []

        if any(k in lower for k in _INCENTIVE_KEYS) and INCENTIVE_RE.search(lower):
            out.append(("incentive", "Says the product was given for free or at a discount for the review"))
        if duplicate_of is not None:
            out.append(("duplicate", f"Nearly the same text as review #{duplicate_of + 1}"))

        hype_hits = sum(1 for w in lower_words if _is_hype(w)) + _count_phrases(lower)
        has_contrast = (
            any(_is_contrast(w) for w in lower_words)
            or "n't" in lower or "par contre" in lower
        )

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
        caps = [w for w in _words_of(text) if len(w) >= 3 and w.isupper()]  # Arabic has no capitals
        if len(caps) >= 3 and len(caps) / max(n, 1) >= 0.3:
            out.append(("caps", "Many words in capital letters"))
        if PROMO_RE.search(lower):
            out.append(("promo", "Reads like an advert"))
        if CONTACT_RE.search(lower):
            out.append(("contact", "Contains a link or contact details"))
        if len(lower_words) >= 30 and len(set(lower_words)) / len(lower_words) < 0.4:
            out.append(("repetitive", "Repeats the same words over and over"))

        if USAGE_TIME_RE.search(lower):
            out.append(("usage_time", "Describes use over time"))
        if has_contrast and n >= 25:
            out.append(("pros_cons", "Mentions downsides as well as upsides"))
        if n >= 60 and NUMBER_RE.search(lower):
            out.append(("details", "Gives concrete details"))
        return out
