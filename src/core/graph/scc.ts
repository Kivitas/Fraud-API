import type { CanonicalTransaction } from '../types.ts';
import type { LedgerAdjacencyIndex } from '../contracts.ts';

export interface SccResult {
  componentId: Int32Array;
  components: number[][];
}

/**
 * Iterative Tarjan's Strongly Connected Components algorithm.
 * Stack-safe on arbitrarily deep directed transaction graphs.
 * Note: Used strictly for descriptive graph analytics, NEVER inside causal rules.
 */
export function computeStronglyConnectedComponents(
  transactions: readonly CanonicalTransaction[],
  adj: LedgerAdjacencyIndex,
  options?: { minSize?: number; includeSynthetic?: boolean }
): SccResult {
  const n = adj.numEntities;
  const minSize = options?.minSize ?? 2;
  const includeSynthetic = options?.includeSynthetic ?? false;

  // Build deduplicated directed adjacency list for fast Tarjan traversal
  const neighbors: number[][] = new Array(n);
  for (let u = 0; u < n; u++) {
    if (!includeSynthetic && adj.isSyntheticEntity[u] === 1) {
      neighbors[u] = [];
      continue;
    }
    const outSlice = adj.getOutTxIdxs(u);
    if (outSlice.length === 0) {
      neighbors[u] = [];
      continue;
    }
    const seen = new Set<number>();
    const list: number[] = [];
    for (let k = 0; k < outSlice.length; k++) {
      const tx = transactions[outSlice[k]];
      const v = tx.toId;
      if (v === u) continue;
      if (!includeSynthetic && adj.isSyntheticEntity[v] === 1) continue;
      if (!seen.has(v)) {
        seen.add(v);
        list.push(v);
      }
    }
    neighbors[u] = list;
  }

  const index = new Int32Array(n).fill(-1);
  const lowlink = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const componentId = new Int32Array(n).fill(-1);
  const components: number[][] = [];

  const tarjanStack: number[] = [];
  const callNode: number[] = [];
  const callNextIdx: number[] = [];
  let currentIndex = 0;

  for (let start = 0; start < n; start++) {
    if (!includeSynthetic && adj.isSyntheticEntity[start] === 1) continue;
    if (index[start] !== -1) continue;

    index[start] = currentIndex;
    lowlink[start] = currentIndex;
    currentIndex++;
    tarjanStack.push(start);
    onStack[start] = 1;
    callNode.push(start);
    callNextIdx.push(0);

    while (callNode.length > 0) {
      const top = callNode.length - 1;
      const u = callNode[top];
      const nextEdgePos = callNextIdx[top];
      const adjList = neighbors[u];

      if (nextEdgePos < adjList.length) {
        callNextIdx[top] = nextEdgePos + 1;
        const v = adjList[nextEdgePos];
        if (index[v] === -1) {
          index[v] = currentIndex;
          lowlink[v] = currentIndex;
          currentIndex++;
          tarjanStack.push(v);
          onStack[v] = 1;
          callNode.push(v);
          callNextIdx.push(0);
        } else if (onStack[v] === 1) {
          if (index[v] < lowlink[u]) {
            lowlink[u] = index[v];
          }
        }
      } else {
        callNode.pop();
        callNextIdx.pop();

        if (lowlink[u] === index[u]) {
          const comp: number[] = [];
          while (true) {
            const w = tarjanStack.pop()!;
            onStack[w] = 0;
            comp.push(w);
            if (w === u) break;
          }
          if (comp.length >= minSize) {
            const cid = components.length;
            for (let i = 0; i < comp.length; i++) {
              componentId[comp[i]] = cid;
            }
            components.push(comp);
          }
        }

        if (callNode.length > 0) {
          const parent = callNode[callNode.length - 1];
          if (lowlink[u] < lowlink[parent]) {
            lowlink[parent] = lowlink[u];
          }
        }
      }
    }
  }

  return { componentId, components };
}
