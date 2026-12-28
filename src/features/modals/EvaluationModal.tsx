import React from 'react';
import { Download, Info, ShieldCheck } from 'lucide-react';
import type { AnalysisResult } from '../../core/types.ts';
import { Modal } from '../../ui/Modal.tsx';
import {
  exportBtlAuditSampleCsv,
  formatNumber,
  formatPercent,
} from '../export/exporters.ts';

interface EvaluationModalProps {
  result: AnalysisResult | null;
  onLoadBenchmarkDemo: () => void;
  onClose: () => void;
}

export const EvaluationModal: React.FC<EvaluationModalProps> = ({
  result,
  onLoadBenchmarkDemo,
  onClose,
}) => {
  if (!result) {
    return (
      <Modal
        title="Evaluation & Below-The-Line Sampling"
        subtitle="Load a dataset to inspect live diagnostics or ground-truth evaluation"
        onClose={onClose}
      >
        <p style={{ marginBottom: '1rem', fontSize: '0.9rem' }}>
          No ledger has been analyzed yet. Upload a CSV/XLSX file or load the labelled benchmark
          ledger to view Precision, Recall, PR-AUC, Confusion Matrix, and BTL audit sampling.
        </p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            onClose();
            onLoadBenchmarkDemo();
          }}
        >
          <ShieldCheck size={16} aria-hidden="true" />
          Load Benchmark Ledger (With Ground-Truth Labels)
        </button>
      </Modal>
    );
  }

  const { evaluation, summary, quality } = result;
  const totalTx = Math.max(summary.totalTransactions, 1);
  const flaggedTx =
    summary.txTierCounts.CRITICAL +
    summary.txTierCounts.HIGH +
    summary.txTierCounts.MEDIUM;

  const prPoints = evaluation.prCurve
    .map((pt) => `${48 + pt.recall * 340},${172 - pt.precision * 150}`)
    .join(' ');

  return (
    <Modal
      wide
      title="Evaluation & Below-The-Line (BTL) Audit"
      subtitle={`Operating threshold score ≥ ${evaluation.thresholdScore} · Ground-truth labels strictly isolated from scoring`}
      onClose={onClose}
    >
      {!evaluation.available ? (
        <div>
          <div className="banner banner-info">
            <div className="banner-body">
              <Info size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Ground-truth evaluation unavailable for this ledger</strong>
                <p style={{ marginTop: 4 }}>
                  {evaluation.reasonIfUnavailable ??
                    'Precision, Recall, F1, and PR-AUC require independent confirmed fraud/SAR labels (0/1). Fraud Sentinel refuses to fabricate synthetic accuracy scores on unlabelled production data.'}
                </p>
              </div>
            </div>
          </div>

          <div className="kpi-grid" style={{ marginTop: '1rem' }}>
            <div className="glass-panel kpi-card kpi-gold">
              <div className="kpi-label">Live Alert Rate</div>
              <div className="kpi-value">{formatPercent(flaggedTx / totalTx)}</div>
              <div className="kpi-sub">
                {formatNumber(flaggedTx)} of {formatNumber(summary.totalTransactions)} txs flagged
              </div>
            </div>
            <div className="glass-panel kpi-card">
              <div className="kpi-label">Data Quality Score</div>
              <div className="kpi-value">{Math.round(quality.qualityScore)}/100</div>
              <div className="kpi-sub">
                {formatNumber(quality.unpricedRowsCount)} unpriced ·{' '}
                {formatNumber(quality.rejectedRowsCount)} rejected
              </div>
            </div>
            <div className="glass-panel kpi-card">
              <div className="kpi-label">BTL Audit Sample</div>
              <div className="kpi-value">{evaluation.btlSampleTxIdxs.length}</div>
              <div className="kpi-sub">Deterministic seeded sample below threshold</div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '1rem' }}>
            <button
              type="button"
              className="btn"
              onClick={() => {
                onClose();
                onLoadBenchmarkDemo();
              }}
            >
              <ShieldCheck size={16} aria-hidden="true" />
              Load Benchmark Ledger (With Ground-Truth Labels)
            </button>
            {evaluation.btlSampleTxIdxs.length > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => exportBtlAuditSampleCsv(result)}
              >
                <Download size={16} aria-hidden="true" />
                Export Below-The-Line (BTL) Audit Sample ({evaluation.btlSampleTxIdxs.length} rows)
              </button>
            )}
          </div>
        </div>
      ) : (
        <div>
          <div className="kpi-grid">
            <div className="glass-panel kpi-card kpi-gold">
              <div className="kpi-label">PR-AUC</div>
              <div className="kpi-value">{evaluation.prAuc.toFixed(3)}</div>
              <div className="kpi-sub">
                Recall@Top1%: {formatPercent(evaluation.recallAtTop1Pct)} · Top5%:{' '}
                {formatPercent(evaluation.recallAtTop5Pct)}
              </div>
            </div>
            <div className="glass-panel kpi-card">
              <div className="kpi-label">Precision</div>
              <div className="kpi-value">{formatPercent(evaluation.precision)}</div>
              <div className="kpi-sub">FPR: {formatPercent(evaluation.fpr, 2)}</div>
            </div>
            <div className="glass-panel kpi-card">
              <div className="kpi-label">Recall</div>
              <div className="kpi-value">{formatPercent(evaluation.recall)}</div>
              <div className="kpi-sub">{formatNumber(quality.positiveLabelsCount)} positives</div>
            </div>
            <div className="glass-panel kpi-card">
              <div className="kpi-label">F1 Score</div>
              <div className="kpi-value">{evaluation.f1.toFixed(3)}</div>
              <div className="kpi-sub">Threshold ≥ {evaluation.thresholdScore}</div>
            </div>
          </div>

          <div className="overview-two-col">
            <div className="glass-panel section-card">
              <h3 style={{ marginBottom: '0.75rem' }}>Confusion Matrix</h3>
              <div className="confusion-grid">
                <div className="cm-cell" style={{ borderColor: 'var(--status-verified-border)' }}>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                    TRUE POSITIVE (TP)
                  </span>
                  <strong>{formatNumber(evaluation.tp)}</strong>
                </div>
                <div className="cm-cell" style={{ borderColor: 'var(--risk-high-border)' }}>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                    FALSE POSITIVE (FP)
                  </span>
                  <strong>{formatNumber(evaluation.fp)}</strong>
                </div>
                <div className="cm-cell" style={{ borderColor: 'var(--risk-critical-border)' }}>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                    FALSE NEGATIVE (FN)
                  </span>
                  <strong>{formatNumber(evaluation.fn)}</strong>
                </div>
                <div className="cm-cell">
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                    TRUE NEGATIVE (TN)
                  </span>
                  <strong>{formatNumber(evaluation.tn)}</strong>
                </div>
              </div>
              <div style={{ marginTop: '1rem' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => exportBtlAuditSampleCsv(result)}
                  disabled={evaluation.btlSampleTxIdxs.length === 0}
                >
                  <Download size={14} aria-hidden="true" />
                  Export Below-The-Line (BTL) Audit Sample ({evaluation.btlSampleTxIdxs.length}{' '}
                  rows)
                </button>
              </div>
            </div>

            <div className="glass-panel section-card">
              <h3 style={{ marginBottom: '0.5rem' }}>Precision-Recall Curve</h3>
              <svg
                viewBox="0 0 420 205"
                style={{ width: '100%', height: 205, display: 'block' }}
                role="img"
                aria-label={`Precision-Recall curve with area ${evaluation.prAuc.toFixed(3)}`}
              >
                <line x1="48" y1="22" x2="48" y2="172" stroke="var(--border-strong)" />
                <line x1="48" y1="172" x2="388" y2="172" stroke="var(--border-strong)" />
                <text x="42" y="26" textAnchor="end" fontSize="10" fill="var(--text-secondary)">
                  1.0
                </text>
                <text x="42" y="172" textAnchor="end" fontSize="10" fill="var(--text-secondary)">
                  0.0
                </text>
                <text x="218" y="196" textAnchor="middle" fontSize="10" fill="var(--text-secondary)">
                  Recall (0.0 → 1.0)
                </text>
                <text x="14" y="98" textAnchor="middle" fontSize="10" fill="var(--text-secondary)" transform="rotate(-90 14 98)">
                  Precision
                </text>
                {prPoints && (
                  <polyline
                    fill="none"
                    stroke="var(--accent-gold)"
                    strokeWidth="2.5"
                    points={prPoints}
                  />
                )}
                {evaluation.prCurve.map((pt, i) => (
                  <circle
                    key={i}
                    cx={48 + pt.recall * 340}
                    cy={172 - pt.precision * 150}
                    r="2.8"
                    fill="var(--accent-color)"
                  >
                    <title>{`Threshold ${pt.threshold}: Precision ${(pt.precision * 100).toFixed(1)}%, Recall ${(pt.recall * 100).toFixed(1)}%, Alert Rate ${(pt.alertRate * 100).toFixed(1)}%`}</title>
                  </circle>
                ))}
              </svg>
            </div>
          </div>

          <section style={{ marginTop: '1.25rem' }} aria-label="Per-rule precision table">
            <h3 style={{ fontSize: '1.08rem', marginBottom: '0.5rem' }}>Per-Rule Precision</h3>
            <div className="mapping-preview-scroll">
              <table className="std-table">
                <thead>
                  <tr>
                    <th scope="col">Code</th>
                    <th scope="col">Rule</th>
                    <th scope="col">Total Hits</th>
                    <th scope="col">True Positives</th>
                    <th scope="col">Precision</th>
                  </tr>
                </thead>
                <tbody>
                  {evaluation.perRulePrecision.map((row) => (
                    <tr key={row.ruleId}>
                      <td>
                        <span className="rule-code-pill">{row.code}</span>
                      </td>
                      <td>{row.name}</td>
                      <td className="mono">{formatNumber(row.hits)}</td>
                      <td className="mono">{formatNumber(row.truePositives)}</td>
                      <td className="mono">{formatPercent(row.precision)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </Modal>
  );
};
