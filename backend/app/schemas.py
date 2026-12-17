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
