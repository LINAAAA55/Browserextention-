"""Threat feeds: is this URL already reported as phishing?

Three sources, each optional:

* OpenPhish community feed (https://openphish.com/feed.txt): free, no key.
* PhishTank (https://phishtank.org): verified phishing URLs, downloaded as
  CSV. Works without a key at a low rate limit; set TRUSTGUARD_PHISHTANK_KEY
  to use your application key.
* Google Safe Browsing Lookup API v4: only when TRUSTGUARD_GSB_KEY is set.

OpenPhish and PhishTank are downloaded in the background (at start-up, then
every TRUSTGUARD_FEED_REFRESH_HOURS) and kept on disk, so URLs are checked
locally and never sent to them. Safe Browsing is a live lookup: when its key
is set, the URL of the page is sent to Google, and the answer is cached.

A URL matches a feed entry when it is the same address, or lies under a listed
path ("evil.com/login/" also covers "evil.com/login/step2"). A whole host
matches only when the feed lists the site itself (no path): a feed entry on
sites.google.com/view/xyz must not flag every Google Sites page.
"""
import csv
import io
import json
import logging
import threading
import time
import urllib.request
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set, Tuple
from urllib.parse import urlsplit

log = logging.getLogger("trustguard")

USER_AGENT = "phishtank/trustguard-extension"


def normalise(url: str) -> Optional[Tuple[str, str]]:
    """(host, path) of a URL, lower-case host without "www.", no trailing "/".

    The query string is kept in the path, as feeds list it when it matters.
    """
    raw = url.strip()
    if not raw:
        return None
    if "://" not in raw:
        raw = "http://" + raw
    try:
        parts = urlsplit(raw)
        host = (parts.hostname or "").lower().rstrip(".")
    except ValueError:
        return None
    if not host:
        return None
    if host.startswith("www."):
        host = host[4:]
    path = parts.path.rstrip("/")
    if parts.query:
        path += "?" + parts.query
    return host, path


class FeedIndex:
    """URLs of one feed, indexed by host."""

    def __init__(self, urls: Iterable[str] = ()):
        self.sites: Set[str] = set()  # hosts listed as a whole
        self.paths: Dict[str, List[str]] = {}  # host -> listed paths
        self.size = 0
        for url in urls:
            self.add(url)

    def add(self, url: str) -> None:
        parsed = normalise(url)
        if not parsed:
            return
        host, path = parsed
        self.size += 1
        if path in ("", "/"):
            self.sites.add(host)
        else:
            self.paths.setdefault(host, []).append(path)

    def match(self, url: str) -> bool:
        parsed = normalise(url)
        if not parsed:
            return False
        host, path = parsed
        if host in self.sites:
            return True
        bare = path.split("?", 1)[0]
        for listed in self.paths.get(host, ()):
            if path == listed or bare == listed or path.startswith(listed + "/") or (
                    "?" not in listed and bare.startswith(listed + "/")):
                return True
        return False


def parse_openphish(text: str) -> List[str]:
    return [line.strip() for line in text.splitlines() if line.strip() and not line.startswith("#")]


def parse_phishtank(text: str) -> List[str]:
    reader = csv.DictReader(io.StringIO(text))
    return [row["url"] for row in reader if row.get("url")]


def _download(url: str, timeout: float = 30.0) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 (fixed https URLs)
        return response.read().decode("utf-8", errors="replace")


class LocalFeed:
    """A downloaded feed, refreshed in the background and cached on disk."""

    def __init__(self, name: str, url: str, parser, cache_dir: Path, fetch=_download):
        self.name = name
        self.url = url
        self.parser = parser
        self.cache = Path(cache_dir) / f"{name.lower()}.txt"
        self.fetch = fetch
        self.index = FeedIndex()
        self.updated: Optional[float] = None
        self.error: Optional[str] = None
        self._load_cache()

    def _load_cache(self) -> None:
        try:
            urls = self.cache.read_text(encoding="utf-8").splitlines()
            self.index = FeedIndex(urls)
            self.updated = self.cache.stat().st_mtime
        except OSError:
            pass

    def refresh(self) -> None:
        try:
            urls = self.parser(self.fetch(self.url))
            if not urls:
                raise ValueError("empty feed")
            self.index = FeedIndex(urls)
            self.updated = time.time()
            self.error = None
            try:
                self.cache.parent.mkdir(parents=True, exist_ok=True)
                self.cache.write_text("\n".join(urls), encoding="utf-8")
            except OSError as err:
                log.warning("could not cache %s feed: %s", self.name, err)
            log.info("%s feed: %d URLs", self.name, self.index.size)
        except Exception as err:  # network down, rate limited, ...: keep the old list
            self.error = str(err)
            log.warning("%s feed not updated: %s", self.name, err)

    def status(self) -> dict:
        return {"urls": self.index.size, "updated": self.updated, "error": self.error}


class SafeBrowsing:
    """Google Safe Browsing Lookup API v4, with a small answer cache."""

    ENDPOINT = "https://safebrowsing.googleapis.com/v4/threatMatches:find?key="

    def __init__(self, api_key: str, timeout: float = 1.5, cache_seconds: int = 300, post=None):
        self.api_key = api_key
        self.timeout = timeout
        self.cache_seconds = cache_seconds
        self.cache: Dict[str, Tuple[float, Optional[str]]] = {}
        self.post = post or self._post
        self.error: Optional[str] = None

    def _post(self, body: dict) -> dict:
        request = urllib.request.Request(
            self.ENDPOINT + self.api_key, data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(request, timeout=self.timeout) as response:  # noqa: S310
            return json.loads(response.read() or b"{}")

    def lookup(self, url: str) -> Optional[str]:
        """Threat type ("SOCIAL_ENGINEERING", ...) or None. Raises on failure."""
        now = time.time()
        cached = self.cache.get(url)
        if cached and cached[0] > now:
            return cached[1]
        body = {
            "client": {"clientId": "trustguard", "clientVersion": "0.2.0"},
            "threatInfo": {
                "threatTypes": ["SOCIAL_ENGINEERING", "MALWARE", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"],
                "platformTypes": ["ANY_PLATFORM"],
                "threatEntryTypes": ["URL"],
                "threatEntries": [{"url": url}],
            },
        }
        matches = self.post(body).get("matches") or []
        threat = matches[0].get("threatType") if matches else None
        if len(self.cache) > 5000:
            self.cache.clear()
        self.cache[url] = (now + self.cache_seconds, threat)
        return threat


class ThreatFeeds:
    def __init__(self, feeds: List[LocalFeed], safe_browsing: Optional[SafeBrowsing] = None,
                 refresh_hours: float = 6.0):
        self.feeds = feeds
        self.safe_browsing = safe_browsing
        self.refresh_hours = refresh_hours
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        """Download the feeds now and then every refresh_hours, in a daemon thread."""
        if self._thread or not self.feeds:
            return

        def loop():
            while True:
                for feed in self.feeds:
                    feed.refresh()
                time.sleep(max(0.1, self.refresh_hours) * 3600)

        self._thread = threading.Thread(target=loop, name="threat-feeds", daemon=True)
        self._thread.start()

    def check(self, url: str) -> dict:
        """{"listed": bool, "sources": [...], "checked": [...], "errors": [...]}"""
        sources, checked, errors = [], [], []
        for feed in self.feeds:
            if feed.index.size == 0:
                continue
            checked.append(feed.name)
            if feed.index.match(url):
                sources.append(feed.name)
        if self.safe_browsing:
            try:
                threat = self.safe_browsing.lookup(url)
                checked.append("Google Safe Browsing")
                if threat:
                    sources.append(f"Google Safe Browsing ({threat.replace('_', ' ').lower()})")
            except Exception as err:
                errors.append(f"Google Safe Browsing: {err}")
        return {"listed": bool(sources), "sources": sources, "checked": checked, "errors": errors}

    def status(self) -> dict:
        info = {feed.name: feed.status() for feed in self.feeds}
        info["Google Safe Browsing"] = "on" if self.safe_browsing else "off (no TRUSTGUARD_GSB_KEY)"
        return info


def from_config(config) -> ThreatFeeds:
    feeds = []
    if config.OPENPHISH_ENABLED:
        feeds.append(LocalFeed("OpenPhish", config.OPENPHISH_URL, parse_openphish, config.FEED_CACHE_DIR))
    if config.PHISHTANK_ENABLED:
        feeds.append(LocalFeed("PhishTank", config.PHISHTANK_URL, parse_phishtank, config.FEED_CACHE_DIR))
    gsb = SafeBrowsing(config.GSB_KEY) if config.GSB_KEY else None
    return ThreatFeeds(feeds, gsb, config.FEED_REFRESH_HOURS)
