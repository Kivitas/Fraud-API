import type { LedgerAdjacencyIndex } from '../contracts.ts';
import { isSyntheticAnonAddress } from '../normalize/address.ts';
import type { CanonicalTransaction } from '../types.ts';

const EMPTY_INT32 = new Int32Array(0);

/**
 * Builds a compact Compressed Sparse Row (CSR) time-sorted adjacency index in O(N + V) time.
 * Assumes `transactions` are sorted chronologically by `(ts ASC, rawRowNumber ASC)` so every
 * outgoing/incoming slice returned by `getOutTxIdxs`/`getInTxIdxs` is strictly time-ordered.
 */
export function buildAdjacencyIndex(
  transactions: CanonicalTransaction[],
  entityAddresses: string[]
): LedgerAdjacencyIndex {
  const numEntities = entityAddresses.length;
  const numTransactions = transactions.length;

  const isSyntheticEntity = new Uint8Array(numEntities);
  for (let e = 0; e < numEntities; e++) {
    isSyntheticEntity[e] = isSyntheticAnonAddress(entityAddresses[e]) ? 1 : 0;
  }

  const outOffsets = new Int32Array(numEntities + 1);
  const inOffsets = new Int32Array(numEntities + 1);

  // Pass 1: count outgoing and incoming degree per entity.
  for (let i = 0; i < numTransactions; i++) {
    const tx = transactions[i];
    if (tx.fromId >= 0 && tx.fromId < numEntities) {
      outOffsets[tx.fromId + 1]++;
    }
    if (tx.toId >= 0 && tx.toId < numEntities) {
      inOffsets[tx.toId + 1]++;
    }
  }

  // Prefix sum offsets.
  for (let e = 0; e < numEntities; e++) {
    outOffsets[e + 1] += outOffsets[e];
    inOffsets[e + 1] += inOffsets[e];
  }

  const outTxIdxs = new Int32Array(outOffsets[numEntities]);
  const inTxIdxs = new Int32Array(inOffsets[numEntities]);
  const outCursor = new Int32Array(outOffsets.subarray(0, numEntities));
  const inCursor = new Int32Array(inOffsets.subarray(0, numEntities));

  // Pass 2: scatter transaction indices in chronological order.
  for (let i = 0; i < numTransactions; i++) {
    const tx = transactions[i];
    if (tx.fromId >= 0 && tx.fromId < numEntities) {
      outTxIdxs[outCursor[tx.fromId]++] = i;
    }
    if (tx.toId >= 0 && tx.toId < numEntities) {
      inTxIdxs[inCursor[tx.toId]++] = i;
    }
  }

  return {
    numEntities,
    numTransactions,
    entityAddresses,
    isSyntheticEntity,
    outOffsets,
    outTxIdxs,
    inOffsets,
    inTxIdxs,
    getOutTxIdxs(entityId: number): Int32Array {
      if (entityId < 0 || entityId >= numEntities) {
        return EMPTY_INT32;
      }
      return outTxIdxs.subarray(outOffsets[entityId], outOffsets[entityId + 1]);
    },
    getInTxIdxs(entityId: number): Int32Array {
      if (entityId < 0 || entityId >= numEntities) {
        return EMPTY_INT32;
      }
      return inTxIdxs.subarray(inOffsets[entityId], inOffsets[entityId + 1]);
    },
  };
}
