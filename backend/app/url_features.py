"""Features of a URL for the phishing URL model.

The same function is used to train the model (training/train_url_model.py)
and to score pages in the backend, so both always see the same numbers.

Only the address is used, never the page. The scheme ("http://", "https://")
and a leading "www." are removed first: the extension already checks HTTPS
with its own rule, and the training lists write them inconsistently (some
lists drop the scheme), so the model would learn the list instead of the URL.
"""
import ipaddress
import math
import re
from collections import Counter
from typing import Dict, List
from urllib.parse import urlsplit

# Second-level labels used under country TLDs (amazon.co.uk), as in phishing.js.
SECOND_LEVEL = {"co", "com", "net", "org", "gov", "ac", "edu", "ne", "or"}

# Cheap TLDs common in scam campaigns, as in phishing.js.
RISKY_TLDS = {
    "shop", "xyz", "top", "click", "live", "buzz", "icu", "cyou", "rest",
    "monster", "cfd", "sbs", "online", "site", "store", "vip", "work", "fit",
    "loan", "win", "bid", "zip", "mov", "gq", "tk", "ml", "cf", "ga",
}

# Free hosting, site builders and tunnels where anyone can put up a page in a
# minute, so phishing kits are often hosted there.
FREE_HOSTS = (
    "workers.dev", "pages.dev", "firebaseapp.com", "web.app", "github.io", "netlify.app",
    "vercel.app", "weebly.com", "wixsite.com", "000webhostapp.com", "blogspot.com",
    "glitch.me", "repl.co", "replit.app", "ngrok.io", "ngrok-free.app", "herokuapp.com",
    "azurewebsites.net", "appspot.com", "r2.dev", "ipfs.io", "webflow.io", "square.site",
    "godaddysites.com", "sites.google.com", "docs.google.com", "forms.gle", "jimdosite.com",
    "wordpress.com", "framer.app", "surge.sh", "translate.goog", "onrender.com", "fly.dev",
)

# Words that phishing URLs use to look official or urgent (EN and FR).
SUSPICIOUS_WORDS = (
    "login", "logon", "signin", "sign-in", "verify", "verification", "secure", "security",
    "account", "update", "confirm", "banking", "password", "passwd", "webscr", "wallet",
    "unlock", "suspend", "billing", "invoice", "payment", "refund", "recover", "authenticate",
    "auth", "support", "customer", "service", "client", "connexion", "compte", "securite",
    "paiement", "livraison", "colis", "remboursement", "facture", "parcel", "delivery", "track",
)

# Names of brands that phishing pages imitate. Only counted outside their own
# domain (see brand_outside_domain).
BRANDS = (
    "amazon", "paypal", "ebay", "apple", "icloud", "microsoft", "office365", "outlook",
    "netflix", "facebook", "instagram", "whatsapp", "google", "binance", "coinbase",
    "metamask", "dhl", "fedex", "usps", "chase", "wellsfargo", "jumia", "aliexpress",
    "temu", "walmart", "poste", "laposte", "visa", "mastercard", "adobe", "dropbox",
)

FEATURE_NAMES = [
    "url_length", "host_length", "path_length", "query_length",
    "subdomain_levels", "host_dots", "host_hyphens", "host_digits", "url_digit_ratio",
    "host_entropy", "path_entropy", "url_entropy",
    "path_depth", "query_params", "special_chars", "percent_escapes",
    "longest_host_label", "longest_path_token", "max_consonant_run",
    "is_ip", "has_at", "has_port", "punycode", "double_slash_in_path",
    "tld_risky", "tld_length", "tld_is_country",
    "free_host", "suspicious_words", "brand_outside_domain",
    "php_or_html", "executable_ext", "url_in_query", "hex_token",
]


def registrable_domain(host: str) -> str:
    labels = host.lower().rstrip(".").split(".")
    if len(labels) <= 2:
        return ".".join(labels)
    take = 3 if len(labels[-1]) == 2 and labels[-2] in SECOND_LEVEL else 2
    return ".".join(labels[-take:])


def entropy(text: str) -> float:
    """Shannon entropy in bits per character (random strings score high)."""
    if not text:
        return 0.0
    counts = Counter(text)
    n = len(text)
    return -sum(c / n * math.log2(c / n) for c in counts.values())


def split_url(url: str):
    """Return (host, port, path, query, normalised address) of a URL.

    The address keeps host, path and query without scheme, "www." or fragment.
    """
    raw = url.strip()
    if not re.match(r"^[a-z][a-z0-9+.-]*://", raw, re.I):
        raw = "http://" + raw
    parts = urlsplit(raw)
    netloc = parts.netloc
    at = "@" in netloc
    hostport = netloc.rsplit("@", 1)[-1]
    try:
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:  # bad port
        host, port = hostport.lower().split(":")[0], None
    if host.startswith("www."):
        host = host[4:]
    path = parts.path or ""
    query = parts.query or ""
    address = host + path + ("?" + query if query else "")
    return host, port, path, query, address, at


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
        return True
    except ValueError:
        return bool(re.fullmatch(r"(0x[0-9a-f]+|\d+)", host))  # 0x7f000001, 2130706433


def extract(url: str) -> Dict[str, float]:
    host, port, path, query, address, at = split_url(url)
    labels = [l for l in host.split(".") if l]
    domain = registrable_domain(host)
    tld = labels[-1] if labels else ""
    is_ip = _is_ip(host)
    lower = address.lower()
    path_tokens = [t for t in re.split(r"[/?&=._\-+~%]", path + "?" + query) if t]
    consonant_runs = re.findall(r"[bcdfghjklmnpqrstvwxz]+", host)
    named = ".".join(labels[: -len(domain.split("."))]) if not is_ip else ""

    def brand_outside() -> int:
        own = domain.split(".")[0]
        rest = lower.replace(domain, " ", 1) if domain else lower
        return int(any(b in rest and b != own for b in BRANDS))

    return {
        "url_length": len(address),
        "host_length": len(host),
        "path_length": len(path),
        "query_length": len(query),
        "subdomain_levels": 0 if is_ip else max(0, len(labels) - len(domain.split("."))),
        "host_dots": host.count("."),
        "host_hyphens": host.count("-"),
        "host_digits": sum(ch.isdigit() for ch in host) if not is_ip else 0,
        "url_digit_ratio": sum(ch.isdigit() for ch in address) / max(1, len(address)),
        "host_entropy": entropy(host),
        "path_entropy": entropy(path + query),
        "url_entropy": entropy(address),
        "path_depth": len([p for p in path.split("/") if p]),
        "query_params": len([p for p in query.split("&") if p]),
        "special_chars": sum(address.count(c) for c in "@~_=&;!*$,"),
        "percent_escapes": address.count("%"),
        "longest_host_label": max((len(l) for l in labels), default=0),
        "longest_path_token": max((len(t) for t in path_tokens), default=0),
        "max_consonant_run": max((len(r) for r in consonant_runs), default=0),
        "is_ip": int(is_ip),
        "has_at": int(at or "@" in path),
        "has_port": int(port is not None and port not in (80, 443)),
        "punycode": int("xn--" in host),
        "double_slash_in_path": int("//" in path),
        "tld_risky": int(tld in RISKY_TLDS),
        "tld_length": len(tld) if not is_ip else 0,
        "tld_is_country": int(len(tld) == 2 and not is_ip),
        "free_host": int(any(host == h or host.endswith("." + h) or lower.startswith(h + "/") for h in FREE_HOSTS)),
        "suspicious_words": sum(w in lower for w in SUSPICIOUS_WORDS),
        "brand_outside_domain": brand_outside(),
        "php_or_html": int(bool(re.search(r"\.(php|html?|aspx?)(\b|$)", path.lower()))),
        "executable_ext": int(bool(re.search(r"\.(exe|apk|scr|zip|rar|msi|dmg|js)$", path.lower()))),
        "url_in_query": int(bool(re.search(r"(https?(:|%3a)//|www\.)", query.lower()))),
        "hex_token": int(bool(re.search(r"[0-9a-f]{16,}", lower)) or bool(named and re.search(r"[0-9a-z]{20,}", named))),
    }


def vector(url: str) -> List[float]:
    feats = extract(url)
    return [float(feats[name]) for name in FEATURE_NAMES]
