import {
  HIGH_RISK_COUNTRIES,
  lookupMixer,
  lookupSanctionedAddress,
} from '../dataLayer.ts';
import type { RuleExecutionContext } from './registry.ts';
import {
  HOUR_MS,
  buildSupportingRefs,
  formatUsd,
  getNumericParam,
  makeRuleHit,
} from './registry.ts';

interface MixerReceipt {
  ts: number;
  txIdx: number;
  txId: string;
  sourceAddress: string;
}

/**
 * Screening & Jurisdictional Rules (strictly causal look-back only):
 * - R01_SANCTIONS_LIST (OFAC SDN exact address match)
 * - R02_SANCTIONS_FLAG (Declared sanctions metadata)
 * - R03_MIXER_EXPOSURE (Direct mixer + 2-hop indirect receipt within 72h)
 * - R19_HIGH_RISK_JURIS (FATF high-risk / increased-monitoring jurisdictions)
 */
export function runScreeningRules(ctx: RuleExecutionContext): void {
  const { transactions, adj, rulesById, addHit } = ctx;
  const r01 = rulesById.get('R01_SANCTIONS_LIST');
  const r02 = rulesById.get('R02_SANCTIONS_FLAG');
  const r03 = rulesById.get('R03_MIXER_EXPOSURE');
  const r19 = rulesById.get('R19_HIGH_RISK_JURIS');

  const r01Enabled = r01?.enabled === true;
  const r02Enabled = r02?.enabled === true;
  const r03Enabled = r03?.enabled === true;
  const r19Enabled = r19?.enabled === true;

  const indirectWeight = r03 ? getNumericParam(r03, 'indirectWeight', 0.4) : 0.4;
  const indirectWindowMs = r03
    ? getNumericParam(r03, 'indirectWindowHours', 72) * HOUR_MS
    : 72 * HOUR_MS;
  const r19MinUsd = r19 ? getNumericParam(r19, 'minUsd', 1000) : 1000;

  // Causal map of most recent direct mixer receipt per non-synthetic entity
  const lastMixerReceipt = new Map<number, MixerReceipt>();

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];

    // R01: OFAC SDN Sanctions List
    if (r01Enabled && r01) {
      const fromMatch = lookupSanctionedAddress(tx.from);
      const toMatch = lookupSanctionedAddress(tx.to);
      if (fromMatch || toMatch) {
        const matchedSides: string[] = [];
        const matchedPrograms: string[] = [];
        const matchedNames: string[] = [];
        if (fromMatch) {
          matchedSides.push('sender');
          matchedPrograms.push(fromMatch.program);
          matchedNames.push(`${fromMatch.entityName} (${fromMatch.sourceId})`);
        }
        if (toMatch) {
          matchedSides.push('recipient');
          matchedPrograms.push(toMatch.program);
          matchedNames.push(`${toMatch.entityName} (${toMatch.sourceId})`);
        }
        const refs = buildSupportingRefs(transactions, [tx.idx]);
        addHit(
          tx.idx,
          makeRuleHit(r01, {
            narrative: `Transaction ${tx.tx_id} (${formatUsd(tx.effectiveUsd)}) matches OFAC SDN sanctions list on ${matchedSides.join(' and ')}: ${matchedNames.join('; ')}.`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.from, tx.to],
            windowStartMs: tx.ts,
            windowEndMs: tx.ts,
            metrics: {
              matchedSide: matchedSides.join('+'),
              program: [...new Set(matchedPrograms)].join(', '),
              entityName: (fromMatch ?? toMatch)!.entityName,
              amountUsd: Math.round(tx.effectiveUsd * 100) / 100,
            },
          })
        );
      }
    }

    // R02: Declared Sanctions Metadata
    if (r02Enabled && r02) {
      if (tx.declaredSanctioned || tx.counterparty_type === 'sanctioned') {
        const reasons: string[] = [];
        if (tx.declaredSanctioned) reasons.push('is_sanctioned=true');
        if (tx.counterparty_type === 'sanctioned') reasons.push('counterparty_type=sanctioned');
        const refs = buildSupportingRefs(transactions, [tx.idx]);
        addHit(
          tx.idx,
          makeRuleHit(r02, {
            narrative: `Transaction ${tx.tx_id} (${formatUsd(tx.effectiveUsd)}) carries explicit declared sanctions flag (${reasons.join(', ')}).`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.from, tx.to],
            windowStartMs: tx.ts,
            windowEndMs: tx.ts,
            metrics: {
              reason: reasons.join('; '),
              amountUsd: Math.round(tx.effectiveUsd * 100) / 100,
            },
          })
        );
      }
    }

    // R03: Direct & 2-Hop Indirect Mixer Exposure (strictly causal)
    if (r03Enabled && r03) {
      const fromMixerAddr = lookupMixer(tx.from);
      const toMixerAddr = lookupMixer(tx.to);
      const platformMixer = tx.platform ? lookupMixer('', tx.platform) : null;
      const isDirectMixer =
        tx.declaredMixer ||
        tx.channel === 'mixer' ||
        tx.counterparty_type === 'mixer' ||
        fromMixerAddr !== null ||
        toMixerAddr !== null ||
        platformMixer !== null;

      if (isDirectMixer) {
        const label =
          fromMixerAddr?.name ??
          toMixerAddr?.name ??
          platformMixer?.name ??
          (tx.declaredMixer
            ? 'declared mixer metadata'
            : tx.channel === 'mixer'
              ? 'mixer channel'
              : 'mixer counterparty type');
        const refs = buildSupportingRefs(transactions, [tx.idx]);
        addHit(
          tx.idx,
          makeRuleHit(r03, {
            weight: r03.weight,
            narrative: `Direct mixer/tumbler exposure (${label}) on transaction ${tx.tx_id} for ${formatUsd(tx.effectiveUsd)}.`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.from, tx.to],
            windowStartMs: tx.ts,
            windowEndMs: tx.ts,
            metrics: {
              exposureType: 'direct',
              mixerLabel: label,
              hopDistance: 1,
              amountUsd: Math.round(tx.effectiveUsd * 100) / 100,
            },
          })
        );

        // Record taint on recipient when funds arrive from a mixer (not when depositing into a mixer address)
        if (
          toMixerAddr === null &&
          adj.isSyntheticEntity[tx.toId] === 0 &&
          (fromMixerAddr !== null ||
            platformMixer !== null ||
            tx.channel === 'mixer' ||
            tx.declaredMixer ||
            tx.counterparty_type === 'mixer')
        ) {
          lastMixerReceipt.set(tx.toId, {
            ts: tx.ts,
            txIdx: tx.idx,
            txId: tx.tx_id,
            sourceAddress: tx.from,
          });
        }
      } else if (
        tx.fromId !== tx.toId &&
        adj.isSyntheticEntity[tx.fromId] === 0
      ) {
        const prior = lastMixerReceipt.get(tx.fromId);
        if (
          prior &&
          prior.txIdx < tx.idx &&
          tx.ts - prior.ts <= indirectWindowMs
        ) {
          const hoursElapsed = (tx.ts - prior.ts) / HOUR_MS;
          const refs = buildSupportingRefs(transactions, [prior.txIdx, tx.idx]);
          addHit(
            tx.idx,
            makeRuleHit(r03, {
              weight: indirectWeight,
              narrative: `2-hop indirect mixer exposure: ${tx.from} forwarded ${formatUsd(tx.effectiveUsd)} to ${tx.to} just ${hoursElapsed.toFixed(1)}h after receiving mixer-tainted funds (${prior.txId}).`,
              supportingTxIdxs: refs.supportingTxIdxs,
              supportingTxIds: refs.supportingTxIds,
              involvedEntities: [prior.sourceAddress, tx.from, tx.to],
              windowStartMs: prior.ts,
              windowEndMs: tx.ts,
              metrics: {
                exposureType: 'indirect_2hop',
                hopDistance: 2,
                hoursSinceMixer: Number(hoursElapsed.toFixed(2)),
                priorTxId: prior.txId,
                amountUsd: Math.round(tx.effectiveUsd * 100) / 100,
              },
            })
          );
        }
      }
    }

    // R19: High-Risk Jurisdiction Exposure
    if (r19Enabled && r19) {
      const countryRaw = tx.country.trim();
      const country = countryRaw.toUpperCase();
      if (
        countryRaw.length > 0 &&
        (HIGH_RISK_COUNTRIES.has(country) || HIGH_RISK_COUNTRIES.has(countryRaw.toLowerCase())) &&
        (tx.isUnpriced || tx.effectiveUsd >= r19MinUsd)
      ) {
        const refs = buildSupportingRefs(transactions, [tx.idx]);
        addHit(
          tx.idx,
          makeRuleHit(r19, {
            narrative: `Transaction ${tx.tx_id} (${tx.isUnpriced ? 'unpriced amount' : formatUsd(tx.effectiveUsd)}) involves high-risk jurisdiction ${country}.`,
            supportingTxIdxs: refs.supportingTxIdxs,
            supportingTxIds: refs.supportingTxIds,
            involvedEntities: [tx.from, tx.to],
            windowStartMs: tx.ts,
            windowEndMs: tx.ts,
            metrics: {
              country,
              amountUsd: tx.isUnpriced ? 'unpriced' : Math.round(tx.effectiveUsd * 100) / 100,
              minUsdThreshold: r19MinUsd,
            },
          })
        );
      }
    }
  }
}
