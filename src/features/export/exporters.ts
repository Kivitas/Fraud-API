import type { Row } from 'write-excel-file/browser';
import { escapeCsvCell } from '../../core/normalize/csvSanitize.ts';
import { ENGINE_NAME, ENGINE_VERSION, LEGAL_DISCLAIMER } from '../../core/version.ts';
import type {
  AnalysisResult,
  DispositionStatus,
  EntityAlert,
  EntityReviewRecord,
  RuleDefinition,
} from '../../core/types.ts';

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'Unpriced';
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  }).format(value);
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return new Intl.NumberFormat('en-US').format(value);
}

export function formatPercent(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '0%';
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatDateShort(isoOrMs: string | number | null): string {
  if (isoOrMs === null) return '—';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return String(isoOrMs);
  return d.toISOString().slice(0, 10);
}

export function formatDateTime(isoOrMs: string | number | null): string {
  if (isoOrMs === null) return '—';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return String(isoOrMs);
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function truncateAddress(address: string, head = 8, tail = 6): string {
  if (address.length <= head + tail + 3) return address;
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

export function getTypologyTone(typology: string): string {
  const t = typology.toLowerCase();
  if (t.includes('sanction')) return 'typology-sanctions';
  if (t.includes('mixer') || t.includes('tumbl') || t.includes('privacy')) return 'typology-mixer';
  if (t.includes('struct') || t.includes('smurf') || t.includes('round')) return 'typology-structuring';
  if (
    t.includes('layer') ||
    t.includes('pass') ||
    t.includes('fan') ||
    t.includes('peel') ||
    t.includes('chain') ||
    t.includes('velocity') ||
    t.includes('dormant') ||
    t.includes('trip') ||
    t.includes('mule') ||
    t.includes('anomal')
  ) {
    return 'typology-layering';
  }
  if (t === 'none' || t === 'clean' || t === 'low risk') return 'typology-clean';
  return '';
}

export function getDispositionLabel(status: DispositionStatus): string {
  switch (status) {
    case 'OPEN':
      return 'Open';
    case 'REVIEWED':
      return 'Reviewed';
    case 'ESCALATED':
      return 'Escalated';
    case 'FALSE_POSITIVE':
      return 'False Positive';
    case 'CONFIRMED_FRAUD':
      return 'Confirmed Fraud';
    default:
      return status;
  }
}

export function escapeHtml(raw: unknown): string {
  const str = String(raw ?? '');
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sanitizeFilename(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toCsvLine(values: unknown[]): string {
  return values.map((v) => escapeCsvCell(v)).join(',');
}

export function buildFlaggedAlertsCsv(
  result: AnalysisResult,
  reviews: Record<string, EntityReviewRecord>
): string {
  const headers = [
    'Entity Address',
    'Risk Tier',
    'Score (0-100)',
    'Primary Typology',
    'All Typologies',
    'Triggered Rules',
    'Flagged Txs',
    'Total Txs',
    'Total Volume USD',
    'Total In USD',
    'Total Out USD',
    'IF Anomaly Score',
    'Sanctioned Hit',
    'Disposition',
    'Reviewer',
    'Notes',
    'First Seen',
    'Last Seen',
  ];

  const rows = result.entityAlerts
    .filter((a) => a.riskLevel !== 'LOW')
    .map((alert) => {
      const review = reviews[alert.address];
      return toCsvLine([
        alert.address,
        alert.riskLevel,
        Number(alert.score.toFixed(2)),
        alert.primaryTypology,
        alert.typologies.join('; '),
        alert.triggeredRules.join('; '),
        alert.flaggedTxCount,
        alert.txCount,
        Number(alert.totalVolumeUsd.toFixed(2)),
        Number(alert.totalInUsd.toFixed(2)),
        Number(alert.totalOutUsd.toFixed(2)),
        Number(alert.anomalyScore.toFixed(4)),
        alert.isSanctionedHit ? 'YES' : 'NO',
        review?.status ?? 'OPEN',
        review?.reviewer ?? '',
        review?.notes ?? '',
        alert.firstSeenIso,
        alert.lastSeenIso,
      ]);
    });

  return [toCsvLine(headers), ...rows].join('\r\n');
}

export function exportFlaggedAlertsCsv(
  result: AnalysisResult,
  reviews: Record<string, EntityReviewRecord>
): void {
  const csv = buildFlaggedAlertsCsv(result, reviews);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  triggerDownload(blob, `fraud_sentinel_flagged_alerts_${todayStamp()}.csv`);
}

export function exportFullLedgerCsv(
  result: AnalysisResult,
  reviews: Record<string, EntityReviewRecord>
): void {
  const headers = [
    'Tx ID',
    'Raw Row',
    'Timestamp UTC',
    'From',
    'To',
    'Amount',
    'Currency',
    'Amount USD',
    'Unpriced',
    'Channel',
    'Platform',
    'Country',
    'Score (0-100)',
    'Risk Tier',
    'Primary Typology',
    'Triggered Rules',
    'IF Anomaly Score',
    'From Disposition',
    'To Disposition',
  ];

  const rows = result.transactions.map((st) => {
    const { tx } = st;
    return toCsvLine([
      tx.tx_id,
      tx.rawRowNumber,
      tx.isoDate,
      tx.from,
      tx.to,
      tx.amount,
      tx.currency,
      tx.amount_usd === null ? '' : Number(tx.amount_usd.toFixed(2)),
      tx.isUnpriced ? 'YES' : 'NO',
      tx.channel,
      tx.platform,
      tx.country,
      Number(st.score.toFixed(2)),
      st.riskLevel,
      st.primaryTypology,
      st.hits.map((h) => h.code).join('; '),
      Number(st.anomalyScore.toFixed(4)),
      reviews[tx.from]?.status ?? 'OPEN',
      reviews[tx.to]?.status ?? 'OPEN',
    ]);
  });

  const csv = [toCsvLine(headers), ...rows].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  triggerDownload(blob, `fraud_sentinel_full_ledger_${todayStamp()}.csv`);
}

export async function exportAlertsXlsx(
  result: AnalysisResult,
  reviews: Record<string, EntityReviewRecord>
): Promise<void> {
  const entityHeaderRow: Row = [
    'Entity Address',
    'Risk Tier',
    'Score',
    'Primary Typology',
    'Triggered Rules',
    'Flagged Txs',
    'Total Txs',
    'Total Volume USD',
    'IF Anomaly',
    'Disposition',
    'Reviewer',
    'Notes',
  ].map((value) => ({ value, fontWeight: 'bold' as const }));

  const entityRows: Row[] = result.entityAlerts
    .filter((a) => a.riskLevel !== 'LOW')
    .slice(0, 50_000)
    .map((alert) => {
      const review = reviews[alert.address];
      return [
        escapeCsvCell(alert.address),
        alert.riskLevel,
        Number(alert.score.toFixed(2)),
        escapeCsvCell(alert.primaryTypology),
        alert.triggeredRules.join('; '),
        alert.flaggedTxCount,
        alert.txCount,
        Number(alert.totalVolumeUsd.toFixed(2)),
        Number(alert.anomalyScore.toFixed(4)),
        review?.status ?? 'OPEN',
        escapeCsvCell(review?.reviewer ?? ''),
        escapeCsvCell(review?.notes ?? ''),
      ];
    });

  const txHeaderRow: Row = [
    'Tx ID',
    'Timestamp UTC',
    'From',
    'To',
    'Amount',
    'Currency',
    'Amount USD',
    'Channel',
    'Risk Tier',
    'Score',
    'Primary Typology',
    'Rules',
  ].map((value) => ({ value, fontWeight: 'bold' as const }));

  const flaggedTxRows: Row[] = result.transactions
    .filter((st) => st.riskLevel !== 'LOW')
    .slice(0, 50_000)
    .map((st) => [
      escapeCsvCell(st.tx.tx_id),
      st.tx.isoDate,
      escapeCsvCell(st.tx.from),
      escapeCsvCell(st.tx.to),
      st.tx.amount,
      escapeCsvCell(st.tx.currency),
      st.tx.amount_usd === null ? null : Number(st.tx.amount_usd.toFixed(2)),
      st.tx.channel,
      st.riskLevel,
      Number(st.score.toFixed(2)),
      escapeCsvCell(st.primaryTypology),
      st.hits.map((h) => h.code).join('; '),
    ]);

  const filename = `fraud_sentinel_alerts_${todayStamp()}.xlsx`;
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  await writeXlsxFile(
    [
      {
        sheet: 'Entity Alerts',
        data: [entityHeaderRow, ...entityRows],
        columns: [
          { width: 32 },
          { width: 12 },
          { width: 10 },
          { width: 24 },
          { width: 28 },
          { width: 12 },
          { width: 10 },
          { width: 16 },
          { width: 12 },
          { width: 16 },
          { width: 18 },
          { width: 36 },
        ],
      },
      {
        sheet: 'Flagged Transactions',
        data: [txHeaderRow, ...flaggedTxRows],
        columns: [
          { width: 20 },
          { width: 22 },
          { width: 28 },
          { width: 28 },
          { width: 14 },
          { width: 10 },
          { width: 14 },
          { width: 12 },
          { width: 12 },
          { width: 10 },
          { width: 24 },
          { width: 24 },
        ],
      },
    ],
    {}
  ).toFile(filename);
}

export function exportBtlAuditSampleCsv(result: AnalysisResult): void {
  const headers = [
    'Tx ID',
    'Timestamp UTC',
    'From',
    'To',
    'Amount',
    'Currency',
    'Amount USD',
    'Channel',
    'Score (0-100)',
    'Risk Tier',
    'Primary Typology',
    'Rules Triggered',
    'IF Anomaly Score',
  ];

  const rows = result.evaluation.btlSampleTxIdxs
    .map((idx) => result.transactions[idx])
    .filter((st) => Boolean(st))
    .map((st) =>
      toCsvLine([
        st.tx.tx_id,
        st.tx.isoDate,
        st.tx.from,
        st.tx.to,
        st.tx.amount,
        st.tx.currency,
        st.tx.amount_usd === null ? '' : Number(st.tx.amount_usd.toFixed(2)),
        st.tx.channel,
        Number(st.score.toFixed(2)),
        st.riskLevel,
        st.primaryTypology,
        st.hits.map((h) => h.code).join('; '),
        Number(st.anomalyScore.toFixed(4)),
      ])
    );

  const csv = [toCsvLine(headers), ...rows].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  triggerDownload(blob, `fraud_sentinel_btl_sample_${todayStamp()}.csv`);
}

export function buildEntityCasePack(
  result: AnalysisResult,
  alert: EntityAlert,
  review: EntityReviewRecord | undefined,
  activeRules: readonly RuleDefinition[]
): Record<string, unknown> {
  const supportingTxs = alert.txIdxs
    .map((idx) => result.transactions[idx])
    .filter((st) => Boolean(st))
    .map((st) => ({
      tx_id: st.tx.tx_id,
      rawRowNumber: st.tx.rawRowNumber,
      isoDate: st.tx.isoDate,
      from: st.tx.from,
      to: st.tx.to,
      amount: st.tx.amount,
      currency: st.tx.currency,
      amount_usd: st.tx.amount_usd,
      isUnpriced: st.tx.isUnpriced,
      channel: st.tx.channel,
      platform: st.tx.platform,
      country: st.tx.country,
      score: Number(st.score.toFixed(4)),
      riskLevel: st.riskLevel,
      primaryTypology: st.primaryTypology,
      anomalyScore: Number(st.anomalyScore.toFixed(4)),
      hitCodes: st.hits.map((h) => h.code),
    }));

  return {
    schema: 'fraud-sentinel.case-pack.v1',
    generatedAtIso: new Date().toISOString(),
    disclaimer: LEGAL_DISCLAIMER,
    provenance: {
      engineName: ENGINE_NAME,
      engineVersion: ENGINE_VERSION,
      analyzedAtIso: result.summary.analyzedAtIso,
      inputSha256: result.summary.inputSha256 ?? null,
      jurisdiction: result.summary.config.jurisdiction,
      profile: result.summary.config.profile,
      seed: result.summary.config.seed,
      thresholds: result.summary.thresholds,
      screeningLists: result.summary.listsMeta,
    },
    entity: {
      address: alert.address,
      riskLevel: alert.riskLevel,
      score: Number(alert.score.toFixed(4)),
      primaryTypology: alert.primaryTypology,
      typologies: alert.typologies,
      triggeredRules: alert.triggeredRules,
      isSanctionedHit: alert.isSanctionedHit,
      anomalyScore: Number(alert.anomalyScore.toFixed(4)),
      txCount: alert.txCount,
      flaggedTxCount: alert.flaggedTxCount,
      totalInUsd: Number(alert.totalInUsd.toFixed(2)),
      totalOutUsd: Number(alert.totalOutUsd.toFixed(2)),
      totalVolumeUsd: Number(alert.totalVolumeUsd.toFixed(2)),
      firstSeenIso: alert.firstSeenIso,
      lastSeenIso: alert.lastSeenIso,
      graphFeatures: alert.features,
    },
    disposition: review ?? {
      address: alert.address,
      status: 'OPEN',
      reviewer: '',
      notes: '',
      updatedAtIso: new Date().toISOString(),
    },
    ruleEvidence: alert.hits,
    activeRuleParameters: activeRules.filter((r) =>
      alert.triggeredRules.includes(r.id)
    ),
    supportingTransactions: supportingTxs,
  };
}

export function exportEntityCaseJson(
  result: AnalysisResult,
  alert: EntityAlert,
  review: EntityReviewRecord | undefined,
  activeRules: readonly RuleDefinition[]
): void {
  const pack = buildEntityCasePack(result, alert, review, activeRules);
  const blob = new Blob([JSON.stringify(pack, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const slug = sanitizeFilename(alert.address) || 'entity';
  triggerDownload(blob, `fraud_sentinel_case_${slug}_${todayStamp()}.json`);
}

export function exportEntityCaseHtml(
  result: AnalysisResult,
  alert: EntityAlert,
  review: EntityReviewRecord | undefined,
  activeRules: readonly RuleDefinition[]
): void {
  const status = review?.status ?? 'OPEN';
  const supportingTxs = alert.txIdxs
    .map((idx) => result.transactions[idx])
    .filter((st) => Boolean(st))
    .slice(0, 200);

  const listMetaRows = Object.values(result.summary.listsMeta)
    .map(
      (meta) =>
        `<tr><td>${escapeHtml(meta.name)}</td><td>${escapeHtml(meta.version)}</td><td>${escapeHtml(meta.updatedAt)}</td><td><code>${escapeHtml(meta.sha256.slice(0, 16))}…</code></td></tr>`
    )
    .join('');

  const evidenceHtml = alert.hits
    .map(
      (hit) => `
      <div class="evidence">
        <div class="ev-head">
          <strong>${escapeHtml(hit.code)} — ${escapeHtml(hit.name)}</strong>
          <span>${escapeHtml(hit.severity)} · weight ${hit.weight.toFixed(2)} · +${hit.deltaScore.toFixed(1)} pts</span>
        </div>
        <p class="ev-src">Regulatory source: ${escapeHtml(hit.regulatorySource)} · Typology: ${escapeHtml(hit.typology)}</p>
        <p>${escapeHtml(hit.narrative)}</p>
      </div>`
    )
    .join('');

  const txRowsHtml = supportingTxs
    .map(
      (st) => `
      <tr>
        <td>${escapeHtml(st.tx.tx_id)}</td>
        <td>${escapeHtml(formatDateTime(st.tx.isoDate))}</td>
        <td class="mono">${escapeHtml(truncateAddress(st.tx.from, 10, 6))}</td>
        <td class="mono">${escapeHtml(truncateAddress(st.tx.to, 10, 6))}</td>
        <td>${escapeHtml(formatUsd(st.tx.amount_usd))}</td>
        <td>${escapeHtml(st.tx.channel)}</td>
        <td>${escapeHtml(st.riskLevel)} (${Math.round(st.score)})</td>
      </tr>`
    )
    .join('');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>SAR-Support Case Report — ${escapeHtml(alert.address)}</title>
<style>
  body { font-family: Georgia, Cambria, serif; color: #1a1e1c; background: #fcfbf9; margin: 0; padding: 2rem; line-height: 1.5; }
  .sheet { max-width: 960px; margin: 0 auto; background: #ffffff; border: 1px solid #d7d0c3; padding: 2rem; }
  header { border-bottom: 2px solid #0d2818; padding-bottom: 1rem; margin-bottom: 1.5rem; display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; }
  h1 { margin: 0; font-size: 1.65rem; color: #0d2818; }
  h2 { font-size: 1.15rem; color: #0d2818; margin: 1.5rem 0 0.65rem; border-bottom: 1px solid #e2dcd1; padding-bottom: 0.25rem; }
  .meta { font-size: 0.85rem; color: #535851; }
  .badge { display: inline-block; padding: 0.2rem 0.6rem; border: 1px solid #7a1f1f; background: #faeaea; color: #7a1f1f; font-weight: 700; font-size: 0.78rem; text-transform: uppercase; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.75rem; margin: 1rem 0; }
  .stat { border: 1px solid #e2dcd1; padding: 0.65rem 0.8rem; background: #fcfbf9; }
  .stat label { display: block; font-size: 0.7rem; text-transform: uppercase; color: #535851; }
  .stat strong { font-size: 1.1rem; color: #0d2818; }
  .evidence { border: 1px solid #e2dcd1; border-left: 3px solid #b39b59; padding: 0.75rem 0.9rem; margin-bottom: 0.6rem; }
  .ev-head { display: flex; justify-content: space-between; gap: 0.5rem; font-size: 0.9rem; }
  .ev-src { font-size: 0.78rem; color: #535851; margin: 0.2rem 0 0.35rem; }
  table { width: 100%; border-collapse: collapse; font-size: 0.78rem; margin-top: 0.5rem; }
  th, td { border: 1px solid #e2dcd1; padding: 0.45rem 0.55rem; text-align: left; }
  th { background: #f5f2ec; text-transform: uppercase; font-size: 0.7rem; }
  .mono { font-family: ui-monospace, Menlo, Consolas, monospace; word-break: break-all; }
  footer { margin-top: 2rem; border-top: 1px solid #e2dcd1; padding-top: 0.75rem; font-size: 0.75rem; color: #535851; }
  @media print { body { background: #fff; padding: 0; } .sheet { border: none; padding: 0; } }
</style>
</head>
<body>
  <div class="sheet">
    <header>
      <div>
        <h1>${escapeHtml(ENGINE_NAME)} — SAR-Support Case Report</h1>
        <p class="meta mono">${escapeHtml(alert.address)}</p>
        <p class="meta">Generated ${escapeHtml(new Date().toISOString())} · Engine v${escapeHtml(ENGINE_VERSION)} · Jurisdiction: ${escapeHtml(result.summary.config.jurisdiction)} · Profile: ${escapeHtml(result.summary.config.profile)}</p>
      </div>
      <span class="badge">${escapeHtml(alert.riskLevel)} · ${Math.round(alert.score)}/100</span>
    </header>

    <div class="grid">
      <div class="stat"><label>Disposition</label><strong>${escapeHtml(getDispositionLabel(status))}</strong></div>
      <div class="stat"><label>Flagged / Total Txs</label><strong>${alert.flaggedTxCount} / ${alert.txCount}</strong></div>
      <div class="stat"><label>Total Volume USD</label><strong>${escapeHtml(formatUsd(alert.totalVolumeUsd))}</strong></div>
      <div class="stat"><label>IF Anomaly Score</label><strong>${alert.anomalyScore.toFixed(3)}</strong></div>
    </div>

    <h2>Analyst Disposition & Notes</h2>
    <p><strong>Reviewer:</strong> ${escapeHtml(review?.reviewer || 'Unassigned')} · <strong>Updated:</strong> ${escapeHtml(review?.updatedAtIso ? formatDateTime(review.updatedAtIso) : '—')}</p>
    <p>${escapeHtml(review?.notes || 'No analyst notes recorded yet.')}</p>

    <h2>Triggered Rule Evidence (${alert.hits.length})</h2>
    ${evidenceHtml || '<p>No deterministic rules triggered for this entity.</p>'}

    <h2>Supporting Transactions (Showing ${supportingTxs.length} of ${alert.txIdxs.length})</h2>
    <table>
      <thead>
        <tr><th>Tx ID</th><th>Timestamp</th><th>From</th><th>To</th><th>USD</th><th>Channel</th><th>Risk</th></tr>
      </thead>
      <tbody>${txRowsHtml}</tbody>
    </table>

    <h2>Audit Provenance & Screening Lists</h2>
    <p class="meta">Input Ledger SHA-256: <span class="mono">${escapeHtml(result.summary.inputSha256 ?? 'Synthetic Demo Ledger')}</span></p>
    <p class="meta">Active Thresholds: Critical &ge; ${result.summary.thresholds.critical}, High &ge; ${result.summary.thresholds.high}, Medium &ge; ${result.summary.thresholds.medium} · Active Rules Captured: ${activeRules.filter((r) => alert.triggeredRules.includes(r.id)).length}</p>
    <table>
      <thead><tr><th>List</th><th>Version</th><th>Updated</th><th>SHA-256</th></tr></thead>
      <tbody>${listMetaRows}</tbody>
    </table>

    <footer>${escapeHtml(LEGAL_DISCLAIMER)}</footer>
  </div>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const slug = sanitizeFilename(alert.address) || 'entity';
  triggerDownload(blob, `fraud_sentinel_sar_report_${slug}_${todayStamp()}.html`);
}
