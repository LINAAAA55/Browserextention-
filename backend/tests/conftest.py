import os

# Never download threat feeds or call Google from the tests.
os.environ.setdefault("TRUSTGUARD_FEEDS_AUTO_START", "0")
os.environ.setdefault("TRUSTGUARD_GSB_KEY", "")
