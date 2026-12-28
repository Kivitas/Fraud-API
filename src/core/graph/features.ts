import type { CanonicalTransaction, EntityGraphFeatures } from '../types.ts';
import type { LedgerAdjacencyIndex } from '../contracts.ts';

const AMOUNT_BINS_UPPER = [
  100,
  500,
  1_000,
  5_000,
  10_000,
  25_000,
  50_000,
  100_000,
  500_000,
  Number.POSITIVE_INFINITY,
];

function getAmountBin(usd: number): number {
  const safe = usd >= 0 ? usd : 0;
  for (let i = 0; i < AMOUNT_BINS_UPPER.length; i++) {
    if (safe < AMOUNT_BINS_UPPER[i]) return i;
  }
  return AMOUNT_BINS_UPPER.length - 1;
}

function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10000) / 10000;
}

function computePageRank(
  transactions: readonly CanonicalTransaction[],
  adj: LedgerAdjacencyIndex,
  iterations = 20,
  damping = 0.85
): Float64Array {
  const n = adj.numEntities;
  const rank = new Float64Array(n);
  if (n === 0) return rank;

  const outNeighbors: number[][] = new Array(n);
  const outDegree = new Int32Array(n);

  for (let u = 0; u < n; u++) {
    const outSlice = adj.getOutTxIdxs(u);
    if (outSlice.length === 0) {
      outNeighbors[u] = [];
      continue;
    }
    const seen = new Set<number>();
    const targets: number[] = [];
    for (let i = 0; i < outSlice.length; i++) {
      const v = transactions[outSlice[i]].toId;
      if (v === u) continue;
      if (!seen.has(v)) {
        seen.add(v);
        targets.push(v);
      }
    }
    outNeighbors[u] = targets;
    outDegree[u] = targets.length;
  }

  const invN = 1 / n;
  rank.fill(invN);
  const nextRank = new Float64Array(n);
  const baseTeleport = (1 - damping) * invN;

  for (let iter = 0; iter < iterations; iter++) {
    nextRank.fill(baseTeleport);
    let danglingMass = 0;
    for (let u = 0; u < n; u++) {
      const deg = outDegree[u];
      if (deg === 0) {
        danglingMass += rank[u];
      } else {
        const contrib = (damping * rank[u]) / deg;
        const targets = outNeighbors[u];
        for (let k = 0; k < targets.length; k++) {
          nextRank[targets[k]] += contrib;
        }
      }
    }
    if (danglingMass > 0) {
      const danglingShare = (damping * danglingMass) * invN;
      for (let u = 0; u < n; u++) {
        nextRank[u] += danglingShare;
      }
    }
    rank.set(nextRank);
  }

  return rank;
}

/**
 * Computes behavioural and structural graph features for every entity.
 * Strictly NEVER reads `tx.label`.
 */
export function computeEntityGraphFeatures(
  transactions: readonly CanonicalTransaction[],
  adj: LedgerAdjacencyIndex
): EntityGraphFeatures[] {
  const n = adj.numEntities;
  const pageRank = computePageRank(transactions, adj, 20, 0.85);
  const features: EntityGraphFeatures[] = new Array(n);

  const binCounts = new Int32Array(AMOUNT_BINS_UPPER.length);

  for (let e = 0; e < n; e++) {
    const inSlice = adj.getInTxIdxs(e);
    const outSlice = adj.getOutTxIdxs(e);
    const inCount = inSlice.length;
    const outCount = outSlice.length;

    let totalInUsd = 0;
    let totalOutUsd = 0;
    let firstSeenMs = Number.POSITIVE_INFINITY;
    let lastSeenMs = Number.NEGATIVE_INFINITY;

    const uniqueSendersSet = new Set<number>();
    const uniqueReceiversSet = new Set<number>();
    binCounts.fill(0);

    let binTotal = 0;

    for (let i = 0; i < inSlice.length; i++) {
      const tx = transactions[inSlice[i]];
      totalInUsd += tx.effectiveUsd;
      uniqueSendersSet.add(tx.fromId);
      if (tx.ts < firstSeenMs) firstSeenMs = tx.ts;
      if (tx.ts > lastSeenMs) lastSeenMs = tx.ts;
      binCounts[getAmountBin(tx.effectiveUsd)]++;
      binTotal++;
    }

    for (let i = 0; i < outSlice.length; i++) {
      const tx = transactions[outSlice[i]];
      totalOutUsd += tx.effectiveUsd;
      uniqueReceiversSet.add(tx.toId);
      if (tx.ts < firstSeenMs) firstSeenMs = tx.ts;
      if (tx.ts > lastSeenMs) lastSeenMs = tx.ts;
      binCounts[getAmountBin(tx.effectiveUsd)]++;
      binTotal++;
    }

    // Shannon entropy over binned USD amounts (base 2)
    let amountEntropy = 0;
    if (binTotal > 1) {
      for (let b = 0; b < binCounts.length; b++) {
        const c = binCounts[b];
        if (c > 0) {
          const p = c / binTotal;
          amountEntropy -= p * Math.log2(p);
        }
      }
    }

    // Inter-arrival CV merging sorted inSlice and outSlice without duplicating self-transfers
    let interArrivalCv = 0;
    const mergedTs: number[] = [];
    let pIn = 0;
    let pOut = 0;
    while (pIn < inCount || pOut < outCount) {
      let nextIdx: number;
      if (pIn < inCount && pOut < outCount) {
        const iIdx = inSlice[pIn];
        const oIdx = outSlice[pOut];
        if (iIdx === oIdx) {
          nextIdx = iIdx;
          pIn++;
          pOut++;
        } else if (iIdx < oIdx) {
          nextIdx = iIdx;
          pIn++;
        } else {
          nextIdx = oIdx;
          pOut++;
        }
      } else if (pIn < inCount) {
        nextIdx = inSlice[pIn++];
      } else {
        nextIdx = outSlice[pOut++];
      }
      mergedTs.push(transactions[nextIdx].ts);
    }

    if (mergedTs.length >= 3) {
      const gapsCount = mergedTs.length - 1;
      let sum = 0;
      for (let i = 1; i < mergedTs.length; i++) {
        sum += Math.max(0, mergedTs[i] - mergedTs[i - 1]);
      }
      const mean = sum / gapsCount;
      if (mean > 0) {
        let sqDiffSum = 0;
        for (let i = 1; i < mergedTs.length; i++) {
          const gap = Math.max(0, mergedTs[i] - mergedTs[i - 1]);
          const diff = gap - mean;
          sqDiffSum += diff * diff;
        }
        const std = Math.sqrt(sqDiffSum / gapsCount);
        interArrivalCv = std / mean;
      }
    }

    const inOutRatio =
      totalOutUsd > 0
        ? Math.min(100, totalInUsd / totalOutUsd)
        : totalInUsd > 0
          ? 100
          : 0;

    features[e] = {
      entityId: e,
      address: adj.entityAddresses[e],
      isSyntheticAnon: adj.isSyntheticEntity[e] === 1,
      inCount,
      outCount,
      totalInUsd: Math.round(totalInUsd * 100) / 100,
      totalOutUsd: Math.round(totalOutUsd * 100) / 100,
      uniqueSenders: uniqueSendersSet.size,
      uniqueReceivers: uniqueReceiversSet.size,
      inOutRatio: round4(inOutRatio),
      amountEntropy: round4(amountEntropy),
      interArrivalCv: round4(interArrivalCv),
      pageRank: Number(pageRank[e].toFixed(6)),
      firstSeenMs: Number.isFinite(firstSeenMs) ? firstSeenMs : 0,
      lastSeenMs: Number.isFinite(lastSeenMs) ? lastSeenMs : 0,
      isolationScore: 0,
    };
  }

  return features;
}
