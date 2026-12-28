import type { AnalysisResult, RiskTier, TierThresholds } from '../types.ts';
import { classifyRiskTier, hasSanctionsRuleHit, round2 } from './noisyOr.ts';

function emptyTierCounts(): Record<RiskTier, number> {
  return {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
  };
}

/**
 * Recomputes transaction and entity tier distributions under hypothetical
 * tier cutoff thresholds without re-running rules or mutating the original result.
 */
export function simulateThresholdWhatIf(
  result: AnalysisResult,
  thresholds: TierThresholds
): {
  txTierCounts: Record<RiskTier, number>;
  entityTierCounts: Record<RiskTier, number>;
  alertRatePct: number;
} {
  const txTierCounts = emptyTierCounts();
  const entityTierCounts = emptyTierCounts();

  for (let i = 0; i < result.transactions.length; i++) {
    const st = result.transactions[i];
    const isSanctions = hasSanctionsRuleHit(st.hits);
    const tier = classifyRiskTier(st.score, thresholds, isSanctions);
    txTierCounts[tier]++;
  }

  for (let i = 0; i < result.entityAlerts.length; i++) {
    const entity = result.entityAlerts[i];
    const tier = classifyRiskTier(entity.score, thresholds, entity.isSanctionedHit);
    entityTierCounts[tier]++;
  }

  const totalTx = result.transactions.length;
  const alertRatePct =
    totalTx > 0
      ? round2(((txTierCounts.CRITICAL + txTierCounts.HIGH) / totalTx) * 100)
      : 0;

  return {
    txTierCounts,
    entityTierCounts,
    alertRatePct,
  };
}
