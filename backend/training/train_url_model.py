"""Train the phishing URL model and save it for the backend.

Data (all public):
  * phishing URLs: the Phishing.Database list of active phishing links
    (https://github.com/mitchellkrogza/Phishing.Database, built from PhishTank,
    OpenPhish and other reports), or PhishTank's own online-valid.csv;
  * legitimate URLs: the benign list of ISCX-URL-2016 (University of New
    Brunswick) and the "good" rows of the malicious URL dataset also published
    on Kaggle (https://github.com/faizann24/Using-machine-learning-to-detect-malicious-URLs).

    python training/train_url_model.py \\
        --phishing phishing-links-ACTIVE.txt \\
        --benign 1.Benign_list_big_final.csv data.csv

A file is read as CSV when it ends in .csv: the URL is the column named
"url" (any case) or the first column, and rows with a "label" column are kept
only when the label means legitimate ("good", "benign", "0", "legitimate") for
--benign, or phishing ("bad", "phishing", "1", "malicious") for --phishing.
Other files have one URL per line.

The test split is made by domain: no site has URLs on both sides, so the
scores measure how the model does on sites it has never seen. Logistic
Regression and Gradient Boosting are compared on the same split; the one with
the most accurate probabilities (lowest Brier score) is saved to
models/url_model.joblib with a report in models/url_model.json.
"""
import argparse
import csv
import json
import random
import sys
import time
from collections import defaultdict
from pathlib import Path

import joblib
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (accuracy_score, brier_score_loss, f1_score, precision_score, recall_score,
                             roc_auc_score)
from sklearn.model_selection import GroupShuffleSplit
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from app.url_features import FEATURE_NAMES, registrable_domain, split_url, vector  # noqa: E402

MODELS = HERE.parent / "models"
SEED = 42
BENIGN_LABELS = {"good", "benign", "0", "legitimate", "legit", "safe"}
PHISHING_LABELS = {"bad", "phishing", "1", "malicious", "phish"}

# Features that make a URL look more suspicious as they grow. When one of them
# is above what 95% of legitimate URLs have, it is named as a reason.
REASON_TEXT = {
    "url_length": "long address ({value:.0f} characters)",
    "subdomain_levels": "many subdomain levels ({value:.0f})",
    "host_hyphens": "hyphens in the domain ({value:.0f})",
    "host_digits": "digits in the domain ({value:.0f})",
    "host_entropy": "random-looking domain name",
    "path_entropy": "random-looking path",
    "longest_host_label": "very long domain label ({value:.0f} characters)",
    "max_consonant_run": "unpronounceable domain name",
    "is_ip": "IP address instead of a domain name",
    "has_at": "\"@\" sign in the address",
    "has_port": "unusual port number",
    "punycode": "punycode (international characters) in the domain",
    "tld_risky": "cheap top-level domain often used by scam sites",
    "free_host": "hosted on a free website builder or hosting service",
    "suspicious_words": "words like \"login\", \"verify\" or \"account\" in the address",
    "brand_outside_domain": "a brand name outside its own domain",
    "url_in_query": "another address hidden in the query string",
    "hex_token": "long random token in the address",
    "double_slash_in_path": "\"//\" inside the path",
    "executable_ext": "link to a file to download (.exe, .apk, .zip, ...)",
}


def read_urls(path, wanted_labels):
    urls = []
    path = Path(path)
    with open(path, newline="", encoding="utf-8", errors="replace") as f:
        if path.suffix.lower() == ".csv":
            reader = csv.reader(f)
            header = [h.strip().lower() for h in next(reader, [])]
            url_col = header.index("url") if "url" in header else header.index("urls") if "urls" in header else 0
            label_col = header.index("label") if "label" in header else None
            if url_col == 0 and header and "://" in header[0]:  # no header row
                urls.append(header[0])
            for row in reader:
                if len(row) <= url_col:
                    continue
                if label_col is not None and (len(row) <= label_col or row[label_col].strip().lower() not in wanted_labels):
                    continue
                urls.append(row[url_col])
        else:
            urls = [line for line in f if line.strip() and not line.startswith("#")]
    return [u.strip() for u in urls if u.strip()]


def prepare(urls, per_domain, limit, rng):
    """Deduplicate, keep at most per_domain URLs of one site, then sample."""
    by_domain = defaultdict(list)
    seen = set()
    for url in urls:
        try:
            host, _, _, _, address, _ = split_url(url)
        except ValueError:
            continue
        if not host or address in seen:
            continue
        seen.add(address)
        by_domain[registrable_domain(host)].append(url)
    kept = []
    for domain, items in by_domain.items():
        rng.shuffle(items)
        kept.extend((u, domain) for u in items[:per_domain])
    rng.shuffle(kept)
    return kept[:limit]


def candidates():
    return {
        "logreg": Pipeline([("scale", StandardScaler()), ("clf", LogisticRegression(max_iter=2000))]),
        "gradient_boosting": Pipeline([("clf", HistGradientBoostingClassifier(
            max_iter=300, learning_rate=0.1, max_leaf_nodes=31, l2_regularization=1.0, random_state=SEED))]),
    }


def evaluate(model, x, y):
    prob = model.predict_proba(x)[:, 1]
    pred = (prob >= 0.5).astype(int)
    legit = y == 0
    started = time.perf_counter()
    for row in x[:100]:
        model.predict_proba(row.reshape(1, -1))
    latency_ms = (time.perf_counter() - started) * 10  # per URL
    return {
        "accuracy": round(accuracy_score(y, pred), 4),
        "precision": round(precision_score(y, pred), 4),
        "recall": round(recall_score(y, pred), 4),
        "f1": round(f1_score(y, pred), 4),
        "roc_auc": round(roc_auc_score(y, prob), 4),
        "brier": round(brier_score_loss(y, prob), 4),
        "false_positive_rate_at_0.5": round(float((prob[legit] >= 0.5).mean()), 4),
        "false_positive_rate_at_0.9": round(float((prob[legit] >= 0.9).mean()), 4),
        "recall_at_0.9": round(float((prob[~legit] >= 0.9).mean()), 4),
        "latency_ms_per_url": round(latency_ms, 3),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--phishing", nargs="+", required=True, help="phishing URL lists")
    parser.add_argument("--benign", nargs="+", required=True, help="legitimate URL lists")
    parser.add_argument("--per-class", type=int, default=100_000, help="URLs per class (default 100000)")
    parser.add_argument("--per-domain", type=int, default=20, help="most URLs kept from one site (default 20)")
    parser.add_argument("--out", default=str(MODELS / "url_model.joblib"))
    args = parser.parse_args()

    rng = random.Random(SEED)
    phishing = prepare([u for p in args.phishing for u in read_urls(p, PHISHING_LABELS)], args.per_domain, args.per_class, rng)
    benign = prepare([u for p in args.benign for u in read_urls(p, BENIGN_LABELS)], args.per_domain, args.per_class, rng)
    n = min(len(phishing), len(benign))
    phishing, benign = phishing[:n], benign[:n]
    print(f"{n} phishing + {n} legitimate URLs")

    rows = phishing + benign
    x = np.array([vector(u) for u, _ in rows], dtype=np.float32)
    y = np.array([1] * n + [0] * n)
    groups = np.array([d for _, d in rows])
    train_idx, test_idx = next(GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=SEED).split(x, y, groups))
    x_train, x_test, y_train, y_test = x[train_idx], x[test_idx], y[train_idx], y[test_idx]

    results = {}
    models = {}
    for name, model in candidates().items():
        started = time.perf_counter()
        model.fit(x_train, y_train)
        results[name] = evaluate(model, x_test, y_test)
        results[name]["train_seconds"] = round(time.perf_counter() - started, 1)
        models[name] = model
        print(name, json.dumps(results[name]))
    best = min(results, key=lambda k: results[k]["brier"])
    print("kept:", best)

    # Reasons: 95th percentile of each suspicious feature among legitimate URLs.
    legit = x_train[y_train == 0]
    thresholds = {}
    for name in REASON_TEXT:
        col = FEATURE_NAMES.index(name)
        thresholds[name] = float(np.percentile(legit[:, col], 95))

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump({"pipeline": models[best], "features": FEATURE_NAMES, "reason_thresholds": thresholds,
                 "reason_text": REASON_TEXT}, out, compress=3)
    report = {
        "model": best,
        "features": FEATURE_NAMES,
        "train_size": int(len(train_idx)),
        "test_size": int(len(test_idx)),
        "split": "by domain (no site in both train and test)",
        "per_domain_cap": args.per_domain,
        "results": results,
        "reason_thresholds": thresholds,
    }
    out.with_suffix(".json").write_text(json.dumps(report, indent=2) + "\n")
    print("saved", out)


if __name__ == "__main__":
    main()
