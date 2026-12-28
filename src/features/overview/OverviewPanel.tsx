import React, { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, ShieldCheck } from 'lucide-react';
import type { AnalysisResult, RuleId } from '../../core/types.ts';
import { formatNumber, formatPercent, formatUsd } from '../export/exporters.ts';

interface OverviewPanelProps {
  result: AnalysisResult;
  ruleNamesById: Record<string, { code: string; name: string }>;
  onJumpToTier: (tier: 'CRITICAL' | 'HIGH') => void;
}

export const OverviewPanel: React.FC<OverviewPanelProps> = ({
  result,
  ruleNamesById,
  onJumpToTier,
}) => {
  const [showQualityDetails, setShowQualityDetails] = useState(false);

  const { summary, quality } = result;
  const totalTx = Math.max(summary.totalTransactions, 1);
  const flaggedTxCount =
    summary.txTierCounts.CRITICAL +
    summary.txTierCounts.HIGH +
    summary.txTierCounts.MEDIUM;
  const criticalHighEntities =
    summary.entityTierCounts.CRITICAL + summary.entityTierCounts.HIGH;

  const topTypologies = useMemo(() => {
    return Object.entries(summary.typologyCounts)
      .filter(([name, count]) => count > 0 && name.toLowerCase() !== 'none' && name.toLowerCase() !== 'clean')
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  }, [summary.typologyCounts]);

  const maxTypologyCount = topTypologies[0]?.[1] ?? 1;

  const topRules = useMemo(() => {
    return Object.entries(summary.ruleHitCounts)
      .filter((entry): entry is [RuleId, number] => typeof entry[1] === 'number' && entry[1] > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  }, [summary.ruleHitCounts]);

  const maxRuleCount = topRules[0]?.[1] ?? 1;

  const maxDailyUsd = useMemo(() => {
    let max = 1;
    for (const bucket of summary.dailyTimeline) {
      if (bucket.totalUsd > max) max = bucket.totalUsd;
    }
    return max;
  }, [summary.dailyTimeline]);

  const timelineBars = summary.dailyTimeline.slice(-45);

  return (
    <section aria-label="Overview dashboard">
      {summary.truncationWarnings.length > 0 && (
        <div className="banner banner-warn" role="status">
          <div className="banner-body">
            <AlertTriangle size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>Operational safety caps applied</strong>
              <ul style={{ marginLeft: '1.1rem', marginTop: '0.25rem' }}>
                {summary.truncationWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      <div className="kpi-grid">
        <article className="glass-panel kpi-card kpi-gold">
          <div className="kpi-label">USD Volume Processed</div>
          <div className="kpi-value">{formatUsd(summary.totalVolumeUsd)}</div>
          <div className="kpi-sub">
            {formatNumber(summary.totalTransactions)} normalized txs ·{' '}
            {formatNumber(summary.totalEntities)} entities
            {quality.unpricedRowsCount > 0 && (
              <div style={{ marginTop: 6 }}>
                <span className="badge risk-MEDIUM">
                  {formatNumber(quality.unpricedRowsCount)} Unpriced Row
                  {quality.unpricedRowsCount === 1 ? '' : 's'}
                </span>
              </div>
            )}
          </div>
        </article>

        <article className="glass-panel kpi-card kpi-critical">
          <div className="kpi-label">Critical / High Entity Alerts</div>
          <div className="kpi-value">{formatNumber(criticalHighEntities)}</div>
          <div className="kpi-sub">
            {summary.entityTierCounts.CRITICAL} Critical · {summary.entityTierCounts.HIGH} High
            <div style={{ marginTop: 6 }}>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => onJumpToTier('CRITICAL')}
              >
                Inspect Critical Queue
              </button>
            </div>
          </div>
        </article>

        <article className="glass-panel kpi-card">
          <div className="kpi-label">Flagged Transactions</div>
          <div className="kpi-value">{formatNumber(flaggedTxCount)}</div>
          <div className="kpi-sub">
            {formatPercent(flaggedTxCount / totalTx)} of ledger (≥ score{' '}
            {summary.thresholds.medium})
          </div>
        </article>

        <article className="glass-panel kpi-card">
          <div className="kpi-label">Data Quality Score</div>
          <div className="kpi-value">{Math.round(quality.qualityScore)}/100</div>
          <div className="kpi-sub">
            {formatNumber(quality.validRows)} valid · {formatNumber(quality.rejectedRowsCount)}{' '}
            rejected
            <div style={{ marginTop: 6 }}>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => setShowQualityDetails((v) => !v)}
                aria-expanded={showQualityDetails}
              >
                {showQualityDetails ? (
                  <>
                    <ChevronUp size={14} aria-hidden="true" /> Hide Diagnostics
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} aria-hidden="true" /> View Diagnostics
                  </>
                )}
              </button>
            </div>
          </div>
        </article>
      </div>

      {showQualityDetails && (
        <div className="quality-details" role="region" aria-label="Data quality diagnostics">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.25rem', marginBottom: '0.75rem' }}>
            <span>
              <strong>Total Raw Rows:</strong> {formatNumber(quality.totalRawRows)}
            </span>
            <span>
              <strong>Unpriced Currencies:</strong>{' '}
              {quality.unpricedCurrencies.length > 0
                ? quality.unpricedCurrencies.join(', ')
                : 'None'}
            </span>
            <span>
              <strong>Duplicate Tx IDs:</strong> {formatNumber(quality.duplicateTxIds)}
            </span>
            <span>
              <strong>Synthetic Anon Endpoints:</strong>{' '}
              {formatNumber(quality.syntheticAnonEndpoints)}
            </span>
            <span>
              <strong>Ground-Truth Labels:</strong>{' '}
              {quality.hasGroundTruthLabels
                ? `Present (${formatNumber(quality.positiveLabelsCount)} positive)`
                : 'Not supplied'}
            </span>
          </div>

          {quality.warnings.length > 0 && (
            <ul style={{ marginLeft: '1.25rem', marginBottom: '0.75rem' }}>
              {quality.warnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          )}

          {quality.rejectedRowsSample.length > 0 && (
            <div>
              <strong>Rejected Row Sample (up to {quality.rejectedRowsSample.length}):</strong>
              <div className="mapping-preview-scroll">
                <table className="std-table">
                  <thead>
                    <tr>
                      <th scope="col">Row #</th>
                      <th scope="col">Reason</th>
                      <th scope="col">Raw Preview</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quality.rejectedRowsSample.slice(0, 10).map((rej, idx) => (
                      <tr key={idx}>
                        <td className="mono">{rej.rowNumber}</td>
                        <td>{rej.reason}</td>
                        <td className="mono" style={{ maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {JSON.stringify(rej.rawPreview)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Risk Tier Spectrum Bar */}
      <div className="glass-panel section-card" style={{ marginTop: '1.25rem' }}>
        <div className="section-card-header">
          <h3>Transaction Risk Tier Spectrum</h3>
          <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            Scan completed in {summary.durationMs.toFixed(0)} ms · Engine v{summary.engineVersion}
          </span>
        </div>
        <div
          className="spectrum-bar"
          role="img"
          aria-label={`Risk tier distribution: ${summary.txTierCounts.CRITICAL} critical, ${summary.txTierCounts.HIGH} high, ${summary.txTierCounts.MEDIUM} medium, ${summary.txTierCounts.LOW} low`}
        >
          {(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((tier) => {
            const pct = (summary.txTierCounts[tier] / totalTx) * 100;
            if (pct <= 0) return null;
            return (
              <div
                key={tier}
                style={{
                  width: `${pct}%`,
                  background: `var(--risk-${tier.toLowerCase()}-bar)`,
                }}
                title={`${tier}: ${summary.txTierCounts[tier]} (${pct.toFixed(1)}%)`}
              />
            );
          })}
        </div>
        <div className="spectrum-legend">
          {(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((tier) => (
            <span key={tier}>
              <span
                className="spectrum-dot"
                style={{ background: `var(--risk-${tier.toLowerCase()}-bar)` }}
              />
              {tier}: <strong>{formatNumber(summary.txTierCounts[tier])}</strong> (
              {formatPercent(summary.txTierCounts[tier] / totalTx)})
            </span>
          ))}
        </div>
      </div>

      {/* Daily Activity SVG Chart */}
      <div className="glass-panel section-card" style={{ marginTop: '1.25rem' }}>
        <div className="section-card-header">
          <h3>Daily Activity & Flagged USD Volume</h3>
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            Showing {timelineBars.length} most recent active day
            {timelineBars.length === 1 ? '' : 's'}
          </span>
        </div>
        {timelineBars.length === 0 ? (
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
            No timestamped daily activity available.
          </p>
        ) : (
          <svg
            viewBox="0 0 880 210"
            style={{ width: '100%', height: 210, display: 'block' }}
            role="img"
            aria-label="Bar chart showing daily total USD volume overlaid with flagged USD volume"
          >
            <line x1="48" y1="172" x2="862" y2="172" stroke="var(--border-strong)" strokeWidth="1" />
            <line x1="48" y1="16" x2="48" y2="172" stroke="var(--border-color)" strokeWidth="1" />
            <text x="42" y="24" textAnchor="end" fontSize="10" fill="var(--text-secondary)">
              {formatUsd(maxDailyUsd)}
            </text>
            <text x="42" y="172" textAnchor="end" fontSize="10" fill="var(--text-secondary)">
              $0
            </text>
            {timelineBars.map((bucket, idx) => {
              const slotW = 804 / Math.max(timelineBars.length, 1);
              const barW = Math.max(4, Math.min(28, slotW - 3));
              const x = 54 + idx * slotW + (slotW - barW) / 2;
              const totalH = (bucket.totalUsd / maxDailyUsd) * 152;
              const flaggedH = (bucket.flaggedUsd / maxDailyUsd) * 152;
              const showLabel =
                idx === 0 ||
                idx === timelineBars.length - 1 ||
                idx === Math.floor(timelineBars.length / 2);

              return (
                <g key={bucket.date}>
                  <title>{`${bucket.date}: Total ${formatUsd(bucket.totalUsd)} (${bucket.txCount} txs), Flagged ${formatUsd(bucket.flaggedUsd)} (${bucket.alertTxCount} alerts)`}</title>
                  <rect
                    x={x}
                    y={172 - totalH}
                    width={barW}
                    height={Math.max(totalH, 1)}
                    fill="var(--accent-color)"
                    opacity="0.28"
                    rx="1"
                  />
                  {bucket.flaggedUsd > 0 && (
                    <rect
                      x={x}
                      y={172 - flaggedH}
                      width={barW}
                      height={Math.max(flaggedH, 2)}
                      fill="var(--risk-critical-bar)"
                      rx="1"
                    />
                  )}
                  {showLabel && (
                    <text
                      x={x + barW / 2}
                      y="190"
                      textAnchor="middle"
                      fontSize="10"
                      fill="var(--text-secondary)"
                    >
                      {bucket.date.slice(5)}
                    </text>
                  )}
                </g>
              );
            })}
            <g transform="translate(650, 12)">
              <rect x="0" y="0" width="10" height="10" fill="var(--accent-color)" opacity="0.3" />
              <text x="15" y="9" fontSize="10" fill="var(--text-secondary)">
                Total Volume
              </text>
              <rect x="96" y="0" width="10" height="10" fill="var(--risk-critical-bar)" />
              <text x="111" y="9" fontSize="10" fill="var(--text-secondary)">
                Flagged Volume
              </text>
            </g>
          </svg>
        )}
      </div>

      {/* Top Typologies & Top Triggered Rules */}
      <div className="overview-two-col">
        <div className="glass-panel section-card">
          <div className="section-card-header">
            <h3>Top Triggered Typologies</h3>
          </div>
          {topTypologies.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem' }}>
              <ShieldCheck size={15} aria-hidden="true" style={{ verticalAlign: 'text-bottom' }} />{' '}
              No suspicious typologies detected under current configuration.
            </p>
          ) : (
            topTypologies.map(([name, count]) => (
              <div key={name} className="bar-row">
                <span>{name}</span>
                <div className="bar-track" aria-hidden="true">
                  <div
                    className="bar-fill gold"
                    style={{ width: `${Math.max((count / maxTypologyCount) * 100, 3)}%` }}
                  />
                </div>
                <span className="mono">{formatNumber(count)}</span>
              </div>
            ))
          )}
        </div>

        <div className="glass-panel section-card">
          <div className="section-card-header">
            <h3>Top Triggered Rules</h3>
          </div>
          {topRules.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem' }}>
              No deterministic rules triggered.
            </p>
          ) : (
            topRules.map(([ruleId, count]) => {
              const meta = ruleNamesById[ruleId];
              return (
                <div key={ruleId} className="bar-row">
                  <span>
                    <span className="rule-code-pill" style={{ marginRight: 6 }}>
                      {meta?.code ?? ruleId.slice(0, 3)}
                    </span>
                    {meta?.name ?? ruleId}
                  </span>
                  <div className="bar-track" aria-hidden="true">
                    <div
                      className="bar-fill danger"
                      style={{ width: `${Math.max((count / maxRuleCount) * 100, 3)}%` }}
                    />
                  </div>
                  <span className="mono">{formatNumber(count)}</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
};
