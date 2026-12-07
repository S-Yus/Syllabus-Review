import scoring from "@config/scoring.json";

export type ScoringConfig = typeof scoring;
export const scoringConfig: ScoringConfig = scoring;
export const SCORING_VERSION = scoring.version;
