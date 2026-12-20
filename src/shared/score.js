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
  if (totalWeight === 0) return { score: null, rawScore: null, gated: false, gateReason: null };

  const rawScore = Math.round(weighted / totalWeight);
  let score = rawScore;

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

  return { score, rawScore, gated: gateReason !== null, gateReason };
};

// Verdict shown on the popup badge, with the same thresholds as the score colours.
TrustGuard.trustVerdict = function (score) {
  if (typeof score !== "number") return { level: "none", label: "Not enough data" };
  if (score >= 70) return { level: "good", label: "Looks trustworthy" };
  if (score >= 40) return { level: "mid", label: "Be careful" };
  return { level: "bad", label: "High risk" };
};

const MODULE_LABELS = {
  review: "Fake reviews",
  phishing: "Phishing & URL",
  ad: "Scam ads",
  seller: "Seller trust"
};

// Explains a report: the verdict, and for each detector its share of the
// final score, how many points it cost, and what it found.
// modules: { review, phishing, ad, seller }, each { score, signals } or missing.
// options: { lookalike, reported, lookalikeBrand } as for computeTrustScore.
TrustGuard.explainTrustScore = function (modules, options = {}) {
  const { WEIGHTS, GATE_CAP, LOOKALIKE_CAP } = TrustGuard.config;
  const subScores = {};
  for (const key of Object.keys(WEIGHTS)) {
    const m = modules[key];
    subScores[key] = m && typeof m.score === "number" ? m.score : null;
  }
  const result = TrustGuard.computeTrustScore(subScores, options);

  const totalWeight = Object.entries(WEIGHTS)
    .filter(([key]) => subScores[key] !== null)
    .reduce((sum, [, w]) => sum + w, 0);

  const detectors = Object.entries(WEIGHTS).map(([key, weight]) => {
    const m = modules[key];
    const signals = (m && m.signals) || [];
    const problems = signals.filter((s) => s.level === "bad").map((s) => s.text);
    const score = subScores[key];
    if (score === null) {
      const why = signals.find((s) => s.level === "info");
      return {
        key, label: MODULE_LABELS[key], weight, score: null, counted: false,
        share: 0, pointsLost: 0, problems,
        summary: why ? why.text : "Did not run on this page"
      };
    }
    const share = weight / totalWeight;
    const pointsLost = Math.round(share * (100 - score) * 10) / 10;
    let summary;
    if (problems.length === 0) {
      const good = signals.find((s) => s.level === "good");
      summary = good ? good.text : "No problems found";
    } else {
      summary = problems.length === 1 ? problems[0] : `${problems.length} problems, worst: ${problems[0]}`;
    }
    return { key, label: MODULE_LABELS[key], weight, score, counted: true, share, pointsLost, problems, summary };
  });

  // Main reasons: a cap first (it overrides everything), then the detectors
  // that cost the most points.
  const reasons = [];
  if (result.gateReason === "reported") {
    reasons.push(`Listed by a phishing threat feed: score capped at ${LOOKALIKE_CAP}`);
  } else if (result.gateReason === "lookalike") {
    reasons.push(`Domain imitates ${options.lookalikeBrand || "a known shop"}: score capped at ${LOOKALIKE_CAP}`);
  } else if (result.gateReason === "phishing") {
    reasons.push(`Phishing score below the safe level: score capped at ${GATE_CAP}`);
  }
  detectors
    .filter((d) => d.counted && d.pointsLost >= 1 && d.problems.length > 0)
    .sort((a, b) => b.pointsLost - a.pointsLost)
    .slice(0, 3)
    .forEach((d) => {
      // The detector's own deduction, "(−35)", is on its 0-100 scale: drop it
      // so the only number shown is what it cost the Trust Score.
      const problem = d.problems[0].replace(/\s*\(−\d+\)$/, "");
      reasons.push(`${d.label} (−${Math.round(d.pointsLost)}): ${problem}`);
    });

  return {
    score: result.score,
    rawScore: result.rawScore,
    gated: result.gated,
    gateReason: result.gateReason,
    verdict: TrustGuard.trustVerdict(result.score),
    detectors,
    reasons
  };
};
