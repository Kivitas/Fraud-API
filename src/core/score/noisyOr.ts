import type { RiskTier, RuleHit, TierThresholds } from '../types.ts';
import type { RawRuleHit } from '../rules/registry.ts';
import { severityRank } from '../rules/registry.ts';

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function clampProb(prob: number): number {
  if (!Number.isFinite(prob)) return 0;
  if (prob < 0) return 0;
  if (prob > 1) return 1;
  return prob;
}

export function computeNoisyOrProbability(weights: readonly number[]): number {
  if (weights.length === 0) return 0;
  let complement = 1;
  for (let i = 0; i < weights.length; i++) {
    const w = clampProb(weights[i]);
    complement *= 1 - w;
  }
  return clampProb(1 - complement);
}

/**
 * Computes exact transaction Noisy-OR probability, 0..100 score, and exact
 * marginal leave-one-out attribution deltaScore for every triggered rule hit.
 */
export function computeExactMarginalAttributions(
  rawHits: readonly RawRuleHit[]
): { probability: number; score: number; hits: RuleHit[] } {
  if (rawHits.length === 0) {
    return { probability: 0, score: 0, hits: [] };
  }

  let totalComplement = 1;
  for (let i = 0; i < rawHits.length; i++) {
    totalComplement *= 1 - clampProb(rawHits[i].weight);
  }
  const probability = clampProb(1 - totalComplement);
  const score = round2(probability * 100);

  const hits: RuleHit[] = rawHits.map((hit, idx) => {
    let complementWithout = 1;
    for (let j = 0; j < rawHits.length; j++) {
      if (j === idx) continue;
      complementWithout *= 1 - clampProb(rawHits[j].weight);
    }
    const probWithout = clampProb(1 - complementWithout);
    const deltaScore = round2((probability - probWithout) * 100);
    return {
      ...hit,
      deltaScore,
    };
  });

  hits.sort(
    (a, b) =>
      b.deltaScore - a.deltaScore ||
      b.weight - a.weight ||
      severityRank(b.severity) - severityRank(a.severity) ||
      a.ruleId.localeCompare(b.ruleId)
  );

  return { probability, score, hits };
}

export function hasSanctionsRuleHit(
  hits: readonly Pick<RuleHit, 'ruleId'>[]
): boolean {
  for (let i = 0; i < hits.length; i++) {
    const id = hits[i].ruleId;
    if (id === 'R01_SANCTIONS_LIST' || id === 'R02_SANCTIONS_FLAG') {
      return true;
    }
  }
  return false;
}

export function classifyRiskTier(
  score: number,
  thresholds: TierThresholds,
  isSanctionsHit: boolean
): RiskTier {
  if (isSanctionsHit || score >= thresholds.critical) return 'CRITICAL';
  if (score >= thresholds.high) return 'HIGH';
  if (score >= thresholds.medium) return 'MEDIUM';
  return 'LOW';
}

export function pickPrimaryTypology(hits: readonly RuleHit[]): string {
  if (hits.length === 0) return 'Standard Low Risk';
  let best = hits[0];
  for (let i = 1; i < hits.length; i++) {
    const curr = hits[i];
    if (
      curr.weight > best.weight ||
      (curr.weight === best.weight &&
        (severityRank(curr.severity) > severityRank(best.severity) ||
          (severityRank(curr.severity) === severityRank(best.severity) &&
            curr.ruleId.localeCompare(best.ruleId) < 0)))
    ) {
      best = curr;
    }
  }
  return best.typology;
}
