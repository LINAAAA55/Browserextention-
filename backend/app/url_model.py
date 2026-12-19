"""Phishing URL model: probability that an address is a phishing page.

Loads the pipeline saved by training/train_url_model.py. The model only sees
the address, so on very popular sites whose normal URLs look odd (long random
document ids on docs.google.com, for example) it would raise false alarms;
those sites are skipped and left to the threat feeds, which do know about
phishing pages hosted there.
"""
import logging
from dataclasses import dataclass, field
from typing import List, Optional

import numpy as np

from .url_features import extract, registrable_domain, split_url

log = logging.getLogger("trustguard")

# Very popular sites (registrable domains). Their own pages are not scored by
# the model; reported phishing pages hosted on them are still caught by the feeds.
WELL_KNOWN = {
    "google.com", "google.fr", "google.tn", "youtube.com", "gmail.com", "googleusercontent.com",
    "facebook.com", "instagram.com", "whatsapp.com", "messenger.com", "linkedin.com", "twitter.com",
    "x.com", "tiktok.com", "reddit.com", "pinterest.com", "snapchat.com", "telegram.org",
    "wikipedia.org", "wikimedia.org", "github.com", "gitlab.com", "stackoverflow.com",
    "microsoft.com", "live.com", "office.com", "outlook.com", "bing.com", "apple.com", "icloud.com",
    "yahoo.com", "netflix.com", "spotify.com", "zoom.us", "dropbox.com", "openai.com", "chatgpt.com",
    "mozilla.org", "cloudflare.com", "adobe.com", "canva.com",
    "paypal.com", "stripe.com", "booking.com", "airbnb.com", "tripadvisor.com",
    "lemonde.fr", "bbc.co.uk", "bbc.com", "cnn.com", "nytimes.com", "theguardian.com",
}


@dataclass
class UrlVerdict:
    probability: Optional[float]
    reasons: List[str] = field(default_factory=list)
    skipped: Optional[str] = None


class UrlModel:
    def __init__(self, bundle: dict):
        self.pipeline = bundle["pipeline"]
        self.features = bundle["features"]
        self.thresholds = bundle.get("reason_thresholds", {})
        self.reason_text = bundle.get("reason_text", {})

    def score(self, url: str) -> UrlVerdict:
        host = split_url(url)[0]
        if not host:
            return UrlVerdict(None, skipped="not a web address")
        if registrable_domain(host) in WELL_KNOWN:
            return UrlVerdict(None, skipped="well-known site")
        feats = extract(url)
        row = np.array([[float(feats[name]) for name in self.features]], dtype=np.float32)
        probability = float(self.pipeline.predict_proba(row)[0, 1])
        reasons = []
        for name, limit in self.thresholds.items():
            value = feats.get(name, 0)
            if value > limit and value > 0 and name in self.reason_text:
                reasons.append(self.reason_text[name].format(value=value))
        return UrlVerdict(round(probability, 4), reasons[:4])


def load_url_model(path: str) -> Optional[UrlModel]:
    if not path:
        return None
    try:
        import joblib

        model = UrlModel(joblib.load(path))
        log.info("URL model loaded from %s", path)
        return model
    except Exception as err:  # missing file, other scikit-learn version, ...
        log.warning("URL model not loaded (%s): the URL check uses the threat feeds only", err)
        return None
