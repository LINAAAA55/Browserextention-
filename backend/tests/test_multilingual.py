"""Arabic (Modern Standard and Tunisian), Tunisian Arabizi and French reviews."""
import pytest

from app.lang import AR, ARABIZI, EN, FR, OTHER, detect_language, normalize
from app.scorers import HeuristicScorer, ModelScorer, load_scorer

scorer = HeuristicScorer()


def reasons_of(text):
    return [r for _, r in scorer.features(text)]


@pytest.mark.parametrize("text, lang", [
    ("The shoes fit well but the sole wore out after two months.", EN),
    ("Great!", EN),
    ("Très bon produit, livré rapidement. La qualité est correcte pour le prix.", FR),
    ("Bon produit", FR),
    ("منتج رائع وجودة ممتازة", AR),
    ("المنتج باهي برشا أما الشاحن ماخدمش", AR),
    ("Produit behi barcha, 3jebni yesser", ARABIZI),
    ("wsolni ba3d jem3a, el qualité mezyena ama 9adeh chwaya ghali", ARABIZI),
    ("Sehr gutes Produkt, schnelle Lieferung, aber die Anleitung ist schlecht.", OTHER),
    ("Отличный товар, быстрая доставка", OTHER),
])
def test_detect_language(text, lang):
    assert detect_language(text) == lang


def test_normalize_arabic_variants():
    # Stretched letters, tatweel, diacritics, alef and ta marbuta forms are the same word.
    assert normalize("رااائعـة") == normalize("رائعة") == normalize("رائعةٌ")
    assert normalize("أفضل") == normalize("افضل")
    assert normalize("Suuuper") == "super"
    assert normalize("été") == "été"  # French accents are kept


@pytest.mark.parametrize("text", [
    "منتج رائع جدا!!! أنصح به بشدة، أفضل شراء",
    "Produit behi barcha, hayel, nensa7kom bih!!",
    "Excellent produit, je recommande vivement !!! Parfait, génial, au top",
])
def test_hype_is_flagged_in_every_language(text):
    result = scorer.score([text])[0]
    assert result.fake_probability >= 0.5
    assert "Very short and generic praise" in result.reasons


@pytest.mark.parametrize("text", [
    "حصلت على المنتج مجانا مقابل تقييمي الصادق",
    "Reçu gratuitement en échange d'un avis honnête.",
    "jani blech m9abel commentaire",
])
def test_incentive_in_arabic_french_arabizi(text):
    assert "Says the product was given for free or at a discount for the review" in reasons_of(text)


@pytest.mark.parametrize("text", [
    "للطلب راسلني على الواتساب",
    "Pour commander contactez-moi en privé",
])
def test_contact_details(text):
    assert "Contains a link or contact details" in reasons_of(text)


@pytest.mark.parametrize("text", [
    "لا تترددوا، اطلبوه الان",
    "N'hésitez pas, foncez ! Commandez maintenant.",
    "ma tetraddech, mech bech tendem",
])
def test_advert_wording(text):
    assert "Reads like an advert" in reasons_of(text)


@pytest.mark.parametrize("text", [
    "وصلني المنتج بعد أسبوع، الجودة مقبولة لكن الشاحن يسخن بسرعة والبطارية تدوم حوالي ٥ ساعات فقط. "
    "السعر مناسب مقارنة بالمحلات والتغليف كان جيد.",
    "المنتج باهي برشا وصلني في الوقت، أما الكرتونة كانت مكسورة شوية و الشاحن ماخدمش. استعملتو جمعتين و مازال يخدم "
    "و البطارية تدوم نهار كامل.",
    "wsolni ba3d jem3a, el qualité mezyena ama el batterie ma t5admech barcha, 9adeh chwaya ghali",
    "Livré rapidement. Après deux semaines d'utilisation, l'aspirateur fonctionne bien mais la batterie ne "
    "tient que 25 minutes, ce qui est un peu juste pour le prix.",
])
def test_detailed_reviews_look_genuine(text):
    result = scorer.score([text])[0]
    assert result.fake_probability < 0.1
    assert not any(r for r in result.reasons if r in ("Very short and generic praise", "Only praise, no downside mentioned"))


def test_arabic_near_duplicates():
    text = "المنتج ممتاز والتوصيل سريع جدا والتغليف ممتاز وأنصح الجميع بالشراء من هذا المتجر"
    other = "الشاحن توقف عن العمل بعد شهر واحد والبائع لم يرد على رسائلي"
    scored = scorer.score([text, other, text.replace("سريع", "سرييييع")])
    assert any("review #3" in r for r in scored[0].reasons)
    assert not any("Nearly the same" in r for r in scored[1].reasons)


def test_arabizi_digits_are_not_concrete_details():
    text = " ".join(["3jebni el produit w ma5edmetch el chargeur ba3d 9a3ed"] * 8)
    assert "Gives concrete details" not in reasons_of(text)


class Counting:
    classes_ = [0, 1]

    def __init__(self):
        self.seen = []

    def predict_proba(self, reviews):
        self.seen.extend(reviews)
        return [[0.1, 0.9] for _ in reviews]


def test_reviews_go_to_the_model_of_their_language():
    english, arabic = Counting(), Counting()
    en = "The handle broke after a week and the seller did not answer my emails."
    ar = "انكسر المقبض بعد أسبوع والبائع لم يرد على رسائلي"
    fr = "Produit reçu cassé, le vendeur ne répond pas à mes messages. Je déconseille ce vendeur."
    out_en, out_ar, out_fr = ModelScorer(english, others={"ar": arabic}).score([en, ar, fr])
    assert english.seen == [en] and arabic.seen == [ar]
    assert out_ar.fake_probability >= 0.9
    assert out_ar.reasons[0] == "Worded like the fake reviews the model learned"
    assert out_fr.reasons[-1] == "In French: checked with the rule signals only (no model for this language)"


def test_language_models_are_loaded_when_present(tmp_path):
    en_path, ar_path = tmp_path / "review_model.joblib", tmp_path / "review_model_ar.joblib"
    en_path.write_text("x")
    ar_path.write_text("x")
    scorer = load_scorer(str(en_path), loader=lambda _: Counting(),
                         other_paths={"ar": str(ar_path), "fr": str(tmp_path / "missing.joblib")})
    assert scorer.name == "model:review_model+ar"
    assert set(scorer.models) == {"en", "ar"}


def test_endpoint_scores_arabic_and_french_pages(monkeypatch):
    from fastapi.testclient import TestClient

    from app import main

    client = TestClient(main.app)
    genuine = [
        "وصلني المنتج بعد أسبوع، الجودة مقبولة لكن الشاحن يسخن بسرعة والبطارية تدوم حوالي ٥ ساعات فقط.",
        "Livré rapidement. Après deux semaines, l'aspirateur fonctionne bien mais la batterie ne tient que 25 minutes.",
        "wsolni ba3d jem3a, el qualité mezyena ama el batterie ma t5admech barcha, 9adeh chwaya ghali",
    ]
    fake = [
        "منتج رائع جدا!!! أنصح به بشدة، أفضل شراء",
        "Excellent produit, je recommande vivement !!! Parfait, génial, au top",
        "Produit behi barcha, hayel, nensa7kom bih!!",
    ]
    good = client.post("/predict/reviews", json={"reviews": genuine}).json()
    bad = client.post("/predict/reviews", json={"reviews": fake}).json()
    assert good["review_score"] >= 80 and good["suspicious_count"] == 0
    assert bad["review_score"] <= 40 and bad["suspicious_count"] == 3
