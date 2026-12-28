import type {
  AnalysisResult,
  EgoGraphData,
  EgoGraphEdge,
  EgoGraphNode,
  EntityAlert,
  RiskTier,
} from '../types.ts';
import { severityRank } from '../rules/registry.ts';
import { round2 } from '../score/noisyOr.ts';

function shortLabel(address: string): string {
  if (address.length <= 14) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Extracts a 1- or 2-hop ego-network around `focalAddress`, aggregating
 * parallel directed edges between the same `(source, target)` pair and capping
 * at `maxNodes` (prioritizing highest-risk, highest-volume neighbors).
 */
export function buildEgoGraph(
  result: AnalysisResult,
  focalAddress: string,
  hops: 1 | 2 = 1,
  maxNodes = 60
): EgoGraphData {
  const cap = Math.max(1, maxNodes);
  const queryLower = focalAddress.trim().toLowerCase();

  const entityMap = new Map<string, EntityAlert>();
  const entityLowerToCanonical = new Map<string, string>();
  for (let i = 0; i < result.entityAlerts.length; i++) {
    const e = result.entityAlerts[i];
    entityMap.set(e.address, e);
    entityLowerToCanonical.set(e.address.toLowerCase(), e.address);
  }

  // Build undirected neighbor lookup and check canonical focal address
  let resolvedFocal = entityLowerToCanonical.get(queryLower) ?? focalAddress.trim();
  const undirected = new Map<string, Set<string>>();
  const volumeByAddr = new Map<string, number>();

  for (let i = 0; i < result.transactions.length; i++) {
    const tx = result.transactions[i].tx;
    if (resolvedFocal === focalAddress.trim()) {
      if (tx.from.toLowerCase() === queryLower) resolvedFocal = tx.from;
      else if (tx.to.toLowerCase() === queryLower) resolvedFocal = tx.to;
    }

    let uSet = undirected.get(tx.from);
    if (!uSet) {
      uSet = new Set<string>();
      undirected.set(tx.from, uSet);
    }
    uSet.add(tx.to);

    let vSet = undirected.get(tx.to);
    if (!vSet) {
      vSet = new Set<string>();
      undirected.set(tx.to, vSet);
    }
    vSet.add(tx.from);

    volumeByAddr.set(tx.from, (volumeByAddr.get(tx.from) ?? 0) + tx.effectiveUsd);
    if (tx.to !== tx.from) {
      volumeByAddr.set(tx.to, (volumeByAddr.get(tx.to) ?? 0) + tx.effectiveUsd);
    }
  }

  if (!undirected.has(resolvedFocal) && !entityMap.has(resolvedFocal)) {
    return {
      focalAddress: resolvedFocal,
      nodes: [],
      edges: [],
    };
  }

  // BFS computing shortest hop distance up to `hops`
  const hopByAddr = new Map<string, number>([[resolvedFocal, 0]]);
  const queue: string[] = [resolvedFocal];
  let qHead = 0;
  while (qHead < queue.length) {
    const curr = queue[qHead++];
    const currHop = hopByAddr.get(curr)!;
    if (currHop >= hops) continue;
    const neighbors = undirected.get(curr);
    if (!neighbors) continue;
    for (const nb of neighbors) {
      if (!hopByAddr.has(nb)) {
        hopByAddr.set(nb, currHop + 1);
        queue.push(nb);
      }
    }
  }

  const getScore = (addr: string) => entityMap.get(addr)?.score ?? 0;
  const getVol = (addr: string) =>
    entityMap.get(addr)?.totalVolumeUsd ?? round2(volumeByAddr.get(addr) ?? 0);

  // Sort candidates: focal first, then lower hop, higher risk score, higher volume
  const sortedAddrs = Array.from(hopByAddr.keys()).sort((a, b) => {
    if (a === resolvedFocal) return -1;
    if (b === resolvedFocal) return 1;
    const hopDiff = hopByAddr.get(a)! - hopByAddr.get(b)!;
    if (hopDiff !== 0) return hopDiff;
    const scoreDiff = getScore(b) - getScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    const volDiff = getVol(b) - getVol(a);
    if (volDiff !== 0) return volDiff;
    return a.localeCompare(b);
  });

  const keptAddrs = new Set(sortedAddrs.slice(0, cap));

  const nodes: EgoGraphNode[] = [];
  for (const addr of keptAddrs) {
    const alert = entityMap.get(addr);
    nodes.push({
      id: addr,
      label: shortLabel(addr),
      score: alert?.score ?? 0,
      riskLevel: alert?.riskLevel ?? 'LOW',
      isFocal: addr === resolvedFocal,
      isSanctioned: alert?.isSanctionedHit ?? false,
      totalVolumeUsd: getVol(addr),
      hop: hopByAddr.get(addr) ?? 0,
    });
  }

  // Aggregate directed parallel edges between kept nodes
  interface EdgeAgg {
    source: string;
    target: string;
    totalUsd: number;
    txCount: number;
    maxScore: number;
    riskLevel: RiskTier;
    channels: Set<string>;
  }
  const edgeMap = new Map<string, EdgeAgg>();

  for (let i = 0; i < result.transactions.length; i++) {
    const st = result.transactions[i];
    const src = st.tx.from;
    const dst = st.tx.to;
    if (!keptAddrs.has(src) || !keptAddrs.has(dst)) continue;
    const key = `${src}->${dst}`;
    let agg = edgeMap.get(key);
    if (!agg) {
      agg = {
        source: src,
        target: dst,
        totalUsd: 0,
        txCount: 0,
        maxScore: 0,
        riskLevel: 'LOW',
        channels: new Set<string>(),
      };
      edgeMap.set(key, agg);
    }
    agg.totalUsd += st.tx.effectiveUsd;
    agg.txCount++;
    if (st.score > agg.maxScore) agg.maxScore = st.score;
    if (severityRank(st.riskLevel) > severityRank(agg.riskLevel)) {
      agg.riskLevel = st.riskLevel;
    }
    agg.channels.add(st.tx.channel);
  }

  const edges: EgoGraphEdge[] = Array.from(edgeMap.values()).map((agg) => ({
    id: `${agg.source}->${agg.target}`,
    source: agg.source,
    target: agg.target,
    totalUsd: round2(agg.totalUsd),
    txCount: agg.txCount,
    maxScore: agg.maxScore,
    riskLevel: agg.riskLevel,
    channels: Array.from(agg.channels).sort(),
  }));

  edges.sort((a, b) => b.maxScore - a.maxScore || b.totalUsd - a.totalUsd);

  return {
    focalAddress: resolvedFocal,
    nodes,
    edges,
  };
}
