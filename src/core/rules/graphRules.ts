import { lookupBridge } from '../dataLayer.ts';
import type { RuleExecutionContext } from './registry.ts';
import {
  DAY_MS,
  HOUR_MS,
  buildSupportingRefs,
  formatPct,
  formatUsd,
  getNumericParam,
  makeRuleHit,
} from './registry.ts';

interface CausalOutEdge {
  txIdx: number;
  toId: number;
  ts: number;
  usd: number;
}

class CausalEdgeList {
  edges: CausalOutEdge[] = [];
  head = 0;

  prune(cutoffTs: number): void {
    while (this.head < this.edges.length && this.edges[this.head].ts < cutoffTs) {
      this.head++;
    }
    if (this.head > 128 && this.head * 2 >= this.edges.length) {
      this.edges = this.edges.slice(this.head);
      this.head = 0;
    }
  }

  push(edge: CausalOutEdge): void {
    this.edges.push(edge);
  }

  hasActive(cutoffTs: number): boolean {
    this.prune(cutoffTs);
    return this.head < this.edges.length;
  }
}

interface BridgeReceipt {
  txIdx: number;
  ts: number;
  usd: number;
  platform: string;
}

interface PeelHopLink {
  txIdx: number;
  fromId: number;
  toId: number;
  ts: number;
  usd: number;
  edgeCount: number;
  chainStartTs: number;
  chainTxIdxs: number[];
  visitedNodes: number[];
}

interface CompanionPeel {
  txIdx: number;
  ts: number;
  usd: number;
}

/**
 * Causal Graph & Virtual-Asset Layering Rules (strictly look-back only):
 * - R12_ROUND_TRIP (bounded DFS time-respecting directed cycles len 2..5 within 7d)
 * - R13_CHAIN_HOP (bridge/swap in >= $15k, bridge/swap >= 75% out within 24h)
 * - R14_PEEL_CHAIN (>= 4 consecutive hops within 72h, forwarding 85%..99% per hop within 24h)
 */
export function runGraphRules(ctx: RuleExecutionContext): void {
  const { transactions, adj, rulesById, addHit, truncationWarnings } = ctx;

  const r12 = rulesById.get('R12_ROUND_TRIP');
  const r13 = rulesById.get('R13_CHAIN_HOP');
  const r14 = rulesById.get('R14_PEEL_CHAIN');

  const r12Enabled = r12?.enabled === true;
  const r13Enabled = r13?.enabled === true;
  const r14Enabled = r14?.enabled === true;

  // R12 params
  const r12WindowMs = r12 ? getNumericParam(r12, 'windowDays', 7) * DAY_MS : 7 * DAY_MS;
  const r12MinCycleLen = r12 ? Math.max(2, Math.round(getNumericParam(r12, 'minCycleLen', 2))) : 2;
  const r12MaxCycleLen = r12 ? Math.max(r12MinCycleLen, Math.round(getNumericParam(r12, 'maxCycleLen', 5))) : 5;
  const r12MinReturnRatio = r12 ? getNumericParam(r12, 'minReturnRatio', 0.7) : 0.7;
  const r12MinCycleUsd = r12 ? getNumericParam(r12, 'minCycleUsd', 5000) : 5000;
  const r12MaxVisits = r12
    ? Math.max(25, Math.round(getNumericParam(r12, 'maxVisitsPerEdge', 250)))
    : 250;

  // R13 params
  const r13WindowMs = r13 ? getNumericParam(r13, 'windowHours', 24) * HOUR_MS : 24 * HOUR_MS;
  const r13MinInUsd = r13 ? getNumericParam(r13, 'minBridgeInUsd', 15000) : 15000;
  const r13MinForwardRatio = r13 ? getNumericParam(r13, 'minForwardRatio', 0.75) : 0.75;

  // R14 params
  const r14WindowMs = r14 ? getNumericParam(r14, 'windowHours', 72) * HOUR_MS : 72 * HOUR_MS;
  const r14HopMaxMs = r14 ? getNumericParam(r14, 'hopMaxHours', 24) * HOUR_MS : 24 * HOUR_MS;
  const r14MinHops = r14 ? Math.max(3, Math.round(getNumericParam(r14, 'minHops', 4))) : 4;
  const r14MinAmountUsd = r14 ? getNumericParam(r14, 'minAmountUsd', 10000) : 10000;
  const r14MinForwardRatio = r14 ? getNumericParam(r14, 'minForwardRatio', 0.85) : 0.85;
  const r14MaxForwardRatio = r14 ? getNumericParam(r14, 'maxForwardRatio', 0.99) : 0.99;

  // R12 state
  const recentOut = new Map<number, CausalEdgeList>();
  const lastInTs = new Map<number, number>();
  let r12BudgetExceededCount = 0;

  // R13 state
  const recentBridgeIn = new Map<number, BridgeReceipt[]>();

  // R14 state
  const peelInLinksByEntity = new Map<number, PeelHopLink[]>();
  const recentSmallOutsByEntity = new Map<number, CompanionPeel[]>();

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    const fromSyn = adj.isSyntheticEntity[tx.fromId] === 1;
    const toSyn = adj.isSyntheticEntity[tx.toId] === 1;
    const usd = tx.effectiveUsd;

    // ------------------------------------------------------------------
    // R12: Causal Directed Round-Trip Cycle (length 2..5 within 7d)
    // ------------------------------------------------------------------
    if (r12Enabled && r12 && !fromSyn && !toSyn && tx.fromId !== tx.toId) {
      const cutoffTs = tx.ts - r12WindowMs;
      const u = tx.fromId;
      const v = tx.toId;

      if (usd >= r12MinCycleUsd) {
        const uLastIn = lastInTs.get(u);
        const vOutList = recentOut.get(v);
        if (uLastIn !== undefined && uLastIn >= cutoffTs && vOutList && vOutList.hasActive(cutoffTs)) {
          // Bounded iterative DFS searching for path v -> ... -> u with 1..maxCycleLen-1 edges
          const maxPriorEdges = r12MaxCycleLen - 1;
          const minPriorEdges = Math.max(1, r12MinCycleLen - 1);
          const maxInitialLegUsd = usd / r12MinReturnRatio;

          interface SearchFrame {
            node: number;
            edgeIdxPos: number;
            minTs: number;
            minIdx: number;
            depth: number;
            firstLegUsd: number;
            minLegUsd: number;
            pathTxIdxs: number[];
            pathNodes: number[];
          }

          let visits = 0;
          let budgetHit = false;
          let found: {
            cycleTxIdxs: number[];
            cycleNodes: number[];
            initialLegUsd: number;
            bottleneckUsd: number;
            startTs: number;
          } | null = null;

          // Seed stack with outgoing edges from v (newest-first tends to locate tight wash cycles faster)
          const initialEdges = vOutList.edges;
          for (let k = initialEdges.length - 1; k >= vOutList.head && !found; k--) {
            const e1 = initialEdges[k];
            if (e1.ts < cutoffTs) break;
            if (e1.usd < r12MinCycleUsd || e1.usd > maxInitialLegUsd) continue;

            visits++;
            if (visits > r12MaxVisits) {
              budgetHit = true;
              break;
            }

            if (e1.toId === u) {
              if (1 >= minPriorEdges) {
                found = {
                  cycleTxIdxs: [e1.txIdx, tx.idx],
                  cycleNodes: [v, u, v],
                  initialLegUsd: e1.usd,
                  bottleneckUsd: Math.min(e1.usd, usd),
                  startTs: e1.ts,
                };
                break;
              }
              continue;
            }

            if (maxPriorEdges <= 1) continue;

            const minRequiredLegUsd = Math.max(r12MinCycleUsd, r12MinReturnRatio * e1.usd);
            const stack: SearchFrame[] = [
              {
                node: e1.toId,
                edgeIdxPos: -1,
                minTs: e1.ts,
                minIdx: e1.txIdx,
                depth: 1,
                firstLegUsd: e1.usd,
                minLegUsd: Math.min(e1.usd, usd),
                pathTxIdxs: [e1.txIdx],
                pathNodes: [v, e1.toId],
              },
            ];

            while (stack.length > 0 && !found) {
              const frame = stack[stack.length - 1];
              const list = recentOut.get(frame.node);
              if (!list) {
                stack.pop();
                continue;
              }
              if (frame.edgeIdxPos === -1) {
                list.prune(cutoffTs);
                frame.edgeIdxPos = list.edges.length - 1;
              }

              let pushedChild = false;
              while (frame.edgeIdxPos >= list.head) {
                const nextEdge = list.edges[frame.edgeIdxPos--];
                if (nextEdge.ts < frame.minTs) break;
                if (nextEdge.txIdx <= frame.minIdx) continue;
                if (nextEdge.usd < minRequiredLegUsd) continue;

                visits++;
                if (visits > r12MaxVisits) {
                  budgetHit = true;
                  stack.length = 0;
                  break;
                }

                const nextDepth = frame.depth + 1;
                if (nextEdge.toId === u) {
                  if (nextDepth >= minPriorEdges && nextDepth <= maxPriorEdges) {
                    found = {
                      cycleTxIdxs: [...frame.pathTxIdxs, nextEdge.txIdx, tx.idx],
                      cycleNodes: [...frame.pathNodes, u, v],
                      initialLegUsd: frame.firstLegUsd,
                      bottleneckUsd: Math.min(frame.minLegUsd, nextEdge.usd),
                      startTs: transactions[frame.pathTxIdxs[0]].ts,
                    };
                    stack.length = 0;
                    break;
                  }
                  continue;
                }

                if (nextDepth < maxPriorEdges && !frame.pathNodes.includes(nextEdge.toId)) {
                  stack.push({
                    node: nextEdge.toId,
                    edgeIdxPos: -1,
                    minTs: nextEdge.ts,
                    minIdx: nextEdge.txIdx,
                    depth: nextDepth,
                    firstLegUsd: frame.firstLegUsd,
                    minLegUsd: Math.min(frame.minLegUsd, nextEdge.usd),
                    pathTxIdxs: [...frame.pathTxIdxs, nextEdge.txIdx],
                    pathNodes: [...frame.pathNodes, nextEdge.toId],
                  });
                  pushedChild = true;
                  break;
                }
              }

              if (!pushedChild && !found && !budgetHit && stack.length > 0 && stack[stack.length - 1] === frame) {
                stack.pop();
              }
            }
          }

          if (budgetHit) r12BudgetExceededCount++;

          if (found) {
            const cycleLen = found.cycleTxIdxs.length;
            const returnRatio = found.initialLegUsd > 0 ? found.bottleneckUsd / found.initialLegUsd : 0;
            const refs = buildSupportingRefs(transactions, found.cycleTxIdxs);
            const nodeAddrs = found.cycleNodes.map((nid) => adj.entityAddresses[nid]);
            const hoursSpan = (tx.ts - found.startTs) / HOUR_MS;
            addHit(
              tx.idx,
              makeRuleHit(r12, {
                narrative: `${cycleLen}-hop round-trip wash cycle (${nodeAddrs.join(' -> ')}) completed in ${hoursSpan.toFixed(1)}h with bottleneck ${formatUsd(found.bottleneckUsd)} (${formatPct(returnRatio)} of initial ${formatUsd(found.initialLegUsd)} leg).`,
                supportingTxIdxs: refs.supportingTxIdxs,
                supportingTxIds: refs.supportingTxIds,
                involvedEntities: nodeAddrs,
                windowStartMs: found.startTs,
                windowEndMs: tx.ts,
                metrics: {
                  cycleLength: cycleLen,
                  initialLegUsd: Math.round(found.initialLegUsd * 100) / 100,
                  returnedUsd: Math.round(usd * 100) / 100,
                  bottleneckUsd: Math.round(found.bottleneckUsd * 100) / 100,
                  returnRatio: Number(returnRatio.toFixed(4)),
                  hoursSpan: Number(hoursSpan.toFixed(2)),
                },
              })
            );
          }
        }
      }

      // Append current edge strictly AFTER cycle check (zero self/future leakage)
      if (usd >= r12MinCycleUsd * r12MinReturnRatio) {
        let list = recentOut.get(u);
        if (!list) {
          list = new CausalEdgeList();
          recentOut.set(u, list);
        }
        list.prune(cutoffTs);
        list.push({ txIdx: tx.idx, toId: v, ts: tx.ts, usd });
        lastInTs.set(v, tx.ts);
      }
    }

    // ------------------------------------------------------------------
    // R13: Cross-Chain Bridge Hop (bridge in >= $15k -> bridge/swap >= 75% out in 24h)
    // ------------------------------------------------------------------
    if (r13Enabled && r13) {
      const fromBridgeAddr = lookupBridge(tx.from);
      const toBridgeAddr = lookupBridge(tx.to);
      const platformBridge = tx.platform ? lookupBridge('', tx.platform) : null;
      const isBridge =
        tx.channel === 'bridge' ||
        fromBridgeAddr !== null ||
        toBridgeAddr !== null ||
        platformBridge !== null;
      const isBridgeOrSwap = isBridge || tx.channel === 'swap';

      if (isBridgeOrSwap && !fromSyn && fromBridgeAddr === null) {
        const receipts = recentBridgeIn.get(tx.fromId);
        if (receipts && receipts.length > 0) {
          const cutoff = tx.ts - r13WindowMs;
          // Prune expired
          let start = 0;
          while (start < receipts.length && receipts[start].ts < cutoff) start++;
          if (start > 0) receipts.splice(0, start);

          // Find most recent qualifying bridge-in matching forward ratio
          let matched: BridgeReceipt | null = null;
          for (let k = receipts.length - 1; k >= 0; k--) {
            const rec = receipts[k];
            if (rec.txIdx >= tx.idx) continue;
            if (rec.usd >= r13MinInUsd && usd >= r13MinForwardRatio * rec.usd) {
              matched = rec;
              break;
            }
          }

          if (matched) {
            const ratio = matched.usd > 0 ? usd / matched.usd : 0;
            const hoursElapsed = (tx.ts - matched.ts) / HOUR_MS;
            const refs = buildSupportingRefs(transactions, [matched.txIdx, tx.idx]);
            const bridgeLabel =
              toBridgeAddr?.name ?? platformBridge?.name ?? (tx.platform || tx.channel);
            addHit(
              tx.idx,
              makeRuleHit(r13, {
                narrative: `Cross-chain hop sequence at ${tx.from}: received ${formatUsd(matched.usd)} via bridge (${matched.platform || 'bridge'}) and forwarded ${formatUsd(usd)} (${formatPct(ratio)}) via ${tx.channel} (${bridgeLabel}) within ${hoursElapsed.toFixed(1)}h.`,
                supportingTxIdxs: refs.supportingTxIdxs,
                supportingTxIds: refs.supportingTxIds,
                involvedEntities: [transactions[matched.txIdx].from, tx.from, tx.to],
                windowStartMs: matched.ts,
                windowEndMs: tx.ts,
                metrics: {
                  bridgeInUsd: Math.round(matched.usd * 100) / 100,
                  forwardOutUsd: Math.round(usd * 100) / 100,
                  forwardRatio: Number(ratio.toFixed(4)),
                  hoursElapsed: Number(hoursElapsed.toFixed(2)),
                  outboundChannel: tx.channel,
                },
              })
            );
          }
        }
      }

      // Record bridge receipt for non-bridge recipient entity
      if (isBridge && !toSyn && toBridgeAddr === null && usd > 0) {
        let list = recentBridgeIn.get(tx.toId);
        if (!list) {
          list = [];
          recentBridgeIn.set(tx.toId, list);
        }
        list.push({
          txIdx: tx.idx,
          ts: tx.ts,
          usd,
          platform: tx.platform || fromBridgeAddr?.name || platformBridge?.name || 'bridge',
        });
      }
    }

    // ------------------------------------------------------------------
    // R14: Causal Crypto Peel Chain (>= 4 consecutive hops within 72h)
    // ------------------------------------------------------------------
    if (r14Enabled && r14 && !fromSyn && !toSyn && tx.fromId !== tx.toId) {
      const hopCutoff = tx.ts - r14HopMaxMs;
      const chainCutoff = tx.ts - r14WindowMs;

      // Track potential smaller companion peels emitted by `tx.fromId`
      let smallOuts = recentSmallOutsByEntity.get(tx.fromId);
      if (smallOuts && smallOuts.length > 0) {
        let s = 0;
        while (s < smallOuts.length && smallOuts[s].ts < hopCutoff) s++;
        if (s > 0) smallOuts.splice(0, s);
      }

      let bestLink: PeelHopLink | null = null;
      const inLinks = peelInLinksByEntity.get(tx.fromId);
      if (inLinks && inLinks.length > 0 && usd >= r14MinAmountUsd * r14MinForwardRatio * 0.8) {
        let s = 0;
        while (s < inLinks.length && inLinks[s].ts < hopCutoff) s++;
        if (s > 0) inLinks.splice(0, s);

        for (let k = inLinks.length - 1; k >= 0; k--) {
          const prev = inLinks[k];
          if (prev.txIdx >= tx.idx) continue;
          if (prev.usd < r14MinAmountUsd) continue;
          if (prev.visitedNodes.includes(tx.toId)) continue;
          if (tx.ts - prev.chainStartTs > r14WindowMs) continue;

          const ratio = usd / prev.usd;
          if (ratio >= r14MinForwardRatio && ratio <= r14MaxForwardRatio) {
            const candidate: PeelHopLink = {
              txIdx: tx.idx,
              fromId: tx.fromId,
              toId: tx.toId,
              ts: tx.ts,
              usd,
              edgeCount: prev.edgeCount + 1,
              chainStartTs: prev.chainStartTs,
              chainTxIdxs: [...prev.chainTxIdxs, tx.idx],
              visitedNodes: [...prev.visitedNodes, tx.toId],
            };
            if (!bestLink || candidate.edgeCount > bestLink.edgeCount) {
              bestLink = candidate;
            }
          }
        }
      }

      if (bestLink && bestLink.edgeCount >= r14MinHops) {
        // Attach any observed smaller companion peel outputs along the window
        const companionPeelIdxs: number[] = [];
        const chainNodeSet = new Set<number>(bestLink.visitedNodes);
        for (const nodeId of chainNodeSet) {
          const peeks = recentSmallOutsByEntity.get(nodeId);
          if (!peeks) continue;
          for (let p = 0; p < peeks.length; p++) {
            const peel = peeks[p];
            if (peel.ts >= bestLink.chainStartTs && peel.ts <= tx.ts && peel.txIdx !== tx.idx) {
              companionPeelIdxs.push(peel.txIdx);
            }
          }
        }
        const refs = buildSupportingRefs(transactions, [
          ...bestLink.chainTxIdxs,
          ...companionPeelIdxs,
        ]);
        const chainAddrs = bestLink.visitedNodes.map((nid) => adj.entityAddresses[nid]);
        const hoursSpan = (tx.ts - bestLink.chainStartTs) / HOUR_MS;
        const firstHopUsd = transactions[bestLink.chainTxIdxs[0]].effectiveUsd;
        const lastRatio =
          bestLink.chainTxIdxs.length >= 2
            ? usd / transactions[bestLink.chainTxIdxs[bestLink.chainTxIdxs.length - 2]].effectiveUsd
            : 0;

        addHit(
          tx.idx,
          makeRuleHit(r14, {
            narrative: `${bestLink.edgeCount}-hop peel chain detected over ${hoursSpan.toFixed(1)}h (${formatUsd(firstHopUsd)} -> ${formatUsd(usd)}, latest forward ratio ${formatPct(lastRatio)}, ${companionPeelIdxs.length} companion peel tx(s)).`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: chainAddrs,
            windowStartMs: bestLink.chainStartTs,
            windowEndMs: tx.ts,
            metrics: {
              hops: bestLink.edgeCount,
              initialAmountUsd: Math.round(firstHopUsd * 100) / 100,
              currentAmountUsd: Math.round(usd * 100) / 100,
              latestForwardRatio: Number(lastRatio.toFixed(4)),
              companionPeels: companionPeelIdxs.length,
              hoursSpan: Number(hoursSpan.toFixed(2)),
            },
          })
        );
      }

      // Register peel link at recipient `tx.toId` for downstream causal extension
      if (usd >= r14MinAmountUsd || (bestLink && bestLink.edgeCount >= 2)) {
        const storedLink: PeelHopLink = bestLink ?? {
          txIdx: tx.idx,
          fromId: tx.fromId,
          toId: tx.toId,
          ts: tx.ts,
          usd,
          edgeCount: 1,
          chainStartTs: tx.ts,
          chainTxIdxs: [tx.idx],
          visitedNodes: [tx.fromId, tx.toId],
        };
        if (storedLink.ts >= chainCutoff) {
          let list = peelInLinksByEntity.get(tx.toId);
          if (!list) {
            list = [];
            peelInLinksByEntity.set(tx.toId, list);
          }
          // Cap per-node peel history to keep dense hub memory bounded
          if (list.length >= 64) list.shift();
          list.push(storedLink);
        }
      }

      // Track potential companion peel transfer from sender (1%..15% scale relative to recent inflows)
      if (usd > 0 && usd < r14MinAmountUsd * 0.5) {
        if (!smallOuts) {
          smallOuts = [];
          recentSmallOutsByEntity.set(tx.fromId, smallOuts);
        }
        if (smallOuts.length >= 64) smallOuts.shift();
        smallOuts.push({ txIdx: tx.idx, ts: tx.ts, usd });
      }
    }
  }

  if (r12BudgetExceededCount > 0) {
    truncationWarnings.push(
      `R12 round-trip cycle search reached the per-edge visit budget (${r12MaxVisits} visits) on ${r12BudgetExceededCount} dense-graph candidate transaction(s); some longer cycles in high-degree hubs may not be reported.`
    );
  }
}
