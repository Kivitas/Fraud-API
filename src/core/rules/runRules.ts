import type {
  CanonicalTransaction,
  EngineConfig,
  RuleDefinition,
  RuleId,
} from '../types.ts';
import type { LedgerAdjacencyIndex } from '../contracts.ts';
import { JURISDICTIONS } from '../dataLayer.ts';
import { getProfileThresholdScale, getProfileWeightMultiplier } from '../schema.ts';
import type { RawRuleHit, RuleExecutionContext } from './registry.ts';
import { getEffectiveRules } from './registry.ts';
import { runScreeningRules } from './screeningRules.ts';
import { runWindowRules } from './windowRules.ts';
import { runGraphRules } from './graphRules.ts';
import { runFiatRules } from './fiatRules.ts';

export interface RuleExecutionResult {
  hitsByTx: RawRuleHit[][];
  effectiveRules: RuleDefinition[];
  truncationWarnings: string[];
}

/**
 * Runs all 19 AML rules strictly causally over chronologically sorted transactions.
 * Deduplicates identical `(txIdx, ruleId)` hits keeping the higher-weight entry.
 * NEVER reads `tx.label`.
 */
export function runAllRules(
  transactions: CanonicalTransaction[],
  adj: LedgerAdjacencyIndex,
  config: EngineConfig
): RuleExecutionResult {
  const effectiveRules = getEffectiveRules(config);
  const rulesById = new Map<RuleId, RuleDefinition>(
    effectiveRules.map((rule) => [rule.id, rule])
  );
  const jurisdiction = JURISDICTIONS[config.jurisdiction] ?? JURISDICTIONS.US_FINCEN;
  const profileScale = getProfileThresholdScale(config.profile);
  const weightMultiplier = getProfileWeightMultiplier(config.profile);

  const hitsByTx: RawRuleHit[][] = new Array(transactions.length);
  for (let i = 0; i < transactions.length; i++) {
    hitsByTx[i] = [];
  }
  const hitIndexByTxRule: Map<RuleId, number>[] = new Array(transactions.length);
  const truncationWarnings: string[] = [];

  const ctx: RuleExecutionContext = {
    transactions,
    adj,
    jurisdiction,
    profile: config.profile,
    profileScale,
    weightMultiplier,
    rulesById,
    truncationWarnings,
    addHit(txIdx: number, hit: RawRuleHit): void {
      if (txIdx < 0 || txIdx >= transactions.length) return;
      let idxMap = hitIndexByTxRule[txIdx];
      if (!idxMap) {
        idxMap = new Map<RuleId, number>();
        hitIndexByTxRule[txIdx] = idxMap;
      }
      const existingPos = idxMap.get(hit.ruleId);
      if (existingPos !== undefined) {
        if (hit.weight > hitsByTx[txIdx][existingPos].weight) {
          hitsByTx[txIdx][existingPos] = hit;
        }
        return;
      }
      idxMap.set(hit.ruleId, hitsByTx[txIdx].length);
      hitsByTx[txIdx].push(hit);
    },
  };

  runScreeningRules(ctx);
  runWindowRules(ctx);
  runGraphRules(ctx);
  runFiatRules(ctx);

  return {
    hitsByTx,
    effectiveRules,
    truncationWarnings,
  };
}
