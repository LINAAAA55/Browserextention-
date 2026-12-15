// Trust Score formula: combines the four sub-scores (each 0-100) into one 0-100 score.
self.TrustGuard = self.TrustGuard || {};

TrustGuard.computeTrustScore = function (subScores) {
  const { WEIGHTS, PHISHING_GATE_THRESHOLD, GATE_CAP } = TrustGuard.config;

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
  if (totalWeight === 0) return { score: null, gated: false };

  let score = Math.round(weighted / totalWeight);

  // Phishing acts as a gate that caps the score.
  const phishing = subScores.phishing;
  const gated = typeof phishing === "number" && phishing < PHISHING_GATE_THRESHOLD;
  if (gated) score = Math.min(score, GATE_CAP);

  return { score, gated };
};
