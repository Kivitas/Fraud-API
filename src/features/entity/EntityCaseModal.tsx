import React, { useEffect, useMemo, useState } from 'react';
import { FileJson, FileText, ShieldAlert } from 'lucide-react';
import { buildEgoGraph } from '../../core/graph/egoGraph.ts';
import type {
  AnalysisResult,
  DispositionStatus,
  EntityAlert,
  EntityReviewRecord,
  RuleDefinition,
} from '../../core/types.ts';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { RiskBadge } from '../../ui/RiskBadge.tsx';
import {
  exportEntityCaseHtml,
  exportEntityCaseJson,
  formatDateTime,
  formatUsd,
  getDispositionLabel,
  getTypologyTone,
  truncateAddress,
} from '../export/exporters.ts';
import { EgoNetworkGraph } from './EgoNetworkGraph.tsx';

interface EntityCaseModalProps {
  result: AnalysisResult;
  alert: EntityAlert;
  review: EntityReviewRecord | undefined;
  activeRules: readonly RuleDefinition[];
  onSaveReview: (next: EntityReviewRecord) => void;
  onPivotEntity: (address: string) => void;
  onClose: () => void;
}

const DISPOSITIONS: DispositionStatus[] = [
  'OPEN',
  'REVIEWED',
  'ESCALATED',
  'FALSE_POSITIVE',
  'CONFIRMED_FRAUD',
];

export const EntityCaseModal: React.FC<EntityCaseModalProps> = ({
  result,
  alert,
  review,
  activeRules,
  onSaveReview,
  onPivotEntity,
  onClose,
}) => {
  const [hops, setHops] = useState<1 | 2>(1);
  const [status, setStatus] = useState<DispositionStatus>(review?.status ?? 'OPEN');
  const [reviewer, setReviewer] = useState(review?.reviewer ?? '');
  const [notes, setNotes] = useState(review?.notes ?? '');
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setStatus(review?.status ?? 'OPEN');
    setReviewer(review?.reviewer ?? '');
    setNotes(review?.notes ?? '');
    setSavedNotice(false);
  }, [alert.address, review]);

  const egoGraph = useMemo(
    () => buildEgoGraph(result, alert.address, hops, 34),
    [result, alert.address, hops]
  );

  const supportingTxs = useMemo(() => {
    return alert.txIdxs
      .map((idx) => result.transactions[idx])
      .filter((st) => Boolean(st))
      .sort((a, b) => b.score - a.score || b.tx.ts - a.tx.ts)
      .slice(0, 60);
  }, [result, alert.txIdxs]);

  const sortedHits = useMemo(
    () => [...alert.hits].sort((a, b) => b.deltaScore - a.deltaScore || b.weight - a.weight),
    [alert.hits]
  );

  const maxDelta = Math.max(sortedHits[0]?.deltaScore ?? 1, 1);

  const currentReviewRecord: EntityReviewRecord = {
    address: alert.address,
    status,
    reviewer: reviewer.trim(),
    notes,
    updatedAtIso: review?.updatedAtIso ?? new Date().toISOString(),
  };

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    onSaveReview({
      address: alert.address,
      status,
      reviewer: reviewer.trim(),
      notes,
      updatedAtIso: new Date().toISOString(),
    });
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <Modal
      wide
      title="Entity Case & Network Inspector"
      subtitle={alert.address}
      onClose={onClose}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.75rem',
          marginBottom: '1rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
          <RiskBadge tier={alert.riskLevel} score={alert.score} />
          <span className={`typology-pill ${getTypologyTone(alert.primaryTypology)}`}>
            {alert.primaryTypology}
          </span>
          {alert.isSanctionedHit && (
            <span className="badge risk-CRITICAL">
              <ShieldAlert size={12} aria-hidden="true" /> Sanctions List Match
            </span>
          )}
          <CopyButton value={alert.address} label={`Copy entity address ${alert.address}`} />
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() =>
              exportEntityCaseJson(result, alert, currentReviewRecord, activeRules)
            }
          >
            <FileJson size={14} aria-hidden="true" />
            Download JSON Case Pack
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              exportEntityCaseHtml(result, alert, currentReviewRecord, activeRules)
            }
          >
            <FileText size={14} aria-hidden="true" />
            Download SAR-Support HTML
          </button>
        </div>
      </div>

      {/* Summary Metrics */}
      <div className="case-grid">
        <div className="case-stat">
          <div className="case-stat-label">Entity Score</div>
          <div className="case-stat-val">{alert.score.toFixed(1)} / 100</div>
        </div>
        <div className="case-stat">
          <div className="case-stat-label">Flagged / Total Txs</div>
          <div className="case-stat-val">
            {alert.flaggedTxCount} / {alert.txCount}
          </div>
        </div>
        <div className="case-stat">
          <div className="case-stat-label">Total USD Volume</div>
          <div className="case-stat-val">{formatUsd(alert.totalVolumeUsd)}</div>
        </div>
        <div className="case-stat">
          <div className="case-stat-label">In / Out USD</div>
          <div className="case-stat-val" style={{ fontSize: '0.95rem' }}>
            {formatUsd(alert.totalInUsd)} / {formatUsd(alert.totalOutUsd)}
          </div>
        </div>
        <div className="case-stat">
          <div className="case-stat-label">IF Anomaly Score</div>
          <div className="case-stat-val">{alert.anomalyScore.toFixed(3)}</div>
        </div>
        <div className="case-stat">
          <div className="case-stat-label">PageRank · Entropy</div>
          <div className="case-stat-val" style={{ fontSize: '0.95rem' }}>
            {alert.features.pageRank.toFixed(4)} · {alert.features.amountEntropy.toFixed(2)}
          </div>
        </div>
      </div>

      {/* Interactive SVG Ego-Network */}
      <EgoNetworkGraph
        graph={egoGraph}
        hops={hops}
        onChangeHops={setHops}
        onPivotEntity={onPivotEntity}
      />

      {/* Exact Noisy-OR Score Attribution */}
      <section style={{ marginBottom: '1.25rem' }} aria-label="Noisy-OR score attribution">
        <h3 style={{ fontSize: '1.1rem', marginBottom: '0.4rem' }}>
          Exact Noisy-OR Score Attribution
        </h3>
        <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.7rem' }}>
          Each row displays the rule&apos;s probability weight <code>w</code> and its exact
          marginal score contribution (<code>score_with − score_without</code> on a 0–100 scale).
        </p>
        {sortedHits.length === 0 ? (
          <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            No deterministic rules triggered for this entity.
          </p>
        ) : (
          sortedHits.map((hit) => (
            <div key={hit.ruleId} className="bar-row">
              <span>
                <span className="rule-code-pill" style={{ marginRight: 6 }}>
                  {hit.code}
                </span>
                {hit.name}{' '}
                <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                  (w={hit.weight.toFixed(2)})
                </span>
              </span>
              <div className="bar-track" aria-hidden="true">
                <div
                  className="bar-fill danger"
                  style={{
                    width: `${Math.max((Math.max(hit.deltaScore, 0) / maxDelta) * 100, 3)}%`,
                  }}
                />
              </div>
              <span className="mono" style={{ fontWeight: 600 }}>
                +{hit.deltaScore.toFixed(1)} pts
              </span>
            </div>
          ))
        )}
      </section>

      {/* Rule Evidence Narratives */}
      <section style={{ marginBottom: '1.25rem' }} aria-label="Rule evidence narratives">
        <h3 style={{ fontSize: '1.1rem', marginBottom: '0.6rem' }}>
          Rule Evidence Narratives ({sortedHits.length})
        </h3>
        {sortedHits.length === 0 ? (
          <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            No rule hits recorded.
          </p>
        ) : (
          sortedHits.map((hit) => (
            <article key={hit.ruleId} className="evidence-card">
              <div className="evidence-card-header">
                <div>
                  <span className="rule-code-pill" style={{ marginRight: 6 }}>
                    {hit.code}
                  </span>
                  <strong>{hit.name}</strong>
                </div>
                <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                  <RiskBadge tier={hit.severity} />
                  <span className="badge status-info">{hit.regulatorySource}</span>
                </div>
              </div>
              <p style={{ fontSize: '0.84rem', marginBottom: '0.35rem' }}>{hit.narrative}</p>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                Typology: <strong>{hit.typology}</strong>
                {hit.windowStartMs && hit.windowEndMs
                  ? ` · Window: ${formatDateTime(hit.windowStartMs)} → ${formatDateTime(hit.windowEndMs)}`
                  : ''}
                {hit.supportingTxIds.length > 0
                  ? ` · Supporting txs: ${hit.supportingTxIds.slice(0, 5).join(', ')}${hit.supportingTxIds.length > 5 ? ` (+${hit.supportingTxIds.length - 5})` : ''}`
                  : ''}
              </p>
            </article>
          ))
        )}
      </section>

      {/* Analyst Disposition & Notes */}
      <section
        className="glass-panel"
        style={{ padding: '1rem 1.15rem', marginBottom: '1.25rem' }}
        aria-label="Analyst case disposition"
      >
        <h3 style={{ fontSize: '1.1rem', marginBottom: '0.7rem' }}>
          Analyst Disposition & Investigation Notes
        </h3>
        <form onSubmit={handleSave}>
          <div className="case-form-grid">
            <div>
              <label htmlFor="case-disposition-select" className="field-label">
                Case Status
              </label>
              <select
                id="case-disposition-select"
                className="select-input"
                value={status}
                onChange={(e) => setStatus(e.target.value as DispositionStatus)}
              >
                {DISPOSITIONS.map((d) => (
                  <option key={d} value={d}>
                    {getDispositionLabel(d)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="case-reviewer-input" className="field-label">
                Reviewer Name
              </label>
              <input
                id="case-reviewer-input"
                type="text"
                className="text-input"
                placeholder="e.g. A. Patel (BSA Officer)"
                value={reviewer}
                onChange={(e) => setReviewer(e.target.value)}
              />
            </div>
          </div>
          <div style={{ marginBottom: '0.75rem' }}>
            <label htmlFor="case-notes-input" className="field-label">
              Investigation Notes
            </label>
            <textarea
              id="case-notes-input"
              className="textarea-input"
              placeholder="Document source-of-funds rationale, escalation findings, or false-positive justification…"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-sm">
              Save Disposition
            </button>
            {savedNotice && (
              <span className="badge status-verified" role="status">
                Saved to session
              </span>
            )}
            {review?.updatedAtIso && (
              <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                Last updated {formatDateTime(review.updatedAtIso)}
              </span>
            )}
          </div>
        </form>
      </section>

      {/* Supporting Transactions */}
      <section aria-label="Supporting transactions">
        <h3 style={{ fontSize: '1.1rem', marginBottom: '0.45rem' }}>
          Supporting Transactions (Showing {supportingTxs.length} of {alert.txIdxs.length})
        </h3>
        <div className="mapping-preview-scroll">
          <table className="std-table">
            <thead>
              <tr>
                <th scope="col">Score</th>
                <th scope="col">Date UTC</th>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">USD</th>
                <th scope="col">Channel</th>
                <th scope="col">Rules</th>
              </tr>
            </thead>
            <tbody>
              {supportingTxs.map((st) => {
                const otherParty =
                  st.tx.from === alert.address ? st.tx.to : st.tx.from;
                return (
                  <tr
                    key={`${st.tx.tx_id}-${st.tx.idx}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => onPivotEntity(otherParty)}
                    title={`Click to pivot to counterparty ${otherParty}`}
                  >
                    <td>
                      <RiskBadge tier={st.riskLevel} score={st.score} />
                    </td>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                      {formatDateTime(st.tx.isoDate).slice(0, 16)}
                    </td>
                    <td className="mono">{truncateAddress(st.tx.from, 7, 5)}</td>
                    <td className="mono">{truncateAddress(st.tx.to, 7, 5)}</td>
                    <td className="mono">
                      {st.tx.isUnpriced ? 'Unpriced' : formatUsd(st.tx.amount_usd)}
                    </td>
                    <td style={{ textTransform: 'capitalize' }}>{st.tx.channel}</td>
                    <td>
                      {st.hits.map((h) => h.code).join(', ') || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </Modal>
  );
};
