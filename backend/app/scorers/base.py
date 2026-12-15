"""Common interface for every review scorer."""
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import List


@dataclass
class ScoredReview:
    fake_probability: float
    reasons: List[str] = field(default_factory=list)


class ReviewScorer(ABC):
    #: Short name returned in every response, so the extension can show which scorer answered.
    name: str = "base"

    @abstractmethod
    def score(self, reviews: List[str]) -> List[ScoredReview]:
        """Score all reviews of one page at once (some signals compare reviews with each other)."""
