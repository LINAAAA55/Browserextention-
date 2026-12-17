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
"""
import argparse
import math
import csv
import json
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


def features():
    # Word 1-2 grams catch wording; character 3-5 grams catch style and typos.
    return FeatureUnion([
        ("words", TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_features=100_000, sublinear_tf=True)),
        ("chars", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=3, max_features=100_000, sublinear_tf=True)),
    ])


def logreg():
    # Inverse regularisation strength 4 (C=4.0); newer scikit-learn spells it alpha=1/C.
    try:
        return LogisticRegression(alpha=0.25, max_iter=2000)
    except TypeError:
        return LogisticRegression(C=4.0, max_iter=2000)


def candidates():
    return {
        "tfidf_logreg": Pipeline([("tfidf", features()), ("clf", logreg())]),
        "tfidf_linearsvc": Pipeline([("tfidf", features()), ("clf", LinearSVC(C=0.5))]),
    }


def evaluate(pipeline, x_test, y_test):
    pred = pipeline.predict(x_test)
    fake_col = list(pipeline.classes_).index("CG")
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
        "precision_fake": round(precision_score(y_test, pred, pos_label="CG"), 4),
        "recall_fake": round(recall_score(y_test, pred, pos_label="CG"), 4),
        "f1_fake": round(f1_score(y_test, pred, pos_label="CG"), 4),
        "roc_auc": round(roc_auc_score([y == "CG" for y in y_test], scores), 4),
        "brier": round(brier_score_loss([y == "CG" for y in y_test], scores), 4),
        "ms_for_50_reviews": round(latency_ms, 1),
        "report": classification_report(y_test, pred, digits=4),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset")
    parser.add_argument("--out", default=str(MODELS / "review_model.joblib"))
    args = parser.parse_args()

    texts, labels = load(args.dataset)
    print(f"{len(texts)} reviews ({labels.count('CG')} CG, {labels.count('OR')} OR)")
    x_train, x_test, y_train, y_test = train_test_split(texts, labels, test_size=0.2, stratify=labels, random_state=SEED)

    results = {}
    fitted = {}
    for name, pipeline in candidates().items():
        started = time.perf_counter()
        pipeline.fit(x_train, y_train)
        results[name] = evaluate(pipeline, x_test, y_test)
        results[name]["train_seconds"] = round(time.perf_counter() - started, 1)
        fitted[name] = pipeline
        print(f"\n== {name} ==\n{results[name]['report']}Brier score: {results[name]['brier']}  ROC AUC: {results[name]['roc_auc']}")

    best = min(results, key=lambda n: results[n]["brier"])
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(fitted[best], out, compress=3)
    summary = {
        "chosen": best,
        "dataset": "Fake Reviews Dataset (Salminen et al., 2022), https://osf.io/tyue9/",
        "train_size": len(x_train),
        "test_size": len(x_test),
        "split": "80/20 stratified, random_state=42",
        "results": {n: {k: v for k, v in r.items() if k != "report"} for n, r in results.items()},
    }
    out.with_suffix(".json").write_text(json.dumps(summary, indent=2) + "\n")
    print(f"\nSaved {best} to {out} ({out.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
