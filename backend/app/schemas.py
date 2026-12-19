"""Request and response bodies of the review endpoint."""
from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import config


class ReviewRequest(BaseModel):
    """Only the review texts are accepted: no URL, product id or reviewer data.

    Any extra field is rejected, so the extension cannot send more by mistake.
    """

    model_config = ConfigDict(extra="forbid")

    reviews: List[str] = Field(..., max_length=config.MAX_REVIEWS)

    @field_validator("reviews")
    @classmethod
    def clean(cls, reviews: List[str]) -> List[str]:
        # Long texts are cut rather than refused; blank ones are dropped.
        cleaned = (r.strip()[: config.MAX_REVIEW_CHARS] for r in reviews)
        return [r for r in cleaned if r]


class ReviewResult(BaseModel):
    index: int = Field(..., description="Position of the review in the request (after blank ones are dropped)")
    fake_probability: float = Field(..., ge=0, le=1)
    suspicious: bool
    reasons: List[str]


class ReviewResponse(BaseModel):
    review_score: Optional[int] = Field(
        None, ge=0, le=100,
        description="100 = all reviews look genuine, 0 = all look fake. null when there are too few reviews.",
    )
    status: Literal["ok", "too_few_reviews"]
    review_count: int
    min_reviews: int
    suspicious_count: int
    fake_probabilities: List[float]
    reviews: List[ReviewResult]
    scorer: str
    latency_ms: float


class UrlRequest(BaseModel):
    """Only the address of the page: no page content, cookies or history."""

    model_config = ConfigDict(extra="forbid")

    url: str = Field(..., min_length=1, max_length=config.MAX_URL_CHARS)

    @field_validator("url")
    @classmethod
    def web_only(cls, url: str) -> str:
        url = url.strip().split("#", 1)[0]
        if not url.lower().startswith(("http://", "https://")):
            raise ValueError("only http(s) URLs are checked")
        return url


class FeedResult(BaseModel):
    listed: bool = Field(..., description="true when a threat feed reports this URL as phishing or malware")
    sources: List[str] = Field(..., description="Feeds that list it")
    checked: List[str] = Field(..., description="Feeds that were available and checked")
    errors: List[str] = []


class ModelResult(BaseModel):
    probability: Optional[float] = Field(None, ge=0, le=1, description="Phishing probability from the URL model")
    reasons: List[str] = []
    skipped: Optional[str] = Field(None, description="Why the model was not used (well-known site, no model, ...)")


class UrlResponse(BaseModel):
    feeds: FeedResult
    model: ModelResult
    latency_ms: float
