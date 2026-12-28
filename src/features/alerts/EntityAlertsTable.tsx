import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowUpDown, Search } from 'lucide-react';
import type {
  DispositionStatus,
  EntityAlert,
  EntityReviewRecord,
  RiskTier,
} from '../../core/types.ts';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { RiskBadge } from '../../ui/RiskBadge.tsx';
import {
  formatUsd,
  getDispositionLabel,
  getTypologyTone,
  truncateAddress,
} from '../export/exporters.ts';

interface EntityAlertsTableProps {
  alerts: EntityAlert[];
  reviews: Record<string, EntityReviewRecord>;
  initialTierFilter?: 'ALL' | RiskTier;
  onSelectEntity: (address: string) => void;
  onQuickDisposition: (address: string, status: DispositionStatus) => void;
}

type SortKey = 'score' | 'volume' | 'flagged' | 'anomaly';

const DISPOSITION_OPTIONS: DispositionStatus[] = [
  'OPEN',
  'REVIEWED',
  'ESCALATED',
  'FALSE_POSITIVE',
  'CONFIRMED_FRAUD',
];

export const EntityAlertsTable: React.FC<EntityAlertsTableProps> = ({
  alerts,
  reviews,
  initialTierFilter = 'ALL',
  onSelectEntity,
  onQuickDisposition,
}) => {
  const [rawSearch, setRawSearch] = useState('');
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'ALL' | RiskTier>(initialTierFilter);
  const [typologyFilter, setTypologyFilter] = useState('ALL');
  const [dispositionFilter, setDispositionFilter] = useState<'ALL' | DispositionStatus>('ALL');
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [activeIndex, setActiveIndex] = useState<number>(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setTierFilter(initialTierFilter);
  }, [initialTierFilter]);

  useEffect(() => {
    const id = window.setTimeout(() => setSearch(rawSearch.trim().toLowerCase()), 180);
    return () => window.clearTimeout(id);
  }, [rawSearch]);

  const typologyOptions = useMemo(() => {
    const set = new Set<string>();
    for (const a of alerts) {
      if (a.primaryTypology) set.add(a.primaryTypology);
    }
    return Array.from(set).sort();
  }, [alerts]);

  const filteredAlerts = useMemo(() => {
    const out = alerts.filter((alert) => {
      if (tierFilter !== 'ALL' && alert.riskLevel !== tierFilter) return false;
      if (typologyFilter !== 'ALL' && alert.primaryTypology !== typologyFilter) return false;
      const disp = reviews[alert.address]?.status ?? 'OPEN';
      if (dispositionFilter !== 'ALL' && disp !== dispositionFilter) return false;
      if (search) {
        const hitText = `${alert.address} ${alert.primaryTypology} ${alert.typologies.join(' ')} ${alert.triggeredRules.join(' ')}`.toLowerCase();
        if (!hitText.includes(search)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      let diff = 0;
      if (sortKey === 'score') diff = a.score - b.score;
      else if (sortKey === 'volume') diff = a.totalVolumeUsd - b.totalVolumeUsd;
      else if (sortKey === 'flagged') diff = a.flaggedTxCount - b.flaggedTxCount;
      else diff = a.anomalyScore - b.anomalyScore;
      if (diff === 0) diff = a.address.localeCompare(b.address);
      return sortDir === 'desc' ? -diff : diff;
    });
    return out;
  }, [alerts, reviews, tierFilter, typologyFilter, dispositionFilter, search, sortKey, sortDir]);

  useEffect(() => {
    setActiveIndex((prev) => Math.min(prev, Math.max(filteredAlerts.length - 1, 0)));
  }, [filteredAlerts.length]);

  const rowVirtualizer = useVirtualizer({
    count: filteredAlerts.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 52,
    overscan: 12,
  });

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') {
      return;
    }
    if (filteredAlerts.length === 0) return;

    if (event.key === 'j' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = Math.min(activeIndex + 1, filteredAlerts.length - 1);
      setActiveIndex(next);
      rowVirtualizer.scrollToIndex(next, { align: 'auto' });
    } else if (event.key === 'k' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(activeIndex - 1, 0);
      setActiveIndex(next);
      rowVirtualizer.scrollToIndex(next, { align: 'auto' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onSelectEntity(filteredAlerts[activeIndex].address);
    } else if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      onQuickDisposition(filteredAlerts[activeIndex].address, 'REVIEWED');
    } else if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      onQuickDisposition(filteredAlerts[activeIndex].address, 'FALSE_POSITIVE');
    }
  };

  return (
    <section aria-label="Entity alerts queue">
      <div className="table-toolbar">
        <div className="toolbar-filters">
          <div className="search-box">
            <label htmlFor="entity-search" className="field-label">
              Search Entity / Rule
            </label>
            <div style={{ position: 'relative' }}>
              <Search size={15} className="search-box-icon" aria-hidden="true" />
              <input
                id="entity-search"
                type="search"
                className="text-input"
                placeholder="Address, rule code, typology…"
                value={rawSearch}
                onChange={(e) => setRawSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="filter-select">
            <label htmlFor="entity-tier-filter" className="field-label">
              Risk Tier
            </label>
            <select
              id="entity-tier-filter"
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
            <label htmlFor="entity-typology-filter" className="field-label">
              Typology
            </label>
            <select
              id="entity-typology-filter"
              className="select-input"
              value={typologyFilter}
              onChange={(e) => setTypologyFilter(e.target.value)}
            >
              <option value="ALL">All Typologies</option>
              {typologyOptions.map((typ) => (
                <option key={typ} value={typ}>
                  {typ}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-select">
            <label htmlFor="entity-disposition-filter" className="field-label">
              Disposition
            </label>
            <select
              id="entity-disposition-filter"
              className="select-input"
              value={dispositionFilter}
              onChange={(e) => setDispositionFilter(e.target.value as 'ALL' | DispositionStatus)}
            >
              <option value="ALL">All Statuses</option>
              {DISPOSITION_OPTIONS.map((status) => (
                <option key={status} value={status}>
                  {getDispositionLabel(status)}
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
          aria-label="Entity alerts virtualised table. Press j or k to navigate rows, Enter to open case, r to mark Reviewed, f to mark False Positive."
          onKeyDown={handleKeyDown}
        >
          <div className="virtual-grid-inner">
            <div className="virtual-header-row alerts-grid-cols" role="row">
              <div className="virtual-header-cell" role="columnheader">
                Risk Tier
              </div>
              <div className="virtual-header-cell" role="columnheader">
                <button type="button" className="sort-btn" onClick={() => toggleSort('score')}>
                  Score <ArrowUpDown size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="virtual-header-cell" role="columnheader">
                Entity Address
              </div>
              <div className="virtual-header-cell" role="columnheader">
                Primary Typology
              </div>
              <div className="virtual-header-cell" role="columnheader">
                Rules
              </div>
              <div className="virtual-header-cell" role="columnheader">
                <button type="button" className="sort-btn" onClick={() => toggleSort('flagged')}>
                  Flagged <ArrowUpDown size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="virtual-header-cell" role="columnheader">
                <button type="button" className="sort-btn" onClick={() => toggleSort('volume')}>
                  Volume USD <ArrowUpDown size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="virtual-header-cell" role="columnheader">
                <button type="button" className="sort-btn" onClick={() => toggleSort('anomaly')}>
                  IF Score <ArrowUpDown size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="virtual-header-cell" role="columnheader">
                Disposition
              </div>
            </div>

            {filteredAlerts.length === 0 ? (
              <div style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                No entities match the selected filters.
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
                  const alert = filteredAlerts[virtualRow.index];
                  const reviewStatus = reviews[alert.address]?.status ?? 'OPEN';
                  const ruleCodes = alert.triggeredRules.slice(0, 3).map((r) => r.slice(0, 3));
                  const extraRules = alert.triggeredRules.length - ruleCodes.length;
                  const extraTyp = alert.typologies.length - 1;

                  return (
                    <div
                      key={alert.address}
                      role="row"
                      aria-selected={virtualRow.index === activeIndex}
                      className={`virtual-body-row alerts-grid-cols tier-line-${alert.riskLevel}${virtualRow.index === activeIndex ? ' row-active-kbd' : ''}`}
                      style={{
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      onClick={() => {
                        setActiveIndex(virtualRow.index);
                        onSelectEntity(alert.address);
                      }}
                    >
                      <div className="virtual-cell" role="cell">
                        <RiskBadge tier={alert.riskLevel} />
                      </div>
                      <div className="virtual-cell mono" role="cell" style={{ fontWeight: 700 }}>
                        {alert.score.toFixed(1)}
                      </div>
                      <div className="virtual-cell" role="cell">
                        <span className="mono" title={alert.address} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {truncateAddress(alert.address, 10, 6)}
                        </span>
                        <CopyButton value={alert.address} label={`Copy address ${alert.address}`} />
                      </div>
                      <div className="virtual-cell" role="cell">
                        <span className={`typology-pill ${getTypologyTone(alert.primaryTypology)}`}>
                          {alert.primaryTypology}
                        </span>
                        {extraTyp > 0 && (
                          <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                            +{extraTyp}
                          </span>
                        )}
                      </div>
                      <div className="virtual-cell" role="cell" style={{ gap: '0.25rem' }}>
                        {ruleCodes.length === 0 ? (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        ) : (
                          ruleCodes.map((code) => (
                            <span key={code} className="rule-code-pill">
                              {code}
                            </span>
                          ))
                        )}
                        {extraRules > 0 && (
                          <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                            +{extraRules}
                          </span>
                        )}
                      </div>
                      <div className="virtual-cell mono" role="cell">
                        {alert.flaggedTxCount}/{alert.txCount}
                      </div>
                      <div className="virtual-cell mono" role="cell">
                        {formatUsd(alert.totalVolumeUsd)}
                      </div>
                      <div className="virtual-cell mono" role="cell">
                        {alert.anomalyScore.toFixed(2)}
                      </div>
                      <div
                        className="virtual-cell"
                        role="cell"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <select
                          aria-label={`Disposition for ${alert.address}`}
                          className="select-input"
                          style={{ minHeight: 30, fontSize: '0.76rem', padding: '0.2rem 0.45rem' }}
                          value={reviewStatus}
                          onChange={(e) =>
                            onQuickDisposition(alert.address, e.target.value as DispositionStatus)
                          }
                        >
                          {DISPOSITION_OPTIONS.map((status) => (
                            <option key={status} value={status}>
                              {getDispositionLabel(status)}
                            </option>
                          ))}
                        </select>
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
            Showing <strong>{filteredAlerts.length.toLocaleString()}</strong> of{' '}
            {alerts.length.toLocaleString()} entities
          </span>
          <span>
            Keyboard shortcuts (focus table): <code>j/k</code> move · <code>Enter</code> inspect ·{' '}
            <code>r</code> Reviewed · <code>f</code> False Positive
          </span>
        </div>
      </div>
    </section>
  );
};
