import type { RuleExecutionContext } from './registry.ts';
import {
  DAY_MS,
  buildSupportingRefs,
  formatUsd,
  getNumericParam,
  makeRuleHit,
} from './registry.ts';

interface TimedTxEntry {
  txIdx: number;
  ts: number;
  usd: number;
}

class RollingQueue {
  entries: TimedTxEntry[] = [];
  head = 0;
  sum = 0;

  push(entry: TimedTxEntry, cutoffTs: number): void {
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

  getActiveIdxs(): number[] {
    const out: number[] = [];
    for (let i = this.head; i < this.entries.length; i++) {
      out.push(this.entries[i].txIdx);
    }
    return out;
  }

  getEarliestTs(): number {
    return this.head < this.entries.length ? this.entries[this.head].ts : 0;
  }

  getCount(): number {
    return this.entries.length - this.head;
  }
}

/**
 * Fiat & Consumer Payment Rules (strictly causal look-back only):
 * - R16_HV_WIRE_UNVERIFIED
 * - R17_P2P_HIGH_VALUE
 */
export function runFiatRules(ctx: RuleExecutionContext): void {
  const { transactions, adj, jurisdiction, rulesById, addHit } = ctx;
  const r16 = rulesById.get('R16_HV_WIRE_UNVERIFIED');
  const r17 = rulesById.get('R17_P2P_HIGH_VALUE');

  const r16Enabled = r16?.enabled === true;
  const r17Enabled = r17?.enabled === true;

  const minWireUsd = r16
    ? getNumericParam(r16, 'minWireUsd', jurisdiction.highValueWireUsd)
    : jurisdiction.highValueWireUsd;

  const p2pWindowMs = r17
    ? getNumericParam(r17, 'windowDays', 7) * DAY_MS
    : 7 * DAY_MS;
  const p2pSingleUsd = r17
    ? getNumericParam(r17, 'singleThresholdUsd', jurisdiction.p2pSingleThresholdUsd)
    : jurisdiction.p2pSingleThresholdUsd;
  const p2pWindow7dUsd = r17
    ? getNumericParam(r17, 'window7dThresholdUsd', jurisdiction.p2pWindow7dThresholdUsd)
    : jurisdiction.p2pWindow7dThresholdUsd;

  const p2pSenderQueues = new Map<number, RollingQueue>();

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];

    // R16: High-Value Wire to Individual / Unknown Counterparty
    if (r16Enabled && r16) {
      if (
        tx.channel === 'wire' &&
        tx.effectiveUsd >= minWireUsd &&
        (tx.counterparty_type === 'individual' || tx.counterparty_type === 'unknown')
      ) {
        const refs = buildSupportingRefs(transactions, [tx.idx]);
        addHit(
          tx.idx,
          makeRuleHit(r16, {
            narrative: `High-value wire ${tx.tx_id} of ${formatUsd(tx.effectiveUsd)} (>= ${formatUsd(minWireUsd)}) sent to ${tx.counterparty_type} counterparty ${tx.to}.`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.from, tx.to],
            windowStartMs: tx.ts,
            windowEndMs: tx.ts,
            metrics: {
              amountUsd: Math.round(tx.effectiveUsd * 100) / 100,
              thresholdUsd: minWireUsd,
              counterpartyType: tx.counterparty_type,
            },
          })
        );
      }
    }

    // R17: High-Value P2P Transfer (single >= threshold OR 7d rolling sender sum >= window threshold)
    if (r17Enabled && r17) {
      if (tx.channel === 'p2p' || tx.platform_type === 'payment_app') {
        const singleTriggered = tx.effectiveUsd >= p2pSingleUsd;
        let windowTriggered = false;
        let windowSum = tx.effectiveUsd;
        let windowCount = 1;
        let windowStartMs = tx.ts;
        let windowIdxs: number[] = [tx.idx];

        if (adj.isSyntheticEntity[tx.fromId] === 0) {
          let queue = p2pSenderQueues.get(tx.fromId);
          if (!queue) {
            queue = new RollingQueue();
            p2pSenderQueues.set(tx.fromId, queue);
          }
          queue.push({ txIdx: tx.idx, ts: tx.ts, usd: tx.effectiveUsd }, tx.ts - p2pWindowMs);
          windowSum = queue.sum;
          windowCount = queue.getCount();
          if (windowSum >= p2pWindow7dUsd) {
            windowTriggered = true;
            windowStartMs = queue.getEarliestTs();
            windowIdxs = queue.getActiveIdxs();
          }
        }

        if (singleTriggered || windowTriggered) {
          const refs = buildSupportingRefs(transactions, windowTriggered ? windowIdxs : [tx.idx]);
          const reason =
            singleTriggered && windowTriggered
              ? `single transfer ${formatUsd(tx.effectiveUsd)} >= ${formatUsd(p2pSingleUsd)} and 7d cumulative P2P sum ${formatUsd(windowSum)} >= ${formatUsd(p2pWindow7dUsd)}`
              : singleTriggered
                ? `single transfer ${formatUsd(tx.effectiveUsd)} >= ${formatUsd(p2pSingleUsd)}`
                : `7d cumulative P2P sum ${formatUsd(windowSum)} across ${windowCount} transfers >= ${formatUsd(p2pWindow7dUsd)}`;

          addHit(
            tx.idx,
            makeRuleHit(r17, {
              narrative: `High-value P2P activity by ${tx.from}: ${reason}.`,
              supportingTxIdxs: refs.supportingTxIdxs,
              supportingTxIds: refs.supportingTxIds,
              involvedEntities: [tx.from, tx.to],
              windowStartMs,
              windowEndMs: tx.ts,
              metrics: {
                singleAmountUsd: Math.round(tx.effectiveUsd * 100) / 100,
                singleThresholdUsd: p2pSingleUsd,
                window7dSumUsd: Math.round(windowSum * 100) / 100,
                window7dThresholdUsd: p2pWindow7dUsd,
                windowTxCount: windowCount,
              },
            })
          );
        }
      }
    }
  }
}
