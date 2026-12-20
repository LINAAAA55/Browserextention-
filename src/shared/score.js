// Trust Score formula: combines the four sub-scores (each 0-100) into one 0-100 score.
self.TrustGuard = self.TrustGuard || {};

// options.lookalike: true when the Phishing module found a lookalike domain.
// options.reported: true when a threat feed lists the page as phishing.
TrustGuard.computeTrustScore = function (subScores, options = {}) {
  const { WEIGHTS, PHISHING_GATE_THRESHOLD, GATE_CAP, LOOKALIKE_CAP } = TrustGuard.config;

  // Only weight the modules that produced a score (e.g. on non-Amazon pages
  // only phishing runs). Weights are renormalised so the result stays 0-100.
  let weighted = 0;
  let totalWeight = 0;
  for (const [key, weight] of Object.entries(WEIGHTS)) {
    const value = subScores[key];
    if (typeof value === "number") {
      weighted += weight * value;
      totalWeight += weight;
    }
  }
  if (totalWeight === 0) return { score: null, gated: false, gateReason: null };

  let score = Math.round(weighted / totalWeight);

  // Phishing acts as a gate that caps the score.
  let gateReason = null;
  const phishing = subScores.phishing;
  if (options.reported) {
    score = Math.min(score, LOOKALIKE_CAP);
    gateReason = "reported";
  } else if (options.lookalike) {
    score = Math.min(score, LOOKALIKE_CAP);
    gateReason = "lookalike";
  } else if (typeof phishing === "number" && phishing < PHISHING_GATE_THRESHOLD) {
    score = Math.min(score, GATE_CAP);
    gateReason = "phishing";
  }

  return { score, gated: gateReason !== null, gateReason };
};
