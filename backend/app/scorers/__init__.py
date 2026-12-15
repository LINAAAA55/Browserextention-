"""Review scorers.

Every scorer takes the list of review texts of one product page and returns,
for each review, the probability that it is fake and the reasons why. The rest
of the backend only knows this interface, so the heuristic scorer used today
can be swapped for the trained model without touching the endpoint.
"""
from .base import ReviewScorer, ScoredReview
from .heuristic import HeuristicScorer
from .model import ModelScorer, load_scorer

__all__ = ["ReviewScorer", "ScoredReview", "HeuristicScorer", "ModelScorer", "load_scorer"]
