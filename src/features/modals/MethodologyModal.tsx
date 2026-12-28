import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { FX_SNAPSHOT_DATE } from '../../core/normalize/currency.ts';
import type { RuleDefinition, ScreeningListMeta } from '../../core/types.ts';
import { ENGINE_NAME, ENGINE_VERSION } from '../../core/version.ts';
import { Modal } from '../../ui/Modal.tsx';
import { RiskBadge } from '../../ui/RiskBadge.tsx';

interface MethodologyModalProps {
  rules: readonly RuleDefinition[];
  listsMeta: Record<string, ScreeningListMeta>;
  onClose: () => void;
}

export const MethodologyModal: React.FC<MethodologyModalProps> = ({
  rules,
  listsMeta,
  onClose,
}) => {
  const [query, setQuery] = useState('');

  const filteredRules = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter((r) =>
      `${r.code} ${r.name} ${r.typology} ${r.regulatorySource} ${r.description} ${r.limitations}`
        .toLowerCase()
        .includes(q)
    );
  }, [rules, query]);

  const listEntries = Object.values(listsMeta);

  return (
    <Modal
      wide
      title={`${ENGINE_NAME} Methodology & Rule Catalog`}
      subtitle={`Engine v${ENGINE_VERSION} · Transparent, deterministic client-side screening`}
      onClose={onClose}
    >
      <div className="overview-two-col" style={{ marginTop: 0, marginBottom: '1.25rem' }}>
        <article className="glass-panel section-card">
          <h3 style={{ marginBottom: '0.5rem' }}>Noisy-OR Risk Aggregation</h3>
          <p style={{ fontSize: '0.86rem', color: 'var(--text-primary)' }}>
            Independent rule hits and an optional bounded Isolation Forest anomaly component
            combine via Noisy-OR probability composition:
          </p>
          <p
            className="mono"
            style={{
              margin: '0.65rem 0',
              padding: '0.55rem 0.75rem',
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-color)',
              borderRadius: 3,
              fontSize: '0.84rem',
            }}
          >
            P = 1 − ∏(1 − w_i), &nbsp; Score = round(100 × P, 2)
          </p>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            Unlike arbitrary weighted sums, probabilities stay naturally bounded in [0, 100], and
            every rule&apos;s displayed <code>+deltaScore</code> reflects its exact leave-one-out
            marginal contribution.
          </p>
        </article>

        <article className="glass-panel section-card">
          <h3 style={{ marginBottom: '0.5rem' }}>Causal Windows, FX &amp; Isolation Forest</h3>
          <p style={{ fontSize: '0.84rem', marginBottom: '0.45rem' }}>
            Transactions are sorted chronologically (<code>ts ASC, rawRowNumber ASC</code>) and
            indexed in CSR adjacency arrays. Every rolling velocity, structuring, pass-through, and
            peel-chain rule evaluates strictly causal trailing windows (no look-ahead leakage).
          </p>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            The unsupervised Isolation Forest runs deterministically using a seeded Mulberry32
            PRNG over entity graph features (in/out ratios, PageRank, entropy, inter-arrival CV,
            degree counts). Its weight contribution is capped so an anomaly alone cannot override
            sanctions governance. Offline FX rates use bundled snapshot{' '}
            <code className="mono">{FX_SNAPSHOT_DATE}</code>; unknown currencies stay flagged as
            unpriced rather than silently assumed 1:1 USD.
          </p>
        </article>
      </div>

      {/* Bundled Screening Lists Metadata */}
      <section style={{ marginBottom: '1.25rem' }} aria-label="Bundled screening list versions">
        <h3 style={{ fontSize: '1.1rem', marginBottom: '0.5rem' }}>
          Bundled Screening Lists & Integrity Checksums
        </h3>
        {listEntries.length === 0 ? (
          <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            Run an analysis or load a sample ledger to inspect active screening list hashes.
          </p>
        ) : (
          <div className="mapping-preview-scroll">
            <table className="std-table">
              <thead>
                <tr>
                  <th scope="col">List Name</th>
                  <th scope="col">Version</th>
                  <th scope="col">Updated</th>
                  <th scope="col">Entries</th>
                  <th scope="col">Source</th>
                  <th scope="col">SHA-256</th>
                </tr>
              </thead>
              <tbody>
                {listEntries.map((meta) => (
                  <tr key={meta.name}>
                    <td>
                      <strong>{meta.name}</strong>
                    </td>
                    <td className="mono">{meta.version}</td>
                    <td className="mono">{meta.updatedAt}</td>
                    <td className="mono">{meta.entriesCount.toLocaleString()}</td>
                    <td>{meta.source}</td>
                    <td className="mono" title={meta.sha256}>
                      {meta.sha256.slice(0, 16)}…
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Searchable 19-Rule Catalog */}
      <section aria-label="Rule catalog">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.75rem',
            marginBottom: '0.75rem',
          }}
        >
          <h3 style={{ fontSize: '1.1rem' }}>
            Rule Catalog ({filteredRules.length} of {rules.length})
          </h3>
          <div className="search-box" style={{ maxWidth: 320 }}>
            <Search size={15} className="search-box-icon" aria-hidden="true" />
            <input
              type="search"
              className="text-input"
              aria-label="Search AML rules"
              placeholder="Filter by code, source, typology…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="mapping-preview-scroll">
          <table className="std-table">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Rule & Description</th>
                <th scope="col">Typology</th>
                <th scope="col">Severity</th>
                <th scope="col">Weight</th>
                <th scope="col">Regulatory Source</th>
                <th scope="col">Known Limitations</th>
              </tr>
            </thead>
            <tbody>
              {filteredRules.map((rule) => (
                <tr key={rule.id}>
                  <td>
                    <span className="rule-code-pill">{rule.code}</span>
                  </td>
                  <td style={{ minWidth: 230 }}>
                    <strong>{rule.name}</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                      {rule.description}
                    </div>
                  </td>
                  <td>{rule.typology}</td>
                  <td>
                    <RiskBadge tier={rule.severity} />
                  </td>
                  <td className="mono">{rule.weight.toFixed(2)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{rule.regulatorySource}</td>
                  <td style={{ minWidth: 190, fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                    {rule.limitations}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Modal>
  );
};
