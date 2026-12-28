import React from 'react';
import { ArrowLeft, Play, ShieldCheck } from 'lucide-react';
import type {
  CanonicalField,
  ColumnMapping,
  NumberFormatMode,
} from '../../core/types.ts';

export interface MappingPreviewData {
  fileName: string;
  headers: string[];
  sampleRows: Record<string, unknown>[];
  suggestedMapping: ColumnMapping;
  totalRawRows: number;
  inputSha256: string;
}

interface MappingReviewScreenProps {
  preview: MappingPreviewData;
  mapping: ColumnMapping;
  onChangeMapping: (next: ColumnMapping) => void;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
}

const FIELD_METADATA: ReadonlyArray<{
  key: CanonicalField;
  label: string;
  required?: boolean;
}> = [
  { key: 'tx_id', label: 'Transaction ID' },
  { key: 'ts', label: 'Timestamp / Date', required: true },
  { key: 'from', label: 'Sender / Origin', required: true },
  { key: 'to', label: 'Recipient / Destination', required: true },
  { key: 'amount', label: 'Amount', required: true },
  { key: 'currency', label: 'Currency' },
  { key: 'amount_usd', label: 'Explicit USD Amount' },
  { key: 'channel', label: 'Payment Channel' },
  { key: 'platform', label: 'Platform / Institution' },
  { key: 'platform_type', label: 'Platform Type' },
  { key: 'counterparty_type', label: 'Counterparty Type' },
  { key: 'country', label: 'Country / Jurisdiction' },
  { key: 'direction', label: 'Direction (in/out)' },
  { key: 'is_sanctioned', label: 'Sanctions Flag Column' },
  { key: 'is_mixer', label: 'Mixer Flag Column' },
  { key: 'label', label: 'Ground-Truth Label (Eval Only)' },
];

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'SGD', 'INR', 'AED', 'BTC', 'ETH', 'USDT', 'USDC'];

export const MappingReviewScreen: React.FC<MappingReviewScreenProps> = ({
  preview,
  mapping,
  onChangeMapping,
  onConfirm,
  onCancel,
  busy,
}) => {
  const previewColumns = preview.headers.slice(0, 12);

  const updateField = (field: CanonicalField, columnName: string) => {
    const nextFields: Partial<Record<CanonicalField, string>> = {
      ...mapping.fields,
    };
    if (!columnName) {
      delete nextFields[field];
    } else {
      nextFields[field] = columnName;
    }
    onChangeMapping({
      ...mapping,
      fields: nextFields,
    });
  };

  return (
    <section className="glass-panel" style={{ padding: '1.5rem 1.75rem' }} aria-label="Column mapping review">
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
          borderBottom: '1px solid var(--border-color)',
          paddingBottom: '1rem',
        }}
      >
        <div>
          <h2 style={{ fontSize: '1.6rem' }}>Verify Column Mapping</h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', marginTop: 4 }}>
            File: <strong>{preview.fileName}</strong> ·{' '}
            <span>{preview.totalRawRows.toLocaleString()} raw rows staged in worker memory</span>
          </p>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.76rem', marginTop: 2 }}>
            Input SHA-256: <code className="mono">{preview.inputSha256}</code>
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
            <ArrowLeft size={16} aria-hidden="true" />
            Choose Different File
          </button>
          <button type="button" className="btn" onClick={onConfirm} disabled={busy}>
            <Play size={16} aria-hidden="true" />
            Run Compliance Analysis
          </button>
        </div>
      </div>

      <div className="banner banner-info" style={{ marginTop: '1rem' }}>
        <div className="banner-body">
          <ShieldCheck size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            Auto-detected headers are pre-selected below. If mapped, the{' '}
            <strong>Ground-Truth Label</strong> column is strictly isolated for post-hoc evaluation
            and is never read by AML rules or Isolation Forest.
          </span>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: '0.9rem',
          marginTop: '1rem',
          padding: '0.9rem 1rem',
          background: 'var(--surface-subtle)',
          border: '1px solid var(--border-color)',
          borderRadius: 3,
        }}
      >
        <div>
          <label htmlFor="number-format-select" className="field-label">
            Number Format
          </label>
          <select
            id="number-format-select"
            className="select-input"
            value={mapping.numberFormat}
            onChange={(event) =>
              onChangeMapping({
                ...mapping,
                numberFormat: event.target.value as NumberFormatMode,
              })
            }
          >
            <option value="AUTO">AUTO (Detect automatically)</option>
            <option value="US">US (1,234.56)</option>
            <option value="EU">EU (1.234,56)</option>
          </select>
        </div>

        <div>
          <label htmlFor="default-currency-select" className="field-label">
            Default Currency
          </label>
          <select
            id="default-currency-select"
            className="select-input"
            value={mapping.defaultCurrency}
            onChange={(event) =>
              onChangeMapping({
                ...mapping,
                defaultCurrency: event.target.value,
              })
            }
          >
            {CURRENCIES.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mapping-grid">
        {FIELD_METADATA.map((item) => {
          const id = `map-field-${item.key}`;
          return (
            <div key={item.key}>
              <label htmlFor={id} className="field-label">
                {item.label}
                {item.required ? ' *' : ''}
              </label>
              <select
                id={id}
                className="select-input"
                value={mapping.fields[item.key] ?? ''}
                onChange={(event) => updateField(item.key, event.target.value)}
              >
                <option value="">— Not mapped —</option>
                {preview.headers.map((header) => (
                  <option key={header} value={header}>
                    {header}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: '1.5rem' }}>
        <h3 style={{ fontSize: '1.15rem' }}>
          Raw Sample Preview (First {preview.sampleRows.length} rows
          {preview.headers.length > previewColumns.length
            ? `, showing ${previewColumns.length} of ${preview.headers.length} columns`
            : ''}
          )
        </h3>
        <div className="mapping-preview-scroll">
          <table className="std-table">
            <thead>
              <tr>
                <th scope="col">#</th>
                {previewColumns.map((col) => (
                  <th key={col} scope="col">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.sampleRows.map((row, idx) => (
                <tr key={idx}>
                  <td className="mono">{idx + 1}</td>
                  {previewColumns.map((col) => (
                    <td key={col} className="mono" style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {String(row[col] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
