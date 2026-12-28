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

interface SimpleTimedEntry {
  txIdx: number;
  ts: number;
  usd: number;
  counterpartyId?: number;
}

class SimpleRollingQueue {
  entries: SimpleTimedEntry[] = [];
  head = 0;
  sum = 0;

  push(entry: SimpleTimedEntry, cutoffTs: number): void {
    this.entries.push(entry);
    this.sum += entry.usd;
    this.prune(cutoffTs);
  }

  prune(cutoffTs: number): void {
    while (this.head < this.entries.length && this.entries[this.head].ts < cutoffTs) {
      this.sum -= this.entries[this.head].usd;
      this.head++;
    }
    if (this.head > 64 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
  }

  count(): number {
    return this.entries.length - this.head;
  }

  earliestTs(): number {
    return this.head < this.entries.length ? this.entries[this.head].ts : 0;
  }

  activeIdxs(): number[] {
    const out: number[] = [];
    for (let i = this.head; i < this.entries.length; i++) {
      out.push(this.entries[i].txIdx);
    }
    return out;
  }
}

class FanRollingQueue {
  entries: SimpleTimedEntry[] = [];
  head = 0;
  sum = 0;
  distinctCounts = new Map<number, number>();

  push(entry: SimpleTimedEntry, counterpartyId: number, cutoffTs: number): void {
    this.entries.push(entry);
    this.sum += entry.usd;
    this.distinctCounts.set(
      counterpartyId,
      (this.distinctCounts.get(counterpartyId) ?? 0) + 1
    );
    this.prune(cutoffTs);
  }

  prune(cutoffTs: number): void {
    while (this.head < this.entries.length && this.entries[this.head].ts < cutoffTs) {
      const e = this.entries[this.head++];
      this.sum -= e.usd;
      const cp = e.counterpartyId!;
      const prev = this.distinctCounts.get(cp) ?? 0;
      if (prev <= 1) {
        this.distinctCounts.delete(cp);
      } else {
        this.distinctCounts.set(cp, prev - 1);
      }
    }
    if (this.head > 64 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
  }

  distinctCount(): number {
    return this.distinctCounts.size;
  }

  earliestTs(): number {
    return this.head < this.entries.length ? this.entries[this.head].ts : 0;
  }

  activeIdxs(): number[] {
    const out: number[] = [];
    for (let i = this.head; i < this.entries.length; i++) {
      out.push(this.entries[i].txIdx);
    }
    return out;
  }
}

interface FifoLot {
  txIdx: number;
  ts: number;
  amountUsd: number;
  remainingUsd: number;
  matchedOutUsd: number;
  matchedOutTxIdxs: number[];
}

class FifoLotQueue {
  lots: FifoLot[] = [];
  head = 0;

  prune(cutoffTs: number): void {
    while (this.head < this.lots.length && this.lots[this.head].ts < cutoffTs) {
      this.head++;
    }
    if (this.head > 64 && this.head * 2 >= this.lots.length) {
      this.lots = this.lots.slice(this.head);
      this.head = 0;
    }
  }

  push(lot: FifoLot): void {
    this.lots.push(lot);
  }
}

interface VelocityState {
  outEntries: { txIdx: number; ts: number }[];
  windowHead: number;
  priorCursor: number;
  priorDayCounts: Map<number, number>;
  firstOutTs: number;
}

interface DormancyState {
  lastSeenTs: number;
  dormantGapMs: number;
  reactivationStartTs: number;
  burstTxs: { txIdx: number; ts: number; usd: number }[];
  burstSum: number;
  lastBurstTxIdx: number;
}

interface NewWalletState {
  firstInTxIdx: number;
  firstInTs: number;
  firstInUsd: number;
  eligible: boolean;
  cumOutUsd: number;
  outTxIdxs: number[];
}

function weightedMedian(pairs: { val: number; count: number }[], totalCount: number): number {
  if (totalCount <= 0 || pairs.length === 0) return 0;
  pairs.sort((a, b) => a.val - b.val);
  const lowTarget = Math.floor((totalCount - 1) / 2);
  const highTarget = Math.floor(totalCount / 2);
  let lowVal = 0;
  let highVal = 0;
  let foundLow = false;
  let cum = 0;
  for (let i = 0; i < pairs.length; i++) {
    cum += pairs[i].count;
    if (!foundLow && cum > lowTarget) {
      lowVal = pairs[i].val;
      foundLow = true;
    }
    if (cum > highTarget) {
      highVal = pairs[i].val;
      break;
    }
  }
  return (lowVal + highVal) / 2;
}

function computeMedianAndMad(
  dayCounts: Map<number, number>,
  totalDays: number
): { median: number; mad: number } {
  if (totalDays <= 0) return { median: 0, mad: 0 };
  const nonZeroCount = dayCounts.size;
  const zeroCount = Math.max(0, totalDays - nonZeroCount);

  const valPairs: { val: number; count: number }[] = [];
  if (zeroCount > 0) valPairs.push({ val: 0, count: zeroCount });
  for (const c of dayCounts.values()) {
    valPairs.push({ val: c, count: 1 });
  }
  const median = weightedMedian(valPairs, totalDays);

  const devPairs: { val: number; count: number }[] = [];
  if (zeroCount > 0) devPairs.push({ val: Math.abs(0 - median), count: zeroCount });
  for (const c of dayCounts.values()) {
    devPairs.push({ val: Math.abs(c - median), count: 1 });
  }
  const mad = weightedMedian(devPairs, totalDays);

  return { median, mad };
}

const MULTI_DAY_CHANNELS = new Set(['cash', 'transfer', 'ach', 'wire', 'p2p']);

/**
 * Rolling-window, structuring, FIFO pass-through, velocity, dormancy,
 * new-wallet exit, and round-amount rules (100% causal look-back only).
 */
export function runWindowRules(ctx: RuleExecutionContext): void {
  const { transactions, adj, jurisdiction, rulesById, addHit } = ctx;

  const r04 = rulesById.get('R04_STRUCT_CASH_AGG');
  const r05 = rulesById.get('R05_STRUCT_NEAR_THRESHOLD');
  const r06 = rulesById.get('R06_STRUCT_MULTI_DAY');
  const r07 = rulesById.get('R07_PASS_THROUGH');
  const r08 = rulesById.get('R08_FAN_OUT');
  const r09 = rulesById.get('R09_FAN_IN');
  const r10 = rulesById.get('R10_VELOCITY_SPIKE');
  const r11 = rulesById.get('R11_DORMANT_BURST');
  const r15 = rulesById.get('R15_NEW_WALLET_LARGE');
  const r18 = rulesById.get('R18_ROUND_AMOUNTS');

  // R04 params
  const r04Enabled = r04?.enabled === true;
  const r04WindowMs = r04 ? getNumericParam(r04, 'windowHours', 24) * HOUR_MS : 24 * HOUR_MS;
  const r04MinCount = r04 ? getNumericParam(r04, 'minTxCount', 2) : 2;
  const r04Ctr = r04
    ? getNumericParam(r04, 'ctrThresholdUsd', jurisdiction.ctrThresholdUsd)
    : jurisdiction.ctrThresholdUsd;

  // R05 params
  const r05Enabled = r05?.enabled === true;
  const r05WindowMs = r05 ? getNumericParam(r05, 'windowDays', 7) * DAY_MS : 7 * DAY_MS;
  const r05MinCount = r05 ? getNumericParam(r05, 'minTxCount', 3) : 3;
  const r05LowerRatio = r05 ? getNumericParam(r05, 'lowerRatio', 0.85) : 0.85;
  const r05Ctr = r05
    ? getNumericParam(r05, 'ctrThresholdUsd', jurisdiction.ctrThresholdUsd)
    : jurisdiction.ctrThresholdUsd;

  // R06 params
  const r06Enabled = r06?.enabled === true;
  const r06WindowMs = r06 ? getNumericParam(r06, 'windowDays', 14) * DAY_MS : 14 * DAY_MS;
  const r06MinDays = r06 ? getNumericParam(r06, 'minDistinctDays', 4) : 4;
  const r06DailyLowerRatio = r06 ? getNumericParam(r06, 'dailyLowerRatio', 0.5) : 0.5;
  const r06CumMult = r06 ? getNumericParam(r06, 'cumulativeCtrMultiplier', 2) : 2;
  const r06Ctr = r06
    ? getNumericParam(r06, 'ctrThresholdUsd', jurisdiction.ctrThresholdUsd)
    : jurisdiction.ctrThresholdUsd;

  // R07 params
  const r07Enabled = r07?.enabled === true;
  const r07WindowMs = r07 ? getNumericParam(r07, 'windowHours', 48) * HOUR_MS : 48 * HOUR_MS;
  const r07MinInUsd = r07 ? getNumericParam(r07, 'minMatchedInUsd', 5000) : 5000;
  const r07MinOutRatio = r07 ? getNumericParam(r07, 'minOutRatio', 0.8) : 0.8;

  // R08 params
  const r08Enabled = r08?.enabled === true;
  const r08WindowMs = r08 ? getNumericParam(r08, 'windowHours', 24) * HOUR_MS : 24 * HOUR_MS;
  const r08MinReceivers = r08 ? getNumericParam(r08, 'minDistinctReceivers', 5) : 5;
  const r08MinUsd = r08 ? getNumericParam(r08, 'minWindowUsd', 10000) : 10000;

  // R09 params
  const r09Enabled = r09?.enabled === true;
  const r09WindowMs = r09 ? getNumericParam(r09, 'windowHours', 24) * HOUR_MS : 24 * HOUR_MS;
  const r09MinSenders = r09 ? getNumericParam(r09, 'minDistinctSenders', 5) : 5;
  const r09MinUsd = r09 ? getNumericParam(r09, 'minWindowUsd', 10000) : 10000;

  // R10 params
  const r10Enabled = r10?.enabled === true;
  const r10WindowMs = r10 ? getNumericParam(r10, 'windowHours', 24) * HOUR_MS : 24 * HOUR_MS;
  const r10MinPriorDays = r10 ? getNumericParam(r10, 'minPriorDays', 7) : 7;
  const r10MinCount = r10 ? getNumericParam(r10, 'minCount', 6) : 6;
  const r10MadMult = r10 ? getNumericParam(r10, 'madMultiplier', 4) : 4;
  const r10ShortMinCount = r10 ? getNumericParam(r10, 'shortHistoryMinCount', 10) : 10;

  // R11 params
  const r11Enabled = r11?.enabled === true;
  const r11DormantMs = r11 ? getNumericParam(r11, 'dormantDays', 90) * DAY_MS : 90 * DAY_MS;
  const r11BurstWindowMs = r11
    ? getNumericParam(r11, 'burstWindowDays', 7) * DAY_MS
    : 7 * DAY_MS;
  const r11MinBurstUsd = r11 ? getNumericParam(r11, 'minBurstUsd', 25000) : 25000;

  // R15 params
  const r15Enabled = r15?.enabled === true;
  const r15WindowMs = r15 ? getNumericParam(r15, 'windowHours', 24) * HOUR_MS : 24 * HOUR_MS;
  const r15MinFirstInUsd = r15 ? getNumericParam(r15, 'minFirstInUsd', 50000) : 50000;
  const r15MinOutRatio = r15 ? getNumericParam(r15, 'minOutRatio', 0.8) : 0.8;

  // R18 params
  const r18Enabled = r18?.enabled === true;
  const r18WindowMs = r18 ? getNumericParam(r18, 'windowDays', 7) * DAY_MS : 7 * DAY_MS;
  const r18MinCount = r18 ? getNumericParam(r18, 'minTxCount', 3) : 3;
  const r18MinSingleUsd = r18 ? getNumericParam(r18, 'minSingleUsd', 2000) : 2000;
  const r18Modulus = r18 ? Math.max(1, Math.round(getNumericParam(r18, 'modulus', 1000))) : 1000;
  const r18MinWindowUsd = r18 ? getNumericParam(r18, 'minWindowUsd', 20000) : 20000;

  // State maps
  const r04SenderQueues = new Map<number, SimpleRollingQueue>();
  const r04ReceiverQueues = new Map<number, SimpleRollingQueue>();
  const r05SenderQueues = new Map<number, SimpleRollingQueue>();
  const r06SenderQueues = new Map<
    number,
    SimpleRollingQueue & {
      dayTotals?: Map<number, number>;
      dayCounts?: Map<number, number>;
      dayTxIdxs?: Map<number, number[]>;
      dayTxHeads?: Map<number, number>;
    }
  >();
  const r07LotsByEntity = new Map<number, FifoLotQueue>();
  const r08SenderQueues = new Map<number, FanRollingQueue>();
  const r09ReceiverQueues = new Map<number, FanRollingQueue>();
  const r10StateBySender = new Map<number, VelocityState>();
  const r11StateByEntity = new Map<number, DormancyState>();
  const r15StateByEntity = new Map<number, NewWalletState>();
  const r18SenderQueues = new Map<number, SimpleRollingQueue>();

  const observeDormancy = (
    entityId: number,
    address: string,
    txIdx: number,
    ts: number,
    usd: number
  ): {
    dormantDays: number;
    burstSum: number;
    burstTxIdxs: number[];
    burstStartTs: number;
    address: string;
  } | null => {
    let st = r11StateByEntity.get(entityId);
    if (!st) {
      r11StateByEntity.set(entityId, {
        lastSeenTs: ts,
        dormantGapMs: 0,
        reactivationStartTs: 0,
        burstTxs: [],
        burstSum: 0,
        lastBurstTxIdx: -1,
      });
      return null;
    }

    if (st.lastBurstTxIdx === txIdx) return null;

    const gap = ts - st.lastSeenTs;
    st.lastSeenTs = ts;
    st.lastBurstTxIdx = txIdx;

    if (gap >= r11DormantMs) {
      st.dormantGapMs = gap;
      st.reactivationStartTs = ts;
      st.burstTxs = [{ txIdx, ts, usd }];
      st.burstSum = usd;
    } else if (st.dormantGapMs >= r11DormantMs) {
      if (ts - st.reactivationStartTs <= r11BurstWindowMs) {
        st.burstTxs.push({ txIdx, ts, usd });
        st.burstSum += usd;
      } else {
        st.dormantGapMs = 0;
        st.burstTxs = [];
        st.burstSum = 0;
      }
    }

    if (st.dormantGapMs >= r11DormantMs && st.burstSum >= r11MinBurstUsd) {
      return {
        dormantDays: Math.floor(st.dormantGapMs / DAY_MS),
        burstSum: st.burstSum,
        burstTxIdxs: st.burstTxs.map((b) => b.txIdx),
        burstStartTs: st.reactivationStartTs,
        address,
      };
    }
    return null;
  };

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    const fromSyn = adj.isSyntheticEntity[tx.fromId] === 1;
    const toSyn = adj.isSyntheticEntity[tx.toId] === 1;
    const usd = tx.effectiveUsd;

    // ------------------------------------------------------------------
    // R04: Cash Structuring (24h sub-CTR cash aggregation)
    // ------------------------------------------------------------------
    if (r04Enabled && r04 && tx.channel === 'cash' && usd > 0 && usd < r04Ctr) {
      let emitted = false;
      const cutoff = tx.ts - r04WindowMs;

      if (!fromSyn) {
        let q = r04SenderQueues.get(tx.fromId);
        if (!q) {
          q = new SimpleRollingQueue();
          r04SenderQueues.set(tx.fromId, q);
        }
        q.push({ txIdx: tx.idx, ts: tx.ts, usd }, cutoff);
        if (q.count() >= r04MinCount && q.sum >= r04Ctr) {
          const refs = buildSupportingRefs(transactions, q.activeIdxs());
          addHit(
            tx.idx,
            makeRuleHit(r04, {
              narrative: `Sender ${tx.from} split ${q.count()} sub-CTR cash transactions over 24h totaling ${formatUsd(q.sum)} (CTR threshold ${formatUsd(r04Ctr)}).`,
              supportingTxIdxs: refs.supportingTxIdxs,
              supportingTxIds: refs.supportingTxIds,
              involvedEntities: [tx.from, tx.to],
              windowStartMs: q.earliestTs(),
              windowEndMs: tx.ts,
              metrics: {
                role: 'sender',
                txCount: q.count(),
                windowSumUsd: Math.round(q.sum * 100) / 100,
                ctrThresholdUsd: r04Ctr,
              },
            })
          );
          emitted = true;
        }
      }

      if (!toSyn && tx.toId !== tx.fromId) {
        let q = r04ReceiverQueues.get(tx.toId);
        if (!q) {
          q = new SimpleRollingQueue();
          r04ReceiverQueues.set(tx.toId, q);
        }
        q.push({ txIdx: tx.idx, ts: tx.ts, usd }, cutoff);
        if (!emitted && q.count() >= r04MinCount && q.sum >= r04Ctr) {
          const refs = buildSupportingRefs(transactions, q.activeIdxs());
          addHit(
            tx.idx,
            makeRuleHit(r04, {
              narrative: `Recipient ${tx.to} received ${q.count()} sub-CTR cash deposits over 24h totaling ${formatUsd(q.sum)} (CTR threshold ${formatUsd(r04Ctr)}).`,
              supportingTxIdxs: refs.supportingTxIdxs,
              supportingTxIds: refs.supportingTxIds,
              involvedEntities: [tx.from, tx.to],
              windowStartMs: q.earliestTs(),
              windowEndMs: tx.ts,
              metrics: {
                role: 'receiver',
                txCount: q.count(),
                windowSumUsd: Math.round(q.sum * 100) / 100,
                ctrThresholdUsd: r04Ctr,
              },
            })
          );
        }
      }
    }

    // ------------------------------------------------------------------
    // R05: Near-Threshold Structuring (7d rolling, any channel)
    // ------------------------------------------------------------------
    if (
      r05Enabled &&
      r05 &&
      !fromSyn &&
      usd >= r05LowerRatio * r05Ctr &&
      usd < r05Ctr
    ) {
      let q = r05SenderQueues.get(tx.fromId);
      if (!q) {
        q = new SimpleRollingQueue();
        r05SenderQueues.set(tx.fromId, q);
      }
      q.push({ txIdx: tx.idx, ts: tx.ts, usd }, tx.ts - r05WindowMs);
      if (q.count() >= r05MinCount) {
        const refs = buildSupportingRefs(transactions, q.activeIdxs());
        addHit(
          tx.idx,
          makeRuleHit(r05, {
            narrative: `Sender ${tx.from} executed ${q.count()} near-threshold outbound transfers ([${formatUsd(r05LowerRatio * r05Ctr)}, ${formatUsd(r05Ctr)})) in 7 days totaling ${formatUsd(q.sum)}.`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.from, tx.to],
            windowStartMs: q.earliestTs(),
            windowEndMs: tx.ts,
            metrics: {
              txCount: q.count(),
              windowSumUsd: Math.round(q.sum * 100) / 100,
              lowerBoundUsd: Math.round(r05LowerRatio * r05Ctr),
              ctrThresholdUsd: r05Ctr,
            },
          })
        );
      }
    }

    // ------------------------------------------------------------------
    // R06: Multi-Day Sub-CTR Structuring (14d rolling, >= 4 UTC days)
    // ------------------------------------------------------------------
    if (
      r06Enabled &&
      r06 &&
      !fromSyn &&
      MULTI_DAY_CHANNELS.has(tx.channel) &&
      usd > 0 &&
      usd < r06Ctr
    ) {
      let q = r06SenderQueues.get(tx.fromId);
      if (!q) {
        q = new SimpleRollingQueue();
        q.dayTotals = new Map<number, number>();
        q.dayCounts = new Map<number, number>();
        q.dayTxIdxs = new Map<number, number[]>();
        q.dayTxHeads = new Map<number, number>();
        r06SenderQueues.set(tx.fromId, q);
      }

      const dayTotals = q.dayTotals!;
      const dayCounts = q.dayCounts!;
      const dayTxIdxs = q.dayTxIdxs!;
      const dayTxHeads = q.dayTxHeads!;
      const cutoff = tx.ts - r06WindowMs;
      const currDayKey = Math.floor(tx.ts / DAY_MS);

      // Push new entry into rolling queue and its UTC day bucket
      q.entries.push({ txIdx: tx.idx, ts: tx.ts, usd });
      q.sum += usd;
      dayTotals.set(currDayKey, (dayTotals.get(currDayKey) ?? 0) + usd);
      dayCounts.set(currDayKey, (dayCounts.get(currDayKey) ?? 0) + 1);
      const currList = dayTxIdxs.get(currDayKey);
      if (currList) currList.push(tx.idx);
      else {
        dayTxIdxs.set(currDayKey, [tx.idx]);
        dayTxHeads.set(currDayKey, 0);
      }

      // Prune expired entries and keep UTC day buckets synchronized in O(1) amortized
      while (q.head < q.entries.length && q.entries[q.head].ts < cutoff) {
        const expired = q.entries[q.head++];
        q.sum -= expired.usd;
        const expDay = Math.floor(expired.ts / DAY_MS);
        const nextCount = (dayCounts.get(expDay) ?? 1) - 1;
        if (nextCount <= 0) {
          dayCounts.delete(expDay);
          dayTotals.delete(expDay);
          dayTxIdxs.delete(expDay);
          dayTxHeads.delete(expDay);
        } else {
          dayCounts.set(expDay, nextCount);
          dayTotals.set(expDay, Math.max(0, (dayTotals.get(expDay) ?? 0) - expired.usd));
          dayTxHeads.set(expDay, (dayTxHeads.get(expDay) ?? 0) + 1);
        }
      }
      if (q.head > 64 && q.head * 2 >= q.entries.length) {
        q.entries = q.entries.slice(q.head);
        q.head = 0;
      }

      const currDaySum = dayTotals.get(currDayKey) ?? 0;
      const lowerDaily = r06DailyLowerRatio * r06Ctr;

      if (dayTotals.size >= r06MinDays && currDaySum >= lowerDaily && currDaySum < r06Ctr) {
        let qualifyingDays = 0;
        let qualifyingSum = 0;
        const qualifyingDayKeys: number[] = [];

        for (const [dayKey, daySum] of dayTotals.entries()) {
          if (daySum >= lowerDaily && daySum < r06Ctr) {
            qualifyingDays++;
            qualifyingSum += daySum;
            qualifyingDayKeys.push(dayKey);
          }
        }

        const requiredCum = r06CumMult * r06Ctr;
        if (qualifyingDays >= r06MinDays && qualifyingSum >= requiredCum) {
          const qualifyingIdxs: number[] = [];
          let minTs = tx.ts;
          for (let d = 0; d < qualifyingDayKeys.length; d++) {
            const dk = qualifyingDayKeys[d];
            const list = dayTxIdxs.get(dk);
            const start = dayTxHeads.get(dk) ?? 0;
            if (!list) continue;
            for (let m = start; m < list.length; m++) {
              const refIdx = list[m];
              qualifyingIdxs.push(refIdx);
              if (transactions[refIdx].ts < minTs) minTs = transactions[refIdx].ts;
              if (qualifyingIdxs.length >= 60) break;
            }
            if (qualifyingIdxs.length >= 60) break;
          }

          const refs = buildSupportingRefs(transactions, qualifyingIdxs);
          addHit(
            tx.idx,
            makeRuleHit(r06, {
              narrative: `Sender ${tx.from} structured sub-CTR volume across ${qualifyingDays} distinct UTC days in 14 days totaling ${formatUsd(qualifyingSum)} (>= ${formatUsd(requiredCum)}).`,
              supportingTxIdxs: refs.supportingTxIdxs,
              supportingTxIds: refs.supportingTxIds,
              involvedEntities: [tx.from, tx.to],
              windowStartMs: minTs,
              windowEndMs: tx.ts,
              metrics: {
                qualifyingDays,
                qualifyingSumUsd: Math.round(qualifyingSum * 100) / 100,
                requiredCumulativeUsd: requiredCum,
                ctrThresholdUsd: r06Ctr,
              },
            })
          );
        }
      }
    }

    // ------------------------------------------------------------------
    // R07: Rapid FIFO Pass-Through (48h causal inflow lot queue)
    // ------------------------------------------------------------------
    if (r07Enabled && r07 && tx.fromId !== tx.toId && usd > 0) {
      const cutoff = tx.ts - r07WindowMs;

      // Step 1: evaluate outbound flow from `tx.fromId` against strictly prior inflows
      if (!fromSyn) {
        const queue = r07LotsByEntity.get(tx.fromId);
        if (queue) {
          queue.prune(cutoff);
          let rem = usd;
          let touchedAny = false;

          for (let k = queue.head; k < queue.lots.length && rem > 1e-6; k++) {
            const lot = queue.lots[k];
            if (lot.remainingUsd <= 1e-6) continue;
            const take = Math.min(rem, lot.remainingUsd);
            lot.remainingUsd -= take;
            lot.matchedOutUsd += take;
            lot.matchedOutTxIdxs.push(tx.idx);
            rem -= take;
            touchedAny = true;
          }

          if (touchedAny) {
            let matchedInUsd = 0;
            let matchedOutUsd = 0;
            let earliestTs = tx.ts;
            const refIdxs: number[] = [];

            for (let k = queue.head; k < queue.lots.length; k++) {
              const lot = queue.lots[k];
              if (lot.matchedOutUsd > 1e-6) {
                matchedInUsd += lot.amountUsd;
                matchedOutUsd += lot.matchedOutUsd;
                if (lot.ts < earliestTs) earliestTs = lot.ts;
                refIdxs.push(lot.txIdx);
                for (let m = 0; m < lot.matchedOutTxIdxs.length; m++) {
                  refIdxs.push(lot.matchedOutTxIdxs[m]);
                }
              }
            }

            const ratio = matchedInUsd > 0 ? matchedOutUsd / matchedInUsd : 0;
            if (matchedInUsd >= r07MinInUsd && ratio >= r07MinOutRatio) {
              const refs = buildSupportingRefs(transactions, refIdxs);
              const hoursSpan = (tx.ts - earliestTs) / HOUR_MS;
              addHit(
                tx.idx,
                makeRuleHit(r07, {
                  narrative: `Rapid FIFO pass-through at ${tx.from}: ${formatUsd(matchedOutUsd)} of ${formatUsd(matchedInUsd)} (${formatPct(ratio)}) forwarded out within ${hoursSpan.toFixed(1)}h.`,
                  supportingTxIdxs: refs.supportingTxIdxs,
                  supportingTxIds: refs.supportingTxIds,
                  involvedEntities: [tx.from, tx.to],
                  windowStartMs: earliestTs,
                  windowEndMs: tx.ts,
                  metrics: {
                    matchedInUsd: Math.round(matchedInUsd * 100) / 100,
                    matchedOutUsd: Math.round(matchedOutUsd * 100) / 100,
                    passThroughRatio: Number(ratio.toFixed(4)),
                    retainedPct: Number(((1 - ratio) * 100).toFixed(2)),
                    hoursSpan: Number(hoursSpan.toFixed(2)),
                  },
                })
              );
            }
          }
        }
      }

      // Step 2: record current tx as a new inflow lot for `tx.toId`
      if (!toSyn) {
        let queue = r07LotsByEntity.get(tx.toId);
        if (!queue) {
          queue = new FifoLotQueue();
          r07LotsByEntity.set(tx.toId, queue);
        }
        queue.prune(cutoff);
        queue.push({
          txIdx: tx.idx,
          ts: tx.ts,
          amountUsd: usd,
          remainingUsd: usd,
          matchedOutUsd: 0,
          matchedOutTxIdxs: [],
        });
      }
    }

    // ------------------------------------------------------------------
    // R08: Fan-Out Disbursement (24h, distinct non-synthetic receivers)
    // ------------------------------------------------------------------
    if (r08Enabled && r08 && !fromSyn && !toSyn && tx.fromId !== tx.toId) {
      let q = r08SenderQueues.get(tx.fromId);
      if (!q) {
        q = new FanRollingQueue();
        r08SenderQueues.set(tx.fromId, q);
      }
      q.push({ txIdx: tx.idx, ts: tx.ts, usd, counterpartyId: tx.toId }, tx.toId, tx.ts - r08WindowMs);
      const distinct = q.distinctCount();
      if (distinct >= r08MinReceivers && q.sum >= r08MinUsd) {
        const idxs = q.activeIdxs();
        const refs = buildSupportingRefs(transactions, idxs);
        const receivers = idxs.map((idx) => transactions[idx].to);
        addHit(
          tx.idx,
          makeRuleHit(r08, {
            narrative: `Fan-out burst: ${tx.from} disbursed ${formatUsd(q.sum)} to ${distinct} distinct counterparties within 24h.`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.from, ...receivers],
            windowStartMs: q.earliestTs(),
            windowEndMs: tx.ts,
            metrics: {
              distinctReceivers: distinct,
              windowSumUsd: Math.round(q.sum * 100) / 100,
              minDistinctThreshold: r08MinReceivers,
              minUsdThreshold: r08MinUsd,
            },
          })
        );
      }
    }

    // ------------------------------------------------------------------
    // R09: Fan-In Consolidation (24h, distinct non-synthetic senders)
    // ------------------------------------------------------------------
    if (r09Enabled && r09 && !fromSyn && !toSyn && tx.fromId !== tx.toId) {
      let q = r09ReceiverQueues.get(tx.toId);
      if (!q) {
        q = new FanRollingQueue();
        r09ReceiverQueues.set(tx.toId, q);
      }
      q.push({ txIdx: tx.idx, ts: tx.ts, usd, counterpartyId: tx.fromId }, tx.fromId, tx.ts - r09WindowMs);
      const distinct = q.distinctCount();
      if (distinct >= r09MinSenders && q.sum >= r09MinUsd) {
        const idxs = q.activeIdxs();
        const refs = buildSupportingRefs(transactions, idxs);
        const senders = idxs.map((idx) => transactions[idx].from);
        addHit(
          tx.idx,
          makeRuleHit(r09, {
            narrative: `Fan-in consolidation: ${tx.to} collected ${formatUsd(q.sum)} from ${distinct} distinct senders within 24h.`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.to, ...senders],
            windowStartMs: q.earliestTs(),
            windowEndMs: tx.ts,
            metrics: {
              distinctSenders: distinct,
              windowSumUsd: Math.round(q.sum * 100) / 100,
              minDistinctThreshold: r09MinSenders,
              minUsdThreshold: r09MinUsd,
            },
          })
        );
      }
    }

    // ------------------------------------------------------------------
    // R10: Velocity Spike (robust median + 4 * MAD baseline)
    // ------------------------------------------------------------------
    if (r10Enabled && r10 && !fromSyn) {
      let st = r10StateBySender.get(tx.fromId);
      if (!st) {
        st = {
          outEntries: [],
          windowHead: 0,
          priorCursor: 0,
          priorDayCounts: new Map<number, number>(),
          firstOutTs: tx.ts,
        };
        r10StateBySender.set(tx.fromId, st);
      }
      st.outEntries.push({ txIdx: tx.idx, ts: tx.ts });

      const current24hStart = tx.ts - r10WindowMs;
      while (st.windowHead < st.outEntries.length && st.outEntries[st.windowHead].ts < current24hStart) {
        st.windowHead++;
      }
      while (st.priorCursor < st.outEntries.length && st.outEntries[st.priorCursor].ts < current24hStart) {
        const dayKey = Math.floor(st.outEntries[st.priorCursor].ts / DAY_MS);
        st.priorDayCounts.set(dayKey, (st.priorDayCounts.get(dayKey) ?? 0) + 1);
        st.priorCursor++;
      }

      const recentCount = st.outEntries.length - st.windowHead;
      const priorSpanDays =
        st.firstOutTs < current24hStart
          ? Math.floor((current24hStart - st.firstOutTs) / DAY_MS) + 1
          : 0;

      if (priorSpanDays >= r10MinPriorDays) {
        if (recentCount > r10MinCount) {
          const { median, mad } = computeMedianAndMad(st.priorDayCounts, priorSpanDays);
          const dynamicThreshold = Math.max(r10MinCount, median + r10MadMult * mad);
          if (recentCount > dynamicThreshold) {
            const activeIdxs: number[] = [];
            for (let k = st.windowHead; k < st.outEntries.length; k++) {
              activeIdxs.push(st.outEntries[k].txIdx);
            }
            const refs = buildSupportingRefs(transactions, activeIdxs);
            addHit(
              tx.idx,
              makeRuleHit(r10, {
                narrative: `Velocity spike for ${tx.from}: ${recentCount} outbound txs in 24h exceeds robust baseline threshold ${dynamicThreshold.toFixed(1)} (median ${median.toFixed(1)}, MAD ${mad.toFixed(1)} over ${priorSpanDays} prior days).`,
                supportingTxIdxs: refs.supportingTxIdxs,
                supportingTxIds: refs.supportingTxIds,
                involvedEntities: [tx.from, tx.to],
                windowStartMs: st.outEntries[st.windowHead].ts,
                windowEndMs: tx.ts,
                metrics: {
                  count24h: recentCount,
                  baselineMode: 'median_mad',
                  priorDays: priorSpanDays,
                  medianDaily: Number(median.toFixed(2)),
                  madDaily: Number(mad.toFixed(2)),
                  threshold: Number(dynamicThreshold.toFixed(2)),
                },
              })
            );
          }
        }
      } else if (recentCount >= r10ShortMinCount) {
        const activeIdxs: number[] = [];
        for (let k = st.windowHead; k < st.outEntries.length; k++) {
          activeIdxs.push(st.outEntries[k].txIdx);
        }
        const refs = buildSupportingRefs(transactions, activeIdxs);
        addHit(
          tx.idx,
          makeRuleHit(r10, {
            narrative: `Velocity spike for ${tx.from}: ${recentCount} outbound txs in 24h (>= ${r10ShortMinCount} short-history threshold with ${priorSpanDays} prior days).`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.from, tx.to],
            windowStartMs: st.outEntries[st.windowHead].ts,
            windowEndMs: tx.ts,
            metrics: {
              count24h: recentCount,
              baselineMode: 'short_history',
              priorDays: priorSpanDays,
              threshold: r10ShortMinCount,
            },
          })
        );
      }

      // Periodically compact already-processed entries once both cursors pass them
      const minCursor = Math.min(st.windowHead, st.priorCursor);
      if (minCursor > 128 && minCursor * 2 >= st.outEntries.length) {
        st.outEntries = st.outEntries.slice(minCursor);
        st.windowHead -= minCursor;
        st.priorCursor -= minCursor;
      }
    }

    // ------------------------------------------------------------------
    // R11: Dormant Account Reactivation Burst (>= 90d idle -> 7d >= $25k)
    // ------------------------------------------------------------------
    if (r11Enabled && r11) {
      const candFrom = !fromSyn ? observeDormancy(tx.fromId, tx.from, tx.idx, tx.ts, usd) : null;
      const candTo =
        !toSyn && tx.toId !== tx.fromId
          ? observeDormancy(tx.toId, tx.to, tx.idx, tx.ts, usd)
          : null;
      const best =
        candFrom && candTo
          ? candFrom.burstSum >= candTo.burstSum
            ? candFrom
            : candTo
          : (candFrom ?? candTo);

      if (best) {
        const refs = buildSupportingRefs(transactions, best.burstTxIdxs);
        addHit(
          tx.idx,
          makeRuleHit(r11, {
            narrative: `Dormant entity ${best.address} reactivated after ${best.dormantDays} days of zero activity with a 7d burst totaling ${formatUsd(best.burstSum)}.`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [best.address, tx.from, tx.to],
            windowStartMs: best.burstStartTs,
            windowEndMs: tx.ts,
            metrics: {
              dormantDays: best.dormantDays,
              burstSumUsd: Math.round(best.burstSum * 100) / 100,
              burstTxCount: best.burstTxIdxs.length,
              minBurstUsd: r11MinBurstUsd,
            },
          })
        );
      }
    }

    // ------------------------------------------------------------------
    // R15: New Wallet Large Rapid Exit (first inbound >= $50k, >= 80% out in 24h)
    // ------------------------------------------------------------------
    if (r15Enabled && r15 && tx.fromId !== tx.toId) {
      // Check sender outbound exit first (strictly after first inbound)
      if (!fromSyn) {
        const st = r15StateByEntity.get(tx.fromId);
        if (!st) {
          r15StateByEntity.set(tx.fromId, {
            firstInTxIdx: -1,
            firstInTs: tx.ts,
            firstInUsd: 0,
            eligible: false,
            cumOutUsd: 0,
            outTxIdxs: [],
          });
        } else if (st.eligible && tx.idx > st.firstInTxIdx) {
          if (tx.ts - st.firstInTs <= r15WindowMs) {
            st.cumOutUsd += usd;
            st.outTxIdxs.push(tx.idx);
            const ratio = st.firstInUsd > 0 ? st.cumOutUsd / st.firstInUsd : 0;
            if (ratio >= r15MinOutRatio) {
              const hoursElapsed = (tx.ts - st.firstInTs) / HOUR_MS;
              const refs = buildSupportingRefs(transactions, [st.firstInTxIdx, ...st.outTxIdxs]);
              addHit(
                tx.idx,
                makeRuleHit(r15, {
                  narrative: `Newly observed wallet ${tx.from} received ${formatUsd(st.firstInUsd)} on its first transaction and exited ${formatUsd(st.cumOutUsd)} (${formatPct(ratio)}) within ${hoursElapsed.toFixed(1)}h.`,
                  supportingTxIdxs: refs.supportingTxIdxs,
                  supportingTxIds: refs.supportingTxIds,
                  involvedEntities: [tx.from, tx.to],
                  windowStartMs: st.firstInTs,
                  windowEndMs: tx.ts,
                  metrics: {
                    firstInboundUsd: Math.round(st.firstInUsd * 100) / 100,
                    cumOutUsd: Math.round(st.cumOutUsd * 100) / 100,
                    exitRatio: Number(ratio.toFixed(4)),
                    hoursSinceFirstSeen: Number(hoursElapsed.toFixed(2)),
                  },
                })
              );
            }
          } else {
            st.eligible = false;
          }
        }
      }

      // Register receiver first-seen state
      if (!toSyn && !r15StateByEntity.has(tx.toId)) {
        r15StateByEntity.set(tx.toId, {
          firstInTxIdx: tx.idx,
          firstInTs: tx.ts,
          firstInUsd: usd,
          eligible: usd >= r15MinFirstInUsd,
          cumOutUsd: 0,
          outTxIdxs: [],
        });
      }
    }

    // ------------------------------------------------------------------
    // R18: Repeated Round-Amount Transfers (7d rolling, exact $1,000 multiples)
    // ------------------------------------------------------------------
    if (r18Enabled && r18 && !fromSyn && usd >= r18MinSingleUsd) {
      const rounded = Math.round(usd);
      if (Math.abs(usd - rounded) < 1e-6 && rounded % r18Modulus === 0) {
        let q = r18SenderQueues.get(tx.fromId);
        if (!q) {
          q = new SimpleRollingQueue();
          r18SenderQueues.set(tx.fromId, q);
        }
        q.push({ txIdx: tx.idx, ts: tx.ts, usd: rounded }, tx.ts - r18WindowMs);
        if (q.count() >= r18MinCount && q.sum >= r18MinWindowUsd) {
          const refs = buildSupportingRefs(transactions, q.activeIdxs());
          addHit(
            tx.idx,
            makeRuleHit(r18, {
              narrative: `Sender ${tx.from} executed ${q.count()} exact round-amount transfers (multiple of ${formatUsd(r18Modulus)}) in 7 days totaling ${formatUsd(q.sum)}.`,
              supportingTxIdxs: refs.supportingTxIdxs,
              supportingTxIds: refs.supportingTxIds,
              involvedEntities: [tx.from, tx.to],
              windowStartMs: q.earliestTs(),
              windowEndMs: tx.ts,
              metrics: {
                roundTxCount: q.count(),
                windowSumUsd: Math.round(q.sum * 100) / 100,
                modulusUsd: r18Modulus,
                minWindowUsd: r18MinWindowUsd,
              },
            })
          );
        }
      }
    }
  }
}
