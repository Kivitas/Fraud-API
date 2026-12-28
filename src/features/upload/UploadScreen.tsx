import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  Database,
  FileSpreadsheet,
  Lock,
  ShieldCheck,
  UploadCloud,
} from 'lucide-react';

interface UploadScreenProps {
  onFileSelected: (file: File) => void;
  onLoadLiveDemo: () => void;
  onLoadBenchmarkDemo: () => void;
  errorMessage: string | null;
  onDismissError: () => void;
  busy: boolean;
}

const ACCEPTED_EXTENSIONS = ['.csv', '.xlsx'];

export const UploadScreen: React.FC<UploadScreenProps> = ({
  onFileSelected,
  onLoadLiveDemo,
  onLoadBenchmarkDemo,
  errorMessage,
  onDismissError,
  busy,
}) => {
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleFile = (file: File | undefined | null) => {
    if (!file || busy) return;
    onFileSelected(file);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!busy) setDragActive(true);
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    handleFile(event.dataTransfer.files?.[0]);
  };

  const openFilePicker = () => {
    if (!busy) {
      inputRef.current?.click();
    }
  };

  return (
    <section className="upload-layout" aria-label="Ledger upload and sample datasets">
      {errorMessage && (
        <div className="banner banner-error" role="alert">
          <div className="banner-body">
            <AlertCircle size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>Unable to process file</strong>
              <p style={{ marginTop: 2 }}>{errorMessage}</p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={onDismissError}
          >
            Dismiss
          </button>
        </div>
      )}

      <div
        role="button"
        tabIndex={busy ? -1 : 0}
        aria-label="Upload CSV or XLSX transaction ledger file"
        aria-disabled={busy}
        className={`dropzone glass-panel${dragActive ? ' drag-active' : ''}`}
        onClick={openFilePicker}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openFilePicker();
          }
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPTED_EXTENSIONS.join(',')}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            handleFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
        <UploadCloud size={44} className="dropzone-icon" aria-hidden="true" />
        <h2>Drop your transaction ledger to screen locally</h2>
        <p>
          Select or drag a <code>.csv</code> or <code>.xlsx</code> file (up to 100 MB / 2,000,000
          rows). Parsing, column mapping, rule evaluation, and graph anomaly detection run 100%
          inside a local Web Worker.
        </p>
        <div style={{ marginTop: '1.35rem' }}>
          <span className="btn" aria-hidden="true">
            <FileSpreadsheet size={16} />
            Choose Ledger File
          </span>
        </div>
        <div className="dropzone-meta">
          <span className="badge status-verified">
            <Lock size={12} aria-hidden="true" /> Zero Data Egress
          </span>
          <span className="badge status-info">
            <ShieldCheck size={12} aria-hidden="true" /> 19 Deterministic AML Rules + Isolation Forest
          </span>
          <span className="badge risk-LOW">Legacy .xls rejected safely</span>
        </div>
      </div>

      <div className="sample-cards-grid">
        <article className="glass-panel sample-card">
          <h3>Live Unlabelled Mode</h3>
          <p>
            Loads a deterministic seeded synthetic ledger with{' '}
            <strong>no ground-truth labels</strong>, mirroring production compliance screening.
            Evaluation metrics stay honestly unavailable until independent labels are supplied.
          </p>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onLoadLiveDemo}
            disabled={busy}
          >
            <Database size={16} aria-hidden="true" />
            Load Sample Ledger (Live Unlabelled Mode)
          </button>
        </article>

        <article className="glass-panel sample-card">
          <h3>Benchmark Evaluation Mode</h3>
          <p>
            Loads the same seeded synthetic ledger <strong>with ground-truth typology labels</strong>{' '}
            (never read by rules or Isolation Forest) so you can inspect real Precision, Recall,
            PR-AUC, Per-Rule Precision, and BTL audit sampling.
          </p>
          <button
            type="button"
            className="btn"
            onClick={onLoadBenchmarkDemo}
            disabled={busy}
          >
            <ShieldCheck size={16} aria-hidden="true" />
            Load Benchmark Ledger (With Ground-Truth Labels)
          </button>
        </article>
      </div>
    </section>
  );
};
