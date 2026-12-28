import type {
  DataQualityReport,
  EvaluationPoint,
  EvaluationReport,
  PerRulePrecision,
  RuleId,
  ScoredTransaction,
  TierThresholds,
} from '../types.ts';
import { createSeededRng, seededShuffle } from '../prng.ts';
import { hasSanctionsRuleHit } from '../score/noisyOr.ts';

const NO_LABELS_REASON =
  'Uploaded ledger does not contain an independent ground-truth label column (e.g., label, is_fraud, is_laundering). Precision, recall, and F1 are never fabricated from rule outputs.';

function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10000) / 10000;
}

function emptyEvaluationReport(thresholdScore: number, reason: string): EvaluationReport {
  return {
    available: false,
    reasonIfUnavailable: reason,
    thresholdScore,
    tp: 0,
    fp: 0,
    tn: 0,
    fn: 0,
    precision: 0,
    recall: 0,
    f1: 0,
    fpr: 0,
    prAuc: 0,
    recallAtTop1Pct: 0,
    recallAtTop5Pct: 0,
    prCurve: [],
    perRulePrecision: [],
    btlSampleTxIdxs: [],
  };
}

/**
 * Honest independent ground-truth evaluation.
 * This is the ONLY module in the engine permitted to read `tx.label`.
 */
export function evaluatePredictions(
  transactions: readonly ScoredTransaction[],
  quality: DataQualityReport,
  thresholds: TierThresholds,
  seed: number
): EvaluationReport {
  const thresholdScore = thresholds.high;

  if (!quality.hasGroundTruthLabels) {
    return emptyEvaluationReport(thresholdScore, NO_LABELS_REASON);
  }

  const labeled: ScoredTransaction[] = [];
  for (let i = 0; i < transactions.length; i++) {
    if (transactions[i].tx.label !== null) {
      labeled.push(transactions[i]);
    }
  }

  if (labeled.length === 0) {
    return emptyEvaluationReport(thresholdScore, NO_LABELS_REASON);
  }

  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let totalPositives = 0;

  const ruleStats = new Map<
    RuleId,
    { code: string; name: string; hits: number; truePositives: number }
  >();

  for (let i = 0; i < labeled.length; i++) {
    const st = labeled[i];
    const actual = st.tx.label === 1;
    const predicted = st.score >= thresholdScore || hasSanctionsRuleHit(st.hits);

    if (actual) totalPositives++;
    if (predicted && actual) tp++;
    else if (predicted && !actual) fp++;
    else if (!predicted && actual) fn++;
    else tn++;

    for (let h = 0; h < st.hits.length; h++) {
      const hit = st.hits[h];
      let stat = ruleStats.get(hit.ruleId);
      if (!stat) {
        stat = { code: hit.code, name: hit.name, hits: 0, truePositives: 0 };
        ruleStats.set(hit.ruleId, stat);
      }
      stat.hits++;
      if (actual) stat.truePositives++;
    }
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const fpr = fp + tn > 0 ? fp / (fp + tn) : 0;

  // 25-point Precision-Recall curve at thresholds 0, 4, 8, ..., 96
  const prCurve: EvaluationPoint[] = [];
  for (let k = 0; k < 25; k++) {
    const thr = k * 4;
    let cTp = 0;
    let cFp = 0;
    for (let i = 0; i < labeled.length; i++) {
      const st = labeled[i];
      if (st.score >= thr) {
        if (st.tx.label === 1) cTp++;
        else cFp++;
      }
    }
    const cAlerts = cTp + cFp;
    const cPrec = cAlerts > 0 ? cTp / cAlerts : 1;
    const cRec = totalPositives > 0 ? cTp / totalPositives : 0;
    prCurve.push({
      threshold: thr,
      precision: round4(cPrec),
      recall: round4(cRec),
      alertRate: round4(cAlerts / labeled.length),
    });
  }

  // Trapezoidal PR-AUC integrating Precision over Recall ascending
  const sortedByRecall = [...prCurve].sort(
    (a, b) => a.recall - b.recall || b.precision - a.precision
  );
  let prAuc = 0;
  if (totalPositives > 0 && sortedByRecall.length > 0) {
    // Anchor from recall = 0 at the precision achieved at the lowest positive recall point
    let prevR = 0;
    let prevP = sortedByRecall[0].precision;
    for (let i = 0; i < sortedByRecall.length; i++) {
      const pt = sortedByRecall[i];
      if (pt.recall > prevR) {
        prAuc += (pt.recall - prevR) * ((prevP + pt.precision) / 2);
        prevR = pt.recall;
        prevP = pt.precision;
      } else if (pt.precision > prevP) {
        prevP = pt.precision;
      }
    }
  }

  // Recall@Top-1% and Recall@Top-5%
  const rankedDesc = [...labeled].sort(
    (a, b) =>
      b.score - a.score ||
      b.tx.effectiveUsd - a.tx.effectiveUsd ||
      a.tx.idx - b.tx.idx
  );
  const k1 = Math.max(1, Math.ceil(labeled.length * 0.01));
  const k5 = Math.max(1, Math.ceil(labeled.length * 0.05));
  let posTop1 = 0;
  let posTop5 = 0;
  for (let i = 0; i < Math.min(k5, rankedDesc.length); i++) {
    if (rankedDesc[i].tx.label === 1) {
      posTop5++;
      if (i < k1) posTop1++;
    }
  }
  const recallAtTop1Pct = totalPositives > 0 ? posTop1 / totalPositives : 0;
  const recallAtTop5Pct = totalPositives > 0 ? posTop5 / totalPositives : 0;

  const perRulePrecision: PerRulePrecision[] = Array.from(ruleStats.entries())
    .map(([ruleId, stat]) => ({
      ruleId,
      code: stat.code,
      name: stat.name,
      hits: stat.hits,
      truePositives: stat.truePositives,
      precision: stat.hits > 0 ? round4(stat.truePositives / stat.hits) : 0,
    }))
    .sort((a, b) => a.code.localeCompare(b.code));

  // Deterministic seeded Below-The-Line (BTL) compliance sample: up to 50 txs in [medium - 15, high)
  const btlLow = thresholds.medium - 15;
  const btlHigh = thresholds.high;
  const btlCandidates: number[] = [];
  for (let i = 0; i < transactions.length; i++) {
    const st = transactions[i];
    if (st.score >= btlLow && st.score < btlHigh) {
      btlCandidates.push(st.tx.idx);
    }
  }
  const btlSampleTxIdxs = seededShuffle(createSeededRng(seed), btlCandidates)
    .slice(0, 50)
    .sort((a, b) => a - b);

  return {
    available: true,
    thresholdScore,
    tp,
    fp,
    tn,
    fn,
    precision: round4(precision),
    recall: round4(recall),
    f1: round4(f1),
    fpr: round4(fpr),
    prAuc: round4(Math.min(1, Math.max(0, prAuc))),
    recallAtTop1Pct: round4(recallAtTop1Pct),
    recallAtTop5Pct: round4(recallAtTop5Pct),
    prCurve,
    perRulePrecision,
    btlSampleTxIdxs,
  };
}
