import type { EngineConfig, EntityGraphFeatures } from '../types.ts';
import { createSeededRng } from '../prng.ts';

const EULER_MASCHERONI = 0.5772156649015329;
const NUM_TREES = 100;
const MAX_SUBSAMPLE = 256;
const MIN_ENTITIES_FOR_FLAGGING = 20;

interface IsolationNode {
  isLeaf: boolean;
  size: number;
  featureIdx: number;
  splitValue: number;
  left: IsolationNode | null;
  right: IsolationNode | null;
}

export interface IsolationForestResult {
  scores: Float64Array;
  flagged: Uint8Array;
  ifWeights: Float64Array;
  thresholdScore: number;
  sampleSize: number;
  eligibleCount: number;
}

function harmonic(n: number): number {
  if (n <= 1) return n === 1 ? 1 : 0;
  return Math.log(n) + EULER_MASCHERONI;
}

/**
 * Standard Isolation Forest average path length normalization c(n)
 * (Liu, Ting & Zhou 2008).
 */
export function averagePathLength(n: number): number {
  if (n <= 1) return 0;
  if (n === 2) return 1;
  return 2 * harmonic(n - 1) - (2 * (n - 1)) / n;
}

function buildFeatureVector(f: EntityGraphFeatures, totalEntities: number): number[] {
  const safe = (v: number) => (Number.isFinite(v) ? v : 0);
  return [
    Math.log1p(Math.max(0, safe(f.inCount))),
    Math.log1p(Math.max(0, safe(f.outCount))),
    Math.log1p(Math.max(0, safe(f.totalInUsd))),
    Math.log1p(Math.max(0, safe(f.totalOutUsd))),
    Math.log1p(Math.max(0, safe(f.uniqueSenders))),
    Math.log1p(Math.max(0, safe(f.uniqueReceivers))),
    Math.log1p(Math.max(0, safe(f.inOutRatio))),
    Math.max(0, safe(f.amountEntropy)),
    Math.max(0, safe(f.interArrivalCv)),
    Math.log1p(Math.max(0, safe(f.pageRank) * Math.max(1, totalEntities))),
  ];
}

function buildTree(
  matrix: readonly (readonly number[])[],
  indices: number[],
  depth: number,
  maxDepth: number,
  numFeatures: number,
  rng: () => number
): IsolationNode {
  if (depth >= maxDepth || indices.length <= 1) {
    return {
      isLeaf: true,
      size: indices.length,
      featureIdx: -1,
      splitValue: 0,
      left: null,
      right: null,
    };
  }

  // Pick a random feature that actually varies across the current subset
  const startFeature = Math.floor(rng() * numFeatures);
  let chosenFeature = -1;
  let chosenMin = 0;
  let chosenMax = 0;

  for (let attempt = 0; attempt < numFeatures; attempt++) {
    const fIdx = (startFeature + attempt) % numFeatures;
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < indices.length; i++) {
      const val = matrix[indices[i]][fIdx];
      if (val < minVal) minVal = val;
      if (val > maxVal) maxVal = val;
    }
    if (maxVal > minVal + 1e-12) {
      chosenFeature = fIdx;
      chosenMin = minVal;
      chosenMax = maxVal;
      break;
    }
  }

  if (chosenFeature === -1) {
    return {
      isLeaf: true,
      size: indices.length,
      featureIdx: -1,
      splitValue: 0,
      left: null,
      right: null,
    };
  }

  const splitValue = chosenMin + rng() * (chosenMax - chosenMin);
  const leftIndices: number[] = [];
  const rightIndices: number[] = [];
  for (let i = 0; i < indices.length; i++) {
    const rowIdx = indices[i];
    if (matrix[rowIdx][chosenFeature] < splitValue) {
      leftIndices.push(rowIdx);
    } else {
      rightIndices.push(rowIdx);
    }
  }

  if (leftIndices.length === 0 || rightIndices.length === 0) {
    return {
      isLeaf: true,
      size: indices.length,
      featureIdx: -1,
      splitValue: 0,
      left: null,
      right: null,
    };
  }

  return {
    isLeaf: false,
    size: indices.length,
    featureIdx: chosenFeature,
    splitValue,
    left: buildTree(matrix, leftIndices, depth + 1, maxDepth, numFeatures, rng),
    right: buildTree(matrix, rightIndices, depth + 1, maxDepth, numFeatures, rng),
  };
}

function pathLength(node: IsolationNode, row: readonly number[], depth: number): number {
  let curr: IsolationNode | null = node;
  let d = depth;
  while (curr !== null) {
    if (curr.isLeaf) {
      return d + averagePathLength(curr.size);
    }
    curr = row[curr.featureIdx] < curr.splitValue ? curr.left : curr.right;
    d++;
  }
  return d;
}

function sampleWithoutReplacement(n: number, k: number, rng: () => number): number[] {
  const pool = new Array<number>(n);
  for (let i = 0; i < n; i++) pool[i] = i;
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rng() * (n - i));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  return pool.slice(0, k);
}

/**
 * Deterministic, zero-dependency Isolation Forest over non-synthetic entity graph features.
 * Mutates `entityFeatures[e].isolationScore` in place with the exact computed anomaly score.
 */
export function runIsolationForest(
  entityFeatures: EntityGraphFeatures[],
  config: EngineConfig
): IsolationForestResult {
  const totalEntities = entityFeatures.length;
  const scores = new Float64Array(totalEntities);
  const flagged = new Uint8Array(totalEntities);
  const ifWeights = new Float64Array(totalEntities);

  const eligibleEntityIds: number[] = [];
  for (let e = 0; e < totalEntities; e++) {
    if (!entityFeatures[e].isSyntheticAnon) {
      eligibleEntityIds.push(e);
    }
  }

  const eligibleCount = eligibleEntityIds.length;
  if (eligibleCount < 2) {
    return {
      scores,
      flagged,
      ifWeights,
      thresholdScore: 1,
      sampleSize: eligibleCount,
      eligibleCount,
    };
  }

  const psi = Math.min(MAX_SUBSAMPLE, eligibleCount);
  const cPsi = averagePathLength(psi);
  const maxDepth = Math.ceil(Math.log2(Math.max(2, psi)));
  const rng = createSeededRng(config.seed);

  const matrix: number[][] = eligibleEntityIds.map((eid) =>
    buildFeatureVector(entityFeatures[eid], totalEntities)
  );
  const numFeatures = matrix[0].length;

  const trees: IsolationNode[] = new Array(NUM_TREES);
  for (let t = 0; t < NUM_TREES; t++) {
    const sample = sampleWithoutReplacement(eligibleCount, psi, rng);
    trees[t] = buildTree(matrix, sample, 0, maxDepth, numFeatures, rng);
  }

  const eligibleScores = new Float64Array(eligibleCount);
  let maxScore = 0;
  for (let i = 0; i < eligibleCount; i++) {
    const row = matrix[i];
    let sumH = 0;
    for (let t = 0; t < NUM_TREES; t++) {
      sumH += pathLength(trees[t], row, 0);
    }
    const avgH = sumH / NUM_TREES;
    const score = cPsi > 0 ? Math.pow(2, -avgH / cPsi) : 0.5;
    const roundedScore = Number(Math.min(1, Math.max(0, score)).toFixed(4));
    const eid = eligibleEntityIds[i];
    scores[eid] = roundedScore;
    entityFeatures[eid].isolationScore = roundedScore;
    eligibleScores[i] = roundedScore;
    if (roundedScore > maxScore) maxScore = roundedScore;
  }

  const sorted = Array.from(eligibleScores).sort((a, b) => a - b);
  const qIdx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor(config.isolationForestQuantile * (sorted.length - 1)))
  );
  const thresholdScore = sorted[qIdx];

  if (
    config.enableIsolationForest &&
    eligibleCount >= MIN_ENTITIES_FOR_FLAGGING &&
    config.isolationForestWeightCap > 0
  ) {
    const denom = Math.max(0.05, maxScore - thresholdScore);
    for (let i = 0; i < eligibleCount; i++) {
      const eid = eligibleEntityIds[i];
      const s = scores[eid];
      if (s >= thresholdScore && s > 0.5) {
        flagged[eid] = 1;
        const normalizedExcess = Math.min(1, Math.max(0.1, (s - thresholdScore) / denom));
        ifWeights[eid] = Math.min(
          config.isolationForestWeightCap,
          Number((config.isolationForestWeightCap * normalizedExcess).toFixed(4))
        );
      }
    }
  }

  return {
    scores,
    flagged,
    ifWeights,
    thresholdScore,
    sampleSize: psi,
    eligibleCount,
  };
}
