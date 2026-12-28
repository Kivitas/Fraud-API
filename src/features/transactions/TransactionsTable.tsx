import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowUpDown, Search } from 'lucide-react';
import type { RiskTier, ScoredTransaction } from '../../core/types.ts';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { RiskBadge } from '../../ui/RiskBadge.tsx';
import {
  formatDateTime,
  formatUsd,
  getTypologyTone,
  truncateAddress,
} from '../export/exporters.ts';

interface TransactionsTableProps {
  transactions: ScoredTransaction[];
  onSelectEntity: (address: string) => void;
}

type TxSortKey = 'score' | 'amount' | 'date';

export const TransactionsTable: React.FC<TransactionsTableProps> = ({
  transactions,
  onSelectEntity,
}) => {
  const [rawSearch, setRawSearch] = useState('');
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'ALL' | RiskTier>('ALL');
  const [typologyFilter, setTypologyFilter] = useState('ALL');
  const [channelFilter, setChannelFilter] = useState('ALL');
  const [sortKey, setSortKey] = useState<TxSortKey>('score');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [activeIndex, setActiveIndex] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setSearch(rawSearch.trim().toLowerCase()), 180);
    return () => window.clearTimeout(id);
  }, [rawSearch]);

  const { typologies, channels } = useMemo(() => {
    const typSet = new Set<string>();
    const chSet = new Set<string>();
    for (const st of transactions) {
      if (st.primaryTypology) typSet.add(st.primaryTypology);
      if (st.tx.channel) chSet.add(st.tx.channel);
    }
    return {
      typologies: Array.from(typSet).sort(),
      channels: Array.from(chSet).sort(),
    };
  }, [transactions]);

  const filtered = useMemo(() => {
    const out = transactions.filter((st) => {
      if (tierFilter !== 'ALL' && st.riskLevel !== tierFilter) return false;
      if (typologyFilter !== 'ALL' && st.primaryTypology !== typologyFilter) return false;
      if (channelFilter !== 'ALL' && st.tx.channel !== channelFilter) return false;
      if (search) {
        const hay = `${st.tx.tx_id} ${st.tx.from} ${st.tx.to} ${st.primaryTypology} ${st.hits.map((h) => h.code).join(' ')}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      let diff = 0;
      if (sortKey === 'score') diff = a.score - b.score;
      else if (sortKey === 'amount') diff = a.tx.effectiveUsd - b.tx.effectiveUsd;
      else diff = a.tx.ts - b.tx.ts;
      if (diff === 0) diff = a.tx.idx - b.tx.idx;
      return sortDir === 'desc' ? -diff : diff;
    });
    return out;
  }, [transactions, tierFilter, typologyFilter, channelFilter, search, sortKey, sortDir]);

  useEffect(() => {
    setActiveIndex((prev) => Math.min(prev, Math.max(filtered.length - 1, 0)));
  }, [filtered.length]);

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 48,
    overscan: 14,
  });

  const toggleSort = (key: TxSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON') return;
    if (filtered.length === 0) return;

    if (event.key === 'j' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = Math.min(activeIndex + 1, filtered.length - 1);
      setActiveIndex(next);
      rowVirtualizer.scrollToIndex(next, { align: 'auto' });
    } else if (event.key === 'k' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(activeIndex - 1, 0);
      setActiveIndex(next);
      rowVirtualizer.scrollToIndex(next, { align: 'auto' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onSelectEntity(filtered[activeIndex].tx.from);
    }
  };

  return (
    <section aria-label="Normalized transactions ledger">
      <div className="table-toolbar">
        <div className="toolbar-filters">
          <div className="search-box">
            <label htmlFor="tx-search" className="field-label">
              Search Tx / Address / Rule
            </label>
            <div style={{ position: 'relative' }}>
              <Search size={15} className="search-box-icon" aria-hidden="true" />
              <input
                id="tx-search"
                type="search"
                className="text-input"
                placeholder="Tx ID, sender, recipient, rule…"
                value={rawSearch}
                onChange={(e) => setRawSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="filter-select">
            <label htmlFor="tx-tier-filter" className="field-label">
              Risk Tier
            </label>
            <select
              id="tx-tier-filter"
              className="select-input"
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value as 'ALL' | RiskTier)}
            >
              <option value="ALL">All Tiers</option>
              <option value="CRITICAL">Critical</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
          </div>

          <div className="filter-select">
            <label htmlFor="tx-typology-filter" className="field-label">
              Typology
            </label>
            <select
              id="tx-typology-filter"
              className="select-input"
              value={typologyFilter}
              onChange={(e) => setTypologyFilter(e.target.value)}
            >
              <option value="ALL">All Typologies</option>
              {typologies.map((typ) => (
                <option key={typ} value={typ}>
                  {typ}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-select">
            <label htmlFor="tx-channel-filter" className="field-label">
              Channel
            </label>
            <select
              id="tx-channel-filter"
              className="select-input"
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
            >
              <option value="ALL">All Channels</option>
              {channels.map((ch) => (
                <option key={ch} value={ch}>
                  {ch}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div className="virtual-table-wrap">
        <div
          ref={scrollRef}
          className="virtual-table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Transactions virtualised table. Click any row or press Enter to inspect sender entity case."
          onKeyDown={handleKeyDown}
        >
          <div className="virtual-grid-inner">
            <div className="virtual-header-row tx-grid-cols" role="row">
              <div className="virtual-header-cell" role="columnheader">
                Risk Tier
              </div>
              <div className="virtual-header-cell" role="columnheader">
                <button type="button" className="sort-btn" onClick={() => toggleSort('score')}>
                  Score <ArrowUpDown size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="virtual-header-cell" role="columnheader">
                <button type="button" className="sort-btn" onClick={() => toggleSort('date')}>
                  Date UTC <ArrowUpDown size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="virtual-header-cell" role="columnheader">
                From
              </div>
              <div className="virtual-header-cell" role="columnheader">
                To
              </div>
              <div className="virtual-header-cell" role="columnheader">
                <button type="button" className="sort-btn" onClick={() => toggleSort('amount')}>
                  USD Amount <ArrowUpDown size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="virtual-header-cell" role="columnheader">
                Channel
              </div>
              <div className="virtual-header-cell" role="columnheader">
                Typology
              </div>
              <div className="virtual-header-cell" role="columnheader">
                Rules
              </div>
            </div>

            {filtered.length === 0 ? (
              <div style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                No transactions match the selected filters.
              </div>
            ) : (
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: '100%',
                  position: 'relative',
                }}
              >
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const st = filtered[virtualRow.index];
                  return (
                    <div
                      key={`${st.tx.tx_id}-${st.tx.idx}`}
                      role="row"
                      aria-selected={virtualRow.index === activeIndex}
                      className={`virtual-body-row tx-grid-cols tier-line-${st.riskLevel}${virtualRow.index === activeIndex ? ' row-active-kbd' : ''}`}
                      style={{
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      onClick={() => {
                        setActiveIndex(virtualRow.index);
                        onSelectEntity(st.tx.from);
                      }}
                    >
                      <div className="virtual-cell" role="cell">
                        <RiskBadge tier={st.riskLevel} />
                      </div>
                      <div className="virtual-cell mono" role="cell" style={{ fontWeight: 700 }}>
                        {st.score.toFixed(1)}
                      </div>
                      <div className="virtual-cell mono" role="cell" style={{ fontSize: '0.74rem' }}>
                        {formatDateTime(st.tx.isoDate).slice(0, 16)}
                      </div>
                      <div className="virtual-cell" role="cell">
                        <span className="mono" title={st.tx.from} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {truncateAddress(st.tx.from, 8, 5)}
                        </span>
                        <CopyButton value={st.tx.from} label={`Copy sender ${st.tx.from}`} />
                      </div>
                      <div className="virtual-cell" role="cell">
                        <span className="mono" title={st.tx.to} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {truncateAddress(st.tx.to, 8, 5)}
                        </span>
                        <CopyButton value={st.tx.to} label={`Copy recipient ${st.tx.to}`} />
                      </div>
                      <div className="virtual-cell mono" role="cell">
                        {st.tx.isUnpriced ? (
                          <span className="badge risk-MEDIUM" title={`${st.tx.amount} ${st.tx.currency}`}>
                            Unpriced
                          </span>
                        ) : (
                          formatUsd(st.tx.amount_usd)
                        )}
                      </div>
                      <div className="virtual-cell" role="cell" style={{ textTransform: 'capitalize' }}>
                        {st.tx.channel}
                      </div>
                      <div className="virtual-cell" role="cell">
                        <span className={`typology-pill ${getTypologyTone(st.primaryTypology)}`}>
                          {st.primaryTypology}
                        </span>
                      </div>
                      <div className="virtual-cell" role="cell" style={{ gap: '0.2rem' }}>
                        {st.hits.slice(0, 2).map((h) => (
                          <span key={h.ruleId} className="rule-code-pill">
                            {h.code}
                          </span>
                        ))}
                        {st.hits.length > 2 && (
                          <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                            +{st.hits.length - 2}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        <div className="table-footer-bar">
          <span>
            Showing <strong>{filtered.length.toLocaleString()}</strong> of{' '}
            {transactions.length.toLocaleString()} transactions
          </span>
          <span>Click any row to open the sender&apos;s Entity Case & Ego-Network Graph</span>
        </div>
      </div>
    </section>
  );
};
