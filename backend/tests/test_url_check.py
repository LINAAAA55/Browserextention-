"""Tests of the phishing URL check: feeds, URL features, URL model and endpoint."""
from fastapi.testclient import TestClient

from app import main
from app.threat_feeds import FeedIndex, LocalFeed, SafeBrowsing, ThreatFeeds, parse_openphish, parse_phishtank
from app.url_features import FEATURE_NAMES, extract, vector

client = TestClient(main.app)


# --- feeds -----------------------------------------------------------------

def test_feed_index_matching():
    index = FeedIndex([
        "http://evil-shop.xyz/",
        "https://sites.google.com/view/paypal-verify",
        "https://www.bad.example/login/index.php?id=7",
    ])
    assert index.match("https://evil-shop.xyz/anything/here")  # whole site listed
    assert index.match("http://www.evil-shop.xyz")
    assert index.match("https://sites.google.com/view/paypal-verify")
    assert index.match("https://sites.google.com/view/paypal-verify/step2")
    assert not index.match("https://sites.google.com/view/my-bakery")  # same host, other page
    assert index.match("https://bad.example/login/index.php?id=7")
    # Without the listed query it may be another page of the same script.
    assert not index.match("https://bad.example/login/index.php")
    assert not index.match("https://bad.example/")
    assert not index.match("https://example.com/")


def test_parsers():
    assert parse_openphish("https://a.example/x\n\n# note\nhttp://b.example/\n") == ["https://a.example/x", "http://b.example/"]
    csv_text = "phish_id,url,phish_detail_url,submission_time,verified\n1,http://c.example/p,x,y,yes\n"
    assert parse_phishtank(csv_text) == ["http://c.example/p"]


def test_local_feed_refresh_and_cache(tmp_path):
    feed = LocalFeed("OpenPhish", "https://feed", parse_openphish, tmp_path, fetch=lambda url: "http://evil.example/login\n")
    feed.refresh()
    assert feed.index.match("http://evil.example/login")
    # A new instance reads the cached copy without downloading.
    cached = LocalFeed("OpenPhish", "https://feed", parse_openphish, tmp_path, fetch=lambda url: 1 / 0)
    assert cached.index.match("http://evil.example/login")
    # A failed download keeps the old list.
    cached.refresh()
    assert cached.error and cached.index.size == 1


def test_safe_browsing_lookup_and_cache():
    calls = []

    def post(body):
        calls.append(body)
        url = body["threatInfo"]["threatEntries"][0]["url"]
        return {"matches": [{"threatType": "SOCIAL_ENGINEERING"}]} if "evil" in url else {}

    gsb = SafeBrowsing("key", post=post)
    feeds = ThreatFeeds([], gsb)
    result = feeds.check("https://evil.example/")
    assert result["listed"] and result["sources"] == ["Google Safe Browsing (social engineering)"]
    assert not feeds.check("https://fine.example/")["listed"]
    feeds.check("https://evil.example/")
    assert len(calls) == 2  # third lookup answered from the cache


def test_safe_browsing_failure_is_reported_not_raised():
    def post(body):
        raise TimeoutError("timed out")

    result = ThreatFeeds([], SafeBrowsing("key", post=post)).check("https://a.example/")
    assert not result["listed"] and result["errors"]


# --- features and model ----------------------------------------------------

def test_features():
    f = extract("http://user@192.168.1.10:8080/login.php?next=https://x.example")
    assert f["is_ip"] == 1 and f["has_at"] == 1 and f["has_port"] == 1
    assert f["php_or_html"] == 1 and f["url_in_query"] == 1 and f["suspicious_words"] >= 1
    g = extract("https://secure.paypal-verify.account.web.app/x")
    assert g["free_host"] == 1 and g["brand_outside_domain"] == 1 and g["subdomain_levels"] >= 2
    assert extract("https://www.paypal.com/signin")["brand_outside_domain"] == 0
    # Scheme and "www." are ignored.
    assert vector("https://www.example.com/a") == vector("example.com/a")
    assert len(vector("https://example.com")) == len(FEATURE_NAMES)


def test_model_scores_obvious_cases():
    model = main.url_model
    assert model is not None, "models/url_model.joblib should load"
    phish = model.score("https://paypal-account-verify-secure.com/signin/webscr?cmd=login")
    assert phish.probability > 0.9 and phish.reasons
    assert model.score("https://www.allbirds.com/products/mens-tree-runners").probability < 0.5
    assert model.score("https://docs.google.com/document/d/1aBcD3fGhIjKlMnOpQrStUvWxYz/edit").skipped == "well-known site"


# --- endpoint --------------------------------------------------------------

def test_check_url_endpoint(monkeypatch):
    monkeypatch.setattr(main, "feeds", ThreatFeeds([_feed(["http://evil.example/login"])]))
    body = client.post("/check/url", json={"url": "http://evil.example/login#frag"}).json()
    assert body["feeds"] == {"listed": True, "sources": ["OpenPhish"], "checked": ["OpenPhish"], "errors": []}
    assert 0 <= body["model"]["probability"] <= 1

    body = client.post("/check/url", json={"url": "https://example.com/"}).json()
    assert body["feeds"]["listed"] is False


def test_check_url_rejects_bad_input():
    assert client.post("/check/url", json={"url": "file:///etc/passwd"}).status_code == 422
    assert client.post("/check/url", json={"url": "https://a.example", "cookies": "x"}).status_code == 422
    assert client.post("/check/url", json={"url": "https://a.example/" + "x" * 3000}).status_code == 422


def test_health_lists_feeds():
    body = client.get("/health").json()
    assert "url_model" in body and "Google Safe Browsing" in body["feeds"]


def _feed(urls):
    feed = LocalFeed("OpenPhish", "unused", parse_openphish, "/nonexistent", fetch=lambda url: "")
    feed.index = FeedIndex(urls)
    return feed


def test_env_file_is_read_without_overriding_the_shell(tmp_path, monkeypatch):
    from app.config import _load_env_file

    env = tmp_path / ".env"
    env.write_text('# comment\nTG_TEST_A="from-file"\nexport TG_TEST_B=b\nTG_TEST_C=file\n', encoding="utf-8")
    monkeypatch.setenv("TG_TEST_C", "shell")
    monkeypatch.delenv("TG_TEST_A", raising=False)
    monkeypatch.delenv("TG_TEST_B", raising=False)
    _load_env_file(env)
    import os
    assert os.environ["TG_TEST_A"] == "from-file" and os.environ["TG_TEST_B"] == "b"
    assert os.environ["TG_TEST_C"] == "shell"
