"""Language of a review and text normalisation for Arabic, French and English.

Shops in Tunisia and the rest of North Africa get reviews in four forms, often
mixed in one text:

- English
- French
- Arabic script: Modern Standard Arabic or a dialect (Tunisian "برشا", "باهي")
- Arabizi: Tunisian dialect in Latin letters, with digits for the Arabic sounds
  that have no Latin letter ("t3jebni barcha", "ya3tik sa7a", "behi")

detect_language() returns "en", "fr", "ar" (Arabic script), "ar-Latn"
(Arabizi) or "other". normalize() is applied before every rule, so that
"رااائع", "رائعٌ" and "رائع" are the same word, and "suuuper" is "super".
"""
import re
import unicodedata
from functools import lru_cache
from typing import List

try:
    from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS as _EN_STOP
except ImportError:  # pragma: no cover - scikit-learn is in requirements.txt
    _EN_STOP = frozenset()

EN, FR, AR, ARABIZI, OTHER = "en", "fr", "ar", "ar-Latn", "other"

LANGUAGE_NAMES = {EN: "English", FR: "French", AR: "Arabic", ARABIZI: "Tunisian Arabic in Latin letters", OTHER: "another language"}

# Harakat (short vowels), shadda, sukun, superscript alef, Quranic marks, and tatweel (ـ, used to stretch words).
_ARABIC_MARKS_RE = re.compile(r"[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]")
_ALEF_RE = re.compile(r"[\u0622\u0623\u0625\u0671]")  # آ أ إ ٱ -> ا
# The same letter 3 times or more ("رااائع", "suuuper", "!!!!" is left alone: not a letter).
_REPEAT_RE = re.compile(r"([^\W\d_])\1{2,}")
_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]")

WORD_RE = re.compile(r"[^\W_]+(?:['’][^\W_]+)?", re.UNICODE)


def normalize(text: str) -> str:
    """Lower case, Arabic letter variants unified, diacritics and stretched letters removed.

    Latin accents are kept (French "été" is not "ete"), and so are digits
    (Arabizi "3" and "7" are letters).
    """
    text = unicodedata.normalize("NFKC", text)
    text = _ZERO_WIDTH_RE.sub("", text)
    text = _ARABIC_MARKS_RE.sub("", text)
    text = _ALEF_RE.sub("ا", text)
    text = text.replace("ى", "ي").replace("ة", "ه").replace("ؤ", "و").replace("ئ", "ي")
    text = text.replace("’", "'").replace("‘", "'")
    text = _REPEAT_RE.sub(r"\1", text)
    return text.lower()


def words_of(text: str) -> List[str]:
    return WORD_RE.findall(text)


_ARABIC_LETTER_RE = re.compile(r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]")
_LETTER_RE = re.compile(r"[^\W\d_]")
_OTHER_SCRIPT_RE = re.compile(r"[^\W\d_\u0000-\u024F\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]")


def _is_arabic_letter(ch: str) -> bool:
    o = ord(ch)
    return 0x0600 <= o <= 0x06FF or 0x0750 <= o <= 0x077F or 0x08A0 <= o <= 0x08FF or 0xFB50 <= o <= 0xFDFF or 0xFE70 <= o <= 0xFEFF


FR_FUNCTION_WORDS = frozenset("""
le la les l un une des du de d au aux et ou mais donc car ni que qu qui quoi dont où ce c cet cette ces
mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs je j tu il elle on nous vous ils elles
me m te t se s y en ne n pas plus très trop bien peu tout tous toute toutes avec sans pour par dans sur
sous chez est sont été être avoir ai as a avons avez ont était fait comme aussi même encore déjà
c'est j'ai n'est qu'il d'un d'une l'article l'objet ça cela ceci voilà
""".split())

# Common in short French reviews ("Bon produit", "Nul", "À fuir"): used only to tell short texts apart.
FR_SHORT_HINTS = frozenset("""
bon bonne bons bonnes nul nulle produit produits qualité prix livraison rapide fuir conforme déçu déçue
merci vendeur colis article recommande parfait parfaite génial top moyen correct
""".split())

# Tunisian words written in Latin letters, and Arabizi spellings with digits for Arabic sounds.
ARABIZI_WORDS = frozenset("""
barcha barsha behi bahi beh mouch moch mech mich mesh ma3 m3a mte3i mte3ou mta3 mte3 fel fil lel
kima kif ki chnowa chnoua chbik ech ach 3lech 3leh 3andi 3andek 3andou 3al 3la 3ala bech bich bch
yesser yasser chwaya chwia chwaia barka brabi wallah walah wlh inchallah nchallah hamdoullah hamdoulah
ya3tik sa7a sahha sa7it saha 7aja 7keya 5ater khater 5ir khir ahsen a7sen akhyer a5yer t3jbni t3ajebni
te3jebni 3jebni 3ejbetni 3ajbetni t3ajbek mezyena mezyan mrigel mriguel hayel tayara 5ayeb khayeb
ma5yebha klebt jebt jebtou chrit chritou chreytou khdhit khditou 5dhit 5thit wsolni wsel wselni wselt
ama ema ken lezem lezmek fama famma mafamech kifech kifeh tawa taw taou wa9t wa9et 9adeh 9ad 9a3ed
nensa7 nensa7kom nansa7 nansahkom ansa7kom nsa7kom ensa7kom rabi y3aychek ya3aychek
w ya fi rak dima kol chay chey hal ala alik aliha fih ena enti inti howa houwa hiya haka hethi hetha zeda zada
mahleh mahleha mahlek ma7lek ma7leh ma7la yeser yaser yessir rajel tounsi tounes tounis rabbi klem klemek eli ili
kan wahdek bara tbarkallah machallah machalah nheb nhebha n7eb n7ebha haja akid sid kbira behya mnawra rkik jaw
mlih mli7 ndhif nthif khedma 5edma ye5dem yekhdem tekhdem t5dem jat jet wsel wsoltni s7i7 sahih tswira taswira
el l7a9 sghir kbir s8ir sghira jdid jdida 9dim 9dima flous soum ghali ghalia r5is rkhis
""".split())

# A Latin word with an Arabizi digit inside or at its start ("3jebni", "sa7a", "9adeh", "5ir"),
# at least 3 characters and 2 letters, not ending in a digit (so "5g", "a7", "mp3", "s23" do not count).
_ARABIZI_DIGIT_RE = re.compile(r"^(?=(?:.*[a-z]){2})[a-z]*[235789][a-z0-9]*[a-z]$")


def _share(words: List[str], test) -> float:
    return sum(1 for w in words if test(w)) / len(words) if words else 0.0


@lru_cache(maxsize=4096)
def detect_language(text: str) -> str:
    """Best guess of the review's main language.

    Arabic script wins as soon as half the letters are Arabic. Latin text is
    Arabizi when at least 20% of its words are Tunisian (or Arabizi spellings
    with digits), French or English by the share of each language's function
    words. Reviews under 4 words with no French or Tunisian word count as
    English, as before (too short to tell).
    """
    norm = normalize(text)
    letters = len(_LETTER_RE.findall(norm))
    if not letters:
        return EN
    if len(_ARABIC_LETTER_RE.findall(norm)) / letters >= 0.5:
        return AR
    if _OTHER_SCRIPT_RE.search(norm):
        return OTHER  # Cyrillic, Greek, CJK, ...

    words = [w for w in words_of(norm) if not w.isdigit()]
    if not words:
        return EN
    arabizi = _share(words, lambda w: w in ARABIZI_WORDS or bool(_ARABIZI_DIGIT_RE.match(w)))
    fr = _share(words, lambda w: w in FR_FUNCTION_WORDS or (("'" in w) and w.split("'")[0] in ("l", "d", "j", "c", "n", "qu", "s", "m", "t")))
    en = _share(words, lambda w: w in _EN_STOP)
    accents = any(ch in "éèêàâçùûôîïëœ" for ch in norm)

    if arabizi >= 0.2 and arabizi >= fr:
        return ARABIZI
    if len(words) < 4:
        if arabizi > 0:
            return ARABIZI
        return FR if (accents or fr > en or any(w in FR_SHORT_HINTS for w in words)) else EN
    if fr >= 0.15 and (fr > en or accents):
        return FR
    if en >= 0.2:
        return EN
    if fr >= 0.15:
        return FR
    return OTHER if not accents else FR
