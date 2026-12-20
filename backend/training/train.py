"""Train the fake review classifier and save it for the backend.

Dataset: "Fake Reviews Dataset" (Salminen et al., 2022), 40,432 Amazon reviews
labelled OR (original, written by people) or CG (computer-generated), CC BY 4.0.
Download "fake reviews dataset.csv" from https://osf.io/tyue9/ and run:

    python training/train.py "path/to/fake reviews dataset.csv"

Two pipelines are compared on the same split: TF-IDF + Logistic Regression and
TF-IDF + LinearSVC. The ReviewScore averages the fake probabilities, so the
one whose probabilities are most accurate (lowest Brier score, computed the
same way the backend computes them) is saved to models/review_model.joblib,
with a report in models/review_model.json.

Models for other languages (Arabic, French) are trained the same way with
--lang, from one or more labelled files (CSV or Excel, a text column and a
label column; the fake class may be labelled 1, fake, deceptive or CG):

    python training/train.py --lang ar AFRD.xlsx "RiyFR.ar - Training.csv"
    python training/train.py --lang ar AFRD.xlsx --test "RiyFR.ar - Training.csv"

They are saved as models/review_model_<lang>.joblib, which the backend loads
when the file exists. Their text is normalised first (app/lang.py: Arabic
letter variants, diacritics, stretched letters). --test scores the model on
another dataset instead of a random 20% split, which shows whether it learned
fake reviews or only the style of its own dataset.
"""
import argparse
import csv
import json
import math
import sys
import time
from pathlib import Path

import joblib
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, brier_score_loss, classification_report, f1_score, precision_score, recall_score, roc_auc_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import FeatureUnion, Pipeline
from sklearn.svm import LinearSVC

HERE = Path(__file__).resolve().parent
MODELS = HERE.parent / "models"
SEED = 42
sys.path.insert(0, str(HERE.parent))
from app.lang import normalize  # noqa: E402  (saved inside non-English pipelines)

TEXT_COLUMNS = ("text_", "text", "Text", "review_text", "Review_text", "review", "Review", "reviewBody")
LABEL_COLUMNS = ("label", "Label", "class", "Class", "is_fake", "fake")
FAKE_VALUES = {"1", "1.0", "true", "fake", "deceptive", "cg", "spam"}
REAL_VALUES = {"0", "0.0", "false", "real", "genuine", "truthful", "or", "ham"}


def load(path):
    texts, labels = [], []
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            text = (row.get("text_") or row.get("text") or "").strip()
            label = (row.get("label") or "").strip()
            if text and label in ("CG", "OR"):
                texts.append(text)
                labels.append(label)
    return texts, labels


def _rows(path):
    """Rows of a CSV or Excel file (every sheet) as dicts."""
    path = Path(path)
    if path.suffix.lower() in (".xlsx", ".xls"):
        import pandas as pd  # only needed for Excel files

        for _, frame in pd.read_excel(path, sheet_name=None).items():
            yield from frame.astype(str).to_dict("records")
    else:
        with open(path, newline="", encoding="utf-8-sig") as f:
            yield from csv.DictReader(f)


def load_labelled(paths):
    """Texts and labels ("fake" / "real") from labelled files of any language."""
    texts, labels, seen = [], [], set()
    for path in paths:
        for row in _rows(path):
            text = next((row[c] for c in TEXT_COLUMNS if row.get(c)), "").strip()
            label = str(next((row[c] for c in LABEL_COLUMNS if row.get(c) not in (None, "")), "")).strip().lower()
            if not text or text in seen or text == "nan":
                continue
            if label in FAKE_VALUES or label in REAL_VALUES:
                seen.add(text)  # the same review in two files counts once
                texts.append(text)
                labels.append("fake" if label in FAKE_VALUES else "real")
    return texts, labels


def features(lang="en"):
    # Word 1-2 grams catch wording; character 3-5 grams catch style and typos.
    # Other languages: Arabic text normalised first, and 2-grams of characters too
    # (Arabic words are short once their prefixes are split off).
    if lang == "en":
        return FeatureUnion([
            ("words", TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_features=100_000, sublinear_tf=True)),
            ("chars", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=3, max_features=100_000, sublinear_tf=True)),
        ])
    return FeatureUnion([
        ("words", TfidfVectorizer(preprocessor=normalize, ngram_range=(1, 2), min_df=2, max_features=100_000, sublinear_tf=True)),
        ("chars", TfidfVectorizer(preprocessor=normalize, analyzer="char_wb", ngram_range=(2, 5), min_df=2, max_features=100_000, sublinear_tf=True)),
    ])


def logreg(**kw):
    # Inverse regularisation strength 4 (C=4.0); newer scikit-learn spells it alpha=1/C.
    try:
        return LogisticRegression(alpha=0.25, max_iter=2000, **kw)
    except TypeError:
        return LogisticRegression(C=4.0, max_iter=2000, **kw)


def candidates(lang="en"):
    # Smaller datasets of other languages are often unbalanced: weigh the classes.
    kw = {} if lang == "en" else {"class_weight": "balanced"}
    return {
        "tfidf_logreg": Pipeline([("tfidf", features(lang)), ("clf", logreg(**kw))]),
        "tfidf_linearsvc": Pipeline([("tfidf", features(lang)), ("clf", LinearSVC(C=0.5, **kw))]),
    }


def evaluate(pipeline, x_test, y_test, fake="CG"):
    pred = pipeline.predict(x_test)
    fake_col = list(pipeline.classes_).index(fake)
    if hasattr(pipeline, "predict_proba"):
        scores = list(pipeline.predict_proba(x_test)[:, fake_col])
    else:  # as in app/scorers/model.py: sigmoid of the margin
        sign = 1 if fake_col == 1 else -1
        scores = [1 / (1 + math.exp(-sign * m)) for m in pipeline.decision_function(x_test)]
    started = time.perf_counter()
    pipeline.predict(x_test[:50])
    latency_ms = (time.perf_counter() - started) * 1000
    return {
        "accuracy": round(accuracy_score(y_test, pred), 4),
        "precision_fake": round(precision_score(y_test, pred, pos_label=fake), 4),
        "recall_fake": round(recall_score(y_test, pred, pos_label=fake), 4),
        "f1_fake": round(f1_score(y_test, pred, pos_label=fake), 4),
        "roc_auc": round(roc_auc_score([y == fake for y in y_test], scores), 4),
        "brier": round(brier_score_loss([y == fake for y in y_test], scores), 4),
        "ms_for_50_reviews": round(latency_ms, 1),
        "report": classification_report(y_test, pred, digits=4),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", nargs="+", help="labelled file(s); for English the Fake Reviews Dataset CSV")
    parser.add_argument("--lang", default="en", choices=("en", "ar", "fr"))
    parser.add_argument("--test", nargs="*", default=None, help="score on these files instead of a 20%% split (other languages)")
    parser.add_argument("--out", default=None)
    args = parser.parse_args()
    lang = args.lang
    out = Path(args.out or MODELS / ("review_model.joblib" if lang == "en" else f"review_model_{lang}.joblib"))

    if lang == "en":
        texts, labels = load(args.dataset[0])
        fake, real = "CG", "OR"
    else:
        texts, labels = load_labelled(args.dataset)
        fake, real = "fake", "real"
    print(f"{len(texts)} reviews ({labels.count(fake)} {fake}, {labels.count(real)} {real})")
    if args.test:
        x_train, y_train = texts, labels
        x_test, y_test = load_labelled(args.test)
        split = "trained on " + ", ".join(Path(p).name for p in args.dataset) + "; tested on " + ", ".join(Path(p).name for p in args.test)
    else:
        x_train, x_test, y_train, y_test = train_test_split(texts, labels, test_size=0.2, stratify=labels, random_state=SEED)
        split = "80/20 stratified, random_state=42"

    results = {}
    fitted = {}
    for name, pipeline in candidates(lang).items():
        started = time.perf_counter()
        pipeline.fit(x_train, y_train)
        results[name] = evaluate(pipeline, x_test, y_test, fake=fake)
        results[name]["train_seconds"] = round(time.perf_counter() - started, 1)
        fitted[name] = pipeline
        print(f"\n== {name} ==\n{results[name]['report']}Brier score: {results[name]['brier']}  ROC AUC: {results[name]['roc_auc']}")

    best = min(results, key=lambda n: results[n]["brier"])
    out.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(fitted[best], out, compress=3)
    summary = {
        "chosen": best,
        "language": lang,
        "dataset": "Fake Reviews Dataset (Salminen et al., 2022), https://osf.io/tyue9/" if lang == "en"
        else ", ".join(Path(p).name for p in args.dataset),
        "train_size": len(x_train),
        "test_size": len(x_test),
        "split": split,
        "results": {n: {k: v for k, v in r.items() if k != "report"} for n, r in results.items()},
    }
    out.with_suffix(".json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n")
    print(f"\nSaved {best} to {out} ({out.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
