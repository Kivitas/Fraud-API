import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BarChart3,
  BookOpen,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Sun,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { JURISDICTIONS } from './core/lists/jurisdictions.ts';
import {
  DEFAULT_RULES,
  getEffectiveRules,
} from './core/rules/registry.ts';
import { simulateThresholdWhatIf } from './core/score/whatIf.ts';
import {
  DEFAULT_ENGINE_CONFIG,
  SUPPORTED_JURISDICTIONS,
} from './core/schema.ts';
import type {
  AnalysisResult,
  ColumnMapping,
  DispositionStatus,
  EngineConfig,
  EntityReviewRecord,
  JurisdictionId,
  RiskTier,
  ScanProgressEvent,
  SensitivityProfileId,
  TierThresholds,
} from './core/types.ts';
import { ENGINE_NAME, ENGINE_VERSION, LEGAL_DISCLAIMER } from './core/version.ts';
import { EntityAlertsTable } from './features/alerts/EntityAlertsTable.tsx';
import { EntityCaseModal } from './features/entity/EntityCaseModal.tsx';
import {
  exportAlertsXlsx,
  exportFlaggedAlertsCsv,
  exportFullLedgerCsv,
  formatPercent,
} from './features/export/exporters.ts';
import {
  MappingReviewScreen,
  type MappingPreviewData,
} from './features/mapping/MappingReviewScreen.tsx';
import { EvaluationModal } from './features/modals/EvaluationModal.tsx';
import { MethodologyModal } from './features/modals/MethodologyModal.tsx';
import { OverviewPanel } from './features/overview/OverviewPanel.tsx';
import {
  loadOptInFlag,
  loadSavedSession,
  loadThemePreference,
  purgeLocalSessionData,
  saveOptInFlag,
  saveSessionSnapshot,
  saveThemePreference,
  type ThemeMode,
} from './features/storage/sessionStore.ts';
import { TransactionsTable } from './features/transactions/TransactionsTable.tsx';
import { UploadScreen } from './features/upload/UploadScreen.tsx';
import { PrivacyBadge } from './ui/PrivacyBadge.tsx';
import { engineWorkerClient } from './workers/workerClient.ts';

type WorkspaceStep = 'upload' | 'mapping' | 'scanning' | 'results';
type WorkspaceTab = 'overview' | 'alerts' | 'transactions';

const PROFILE_OPTIONS: ReadonlyArray<{ id: SensitivityProfileId; label: string }> = [
  { id: 'CONSERVATIVE', label: 'Conservative' },
  { id: 'STANDARD', label: 'Standard' },
  { id: 'AGGRESSIVE', label: 'Aggressive' },
];

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [step, setStep] = useState<WorkspaceStep>('upload');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('overview');
  const [alertsInitialTier, setAlertsInitialTier] = useState<'ALL' | RiskTier>('ALL');

  const [config, setConfig] = useState<EngineConfig>(DEFAULT_ENGINE_CONFIG);
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [hasStagedRows, setHasStagedRows] = useState(false);

  const [preview, setPreview] = useState<MappingPreviewData | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({
    fields: {},
    numberFormat: 'AUTO',
    defaultCurrency: 'USD',
  });

  const [progress, setProgress] = useState<ScanProgressEvent>({
    phase: 'PARSING',
    percent: 0,
    message: 'Initializing local Web Worker…',
  });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [reviews, setReviews] = useState<Record<string, EntityReviewRecord>>({});
  const [selectedEntityAddress, setSelectedEntityAddress] = useState<string | null>(null);

  const [showMethodology, setShowMethodology] = useState(false);
  const [showEvaluation, setShowEvaluation] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showStorageMenu, setShowStorageMenu] = useState(false);
  const [showWhatIf, setShowWhatIf] = useState(false);
  const [whatIfThresholds, setWhatIfThresholds] = useState<TierThresholds>(
    DEFAULT_ENGINE_CONFIG.tierThresholds
  );

  const [rememberSession, setRememberSession] = useState(false);
  const [sessionStatusNote, setSessionStatusNote] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const storageMenuRef = useRef<HTMLDivElement | null>(null);

  // Hydrate theme preference and opt-in saved session
  useEffect(() => {
    let active = true;
    (async () => {
      const savedTheme = await loadThemePreference();
      if (!active) return;
      setTheme(savedTheme);
      document.documentElement.setAttribute('data-theme', savedTheme);

      const optIn = await loadOptInFlag();
      if (!active) return;
      setRememberSession(optIn);

      if (optIn) {
        const snapshot = await loadSavedSession();
        if (!active || !snapshot) return;
        setConfig(snapshot.config);
        setWhatIfThresholds(snapshot.config.tierThresholds);
        setReviews(snapshot.reviews ?? {});
        setSourceLabel(`${snapshot.sourceLabel} (Restored Local Session)`);
        setResult(snapshot.result);
        setHasStagedRows(false);
        setStep('results');
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    saveThemePreference(theme);
  }, [theme]);

  // Opt-in IndexedDB auto-save whenever results or reviews update
  useEffect(() => {
    if (!rememberSession || !result) return;
    void saveSessionSnapshot({
      savedAtIso: new Date().toISOString(),
      sourceLabel: sourceLabel || 'Saved Analysis',
      config,
      reviews,
      result,
    });
  }, [rememberSession, result, reviews, config, sourceLabel]);

  // Close popovers on outside click
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setShowExportMenu(false);
      }
      if (storageMenuRef.current && !storageMenuRef.current.contains(target)) {
        setShowStorageMenu(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, []);

  const activeRules = useMemo(() => {
    try {
      return getEffectiveRules(config);
    } catch {
      return DEFAULT_RULES;
    }
  }, [config]);

  const ruleNamesById = useMemo(() => {
    const map: Record<string, { code: string; name: string }> = {};
    for (const rule of DEFAULT_RULES) {
      map[rule.id] = { code: rule.code, name: rule.name };
    }
    return map;
  }, []);

  const selectedEntityAlert = useMemo(() => {
    if (!result || !selectedEntityAddress) return null;
    return result.entityAlerts.find((a) => a.address === selectedEntityAddress) ?? null;
  }, [result, selectedEntityAddress]);

  const whatIfPreview = useMemo(() => {
    if (!result || !showWhatIf) return null;
    if (
      whatIfThresholds.critical <= whatIfThresholds.high ||
      whatIfThresholds.high <= whatIfThresholds.medium
    ) {
      return null;
    }
    return simulateThresholdWhatIf(result, whatIfThresholds);
  }, [result, showWhatIf, whatIfThresholds]);

  const handleFileSelected = useCallback(async (file: File) => {
    setErrorMessage(null);
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.xls') && !lowerName.endsWith('.xlsx')) {
      setErrorMessage(
        'Legacy .xls (BIFF) format is disabled for security; please save as .xlsx or .csv.'
      );
      setStep('upload');
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      setErrorMessage('File exceeds the 100 MB client-side safety limit.');
      setStep('upload');
      return;
    }

    setStep('scanning');
    setProgress({
      phase: 'PARSING',
      percent: 5,
      message: `Reading ${file.name} into memory…`,
    });

    try {
      const buffer = await file.arrayBuffer();
      const parsed = await engineWorkerClient.parsePreview(buffer, file.name, (ev) => {
        setProgress(ev);
      });
      if (parsed.headers.length === 0 || parsed.totalRawRows === 0) {
        setErrorMessage('The uploaded file contains no readable header or data rows.');
        setStep('upload');
        return;
      }
      setSourceLabel(file.name);
      setPreview({ fileName: file.name, ...parsed });
      setMapping(parsed.suggestedMapping);
      setHasStagedRows(true);
      setStep('mapping');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'SCAN_CANCELLED') {
        setErrorMessage('File parsing was cancelled.');
      } else {
        setErrorMessage(msg);
      }
      setStep('upload');
    }
  }, []);

  const handleRunAnalysis = useCallback(async () => {
    setErrorMessage(null);
    setStep('scanning');
    setProgress({
      phase: 'NORMALISING',
      percent: 5,
      message: 'Starting local compliance analysis…',
    });

    try {
      const analysis = await engineWorkerClient.runAnalysis(mapping, config, (ev) => {
        setProgress(ev);
      });
      setResult(analysis);
      setWhatIfThresholds(analysis.summary.thresholds);
      setReviews({});
      setActiveTab('overview');
      setAlertsInitialTier('ALL');
      setStep('results');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'SCAN_CANCELLED') {
        setErrorMessage('Scan cancelled. Your staged file remains ready in mapping view if needed.');
        setStep(preview ? 'mapping' : 'upload');
      } else {
        setErrorMessage(msg);
        setStep('mapping');
      }
    }
  }, [mapping, config, preview]);

  const handleLoadDemo = useCallback(
    async (includeGroundTruthLabels: boolean) => {
      setErrorMessage(null);
      setStep('scanning');
      setProgress({
        phase: 'PARSING',
        percent: 5,
        message: includeGroundTruthLabels
          ? 'Preparing labelled benchmark ledger…'
          : 'Preparing unlabelled live sample ledger…',
      });

      try {
        const analysis = await engineWorkerClient.loadDemo(
          {
            seed: config.seed,
            includeGroundTruthLabels,
            config,
          },
          (ev) => setProgress(ev)
        );
        setSourceLabel(
          includeGroundTruthLabels
            ? `Benchmark Demo Ledger (Seed ${config.seed}, Labelled)`
            : `Sample Demo Ledger (Seed ${config.seed}, Unlabelled)`
        );
        setHasStagedRows(true);
        setPreview(null);
        setResult(analysis);
        setWhatIfThresholds(analysis.summary.thresholds);
        setReviews({});
        setActiveTab('overview');
        setAlertsInitialTier('ALL');
        setStep('results');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg === 'SCAN_CANCELLED' ? 'Demo load cancelled.' : msg);
        setStep('upload');
      }
    },
    [config]
  );

  const handleRerunWithConfig = useCallback(
    async (nextConfig: EngineConfig) => {
      if (!hasStagedRows) {
        setErrorMessage(
          'This result was restored from IndexedDB without raw source rows. Re-upload the ledger or load a demo dataset to change rule parameters.'
        );
        return;
      }
      setErrorMessage(null);
      setStep('scanning');
      setProgress({
        phase: 'EVALUATING_RULES',
        percent: 15,
        message: 'Re-scoring ledger with updated compliance configuration…',
      });

      try {
        const analysis = await engineWorkerClient.rerunAnalysis(
          nextConfig,
          undefined,
          (ev) => setProgress(ev)
        );
        setConfig(nextConfig);
        setResult(analysis);
        setWhatIfThresholds(analysis.summary.thresholds);
        setStep('results');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg === 'SCAN_CANCELLED' ? 'Re-scan cancelled.' : msg);
        setStep('results');
      }
    },
    [hasStagedRows]
  );

  const handleCancelScan = useCallback(() => {
    engineWorkerClient.cancelScan();
    setStep(result ? 'results' : preview ? 'mapping' : 'upload');
    setErrorMessage('Scan cancelled.');
  }, [result, preview]);

  const handleSaveReview = useCallback((next: EntityReviewRecord) => {
    setReviews((prev) => ({
      ...prev,
      [next.address]: next,
    }));
  }, []);

  const handleQuickDisposition = useCallback((address: string, status: DispositionStatus) => {
    setReviews((prev) => ({
      ...prev,
      [address]: {
        address,
        status,
        reviewer: prev[address]?.reviewer ?? '',
        notes: prev[address]?.notes ?? '',
        updatedAtIso: new Date().toISOString(),
      },
    }));
  }, []);

  const handleStartNewUpload = useCallback(async () => {
    await engineWorkerClient.clearStaged();
    setPreview(null);
    setResult(null);
    setReviews({});
    setHasStagedRows(false);
    setSelectedEntityAddress(null);
    setErrorMessage(null);
    setStep('upload');
  }, []);

  const handleToggleRememberSession = useCallback(
    async (checked: boolean) => {
      setRememberSession(checked);
      await saveOptInFlag(checked);
      if (checked && result) {
        const ok = await saveSessionSnapshot({
          savedAtIso: new Date().toISOString(),
          sourceLabel,
          config,
          reviews,
          result,
        });
        setSessionStatusNote(ok ? 'Session saved locally in IndexedDB.' : 'Storage unavailable.');
      } else {
        setSessionStatusNote(checked ? 'Enabled for next scan.' : 'Local persistence disabled.');
      }
      window.setTimeout(() => setSessionStatusNote(null), 2400);
    },
    [result, sourceLabel, config, reviews]
  );

  const handlePurgeLocalData = useCallback(async () => {
    await purgeLocalSessionData();
    await engineWorkerClient.clearStaged();
    setRememberSession(false);
    setResult(null);
    setPreview(null);
    setReviews({});
    setHasStagedRows(false);
    setSelectedEntityAddress(null);
    setStep('upload');
    setShowStorageMenu(false);
    setSessionStatusNote('All local session data purged.');
    window.setTimeout(() => setSessionStatusNote(null), 2600);
  }, []);

  const handleExportXlsx = async () => {
    if (!result) return;
    setExportBusy(true);
    try {
      await exportAlertsXlsx(result, reviews);
      setShowExportMenu(false);
    } catch (err) {
      setErrorMessage(
        `Excel export failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setExportBusy(false);
    }
  };

  const applyWhatIfThresholds = () => {
    const nextConfig: EngineConfig = {
      ...config,
      tierThresholds: { ...whatIfThresholds },
    };
    void handleRerunWithConfig(nextConfig);
    setShowWhatIf(false);
  };

  const flagCount = result
    ? result.entityAlerts.filter((a) => a.riskLevel !== 'LOW').length
    : 0;

  return (
    <div className="app-shell">
      <header className="workspace-header">
        <div className="header-inner">
          <div className="brand-group">
            <span className="brand-mark" aria-hidden="true">
              <ShieldCheck size={22} />
            </span>
            <div>
              <h1 className="brand-title">{ENGINE_NAME}</h1>
              <p className="brand-subtitle">
                Zero-Knowledge Client-Side AML Monitoring &amp; Case Workspace
              </p>
            </div>
          </div>

          <div className="header-actions">
            <PrivacyBadge />

            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            >
              {theme === 'light' ? (
                <>
                  <Moon size={14} aria-hidden="true" /> Dark
                </>
              ) : (
                <>
                  <Sun size={14} aria-hidden="true" /> Light
                </>
              )}
            </button>

            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => setShowMethodology(true)}
            >
              <BookOpen size={14} aria-hidden="true" />
              Methodology &amp; Rules
            </button>

            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => setShowEvaluation(true)}
            >
              <BarChart3 size={14} aria-hidden="true" />
              Evaluation &amp; BTL
            </button>

            <div className="storage-popover-wrap" ref={storageMenuRef}>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                aria-expanded={showStorageMenu}
                onClick={() => setShowStorageMenu((v) => !v)}
              >
                <Database size={14} aria-hidden="true" />
                Session Storage
              </button>
              {showStorageMenu && (
                <div className="storage-popover" role="region" aria-label="Local session storage controls">
                  <strong style={{ color: 'var(--accent-heading)' }}>
                    Opt-In Local Session (IndexedDB)
                  </strong>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    By default, ledgers stay strictly in volatile browser memory and vanish on
                    tab close. Enable below only on a trusted workstation.
                  </p>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={rememberSession}
                      onChange={(e) => void handleToggleRememberSession(e.target.checked)}
                    />
                    <span>Remember session locally</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => void handlePurgeLocalData()}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Purge Local Data
                  </button>
                  {sessionStatusNote && (
                    <span className="badge status-verified" role="status">
                      {sessionStatusNote}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <main id="main-content" className="app-container">
        {sessionStatusNote && !showStorageMenu && (
          <div className="banner banner-info" role="status">
            <span>{sessionStatusNote}</span>
          </div>
        )}

        {step === 'results' && errorMessage && (
          <div className="banner banner-error" role="alert">
            <div className="banner-body">
              <AlertCircle size={18} aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => setErrorMessage(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {step === 'upload' && (
          <UploadScreen
            onFileSelected={(file) => void handleFileSelected(file)}
            onLoadLiveDemo={() => void handleLoadDemo(false)}
            onLoadBenchmarkDemo={() => void handleLoadDemo(true)}
            errorMessage={errorMessage}
            onDismissError={() => setErrorMessage(null)}
            busy={false}
          />
        )}

        {step === 'mapping' && preview && (
          <MappingReviewScreen
            preview={preview}
            mapping={mapping}
            onChangeMapping={setMapping}
            onConfirm={() => void handleRunAnalysis()}
            onCancel={() => void handleStartNewUpload()}
            busy={false}
          />
        )}

        {step === 'scanning' && (
          <section className="glass-panel scanner-card" aria-live="polite" aria-busy="true">
            <div className="scanner-spinner" aria-hidden="true" />
            <h2 style={{ fontSize: '1.55rem' }}>Running Local Compliance Pipeline</h2>
            <p style={{ color: 'var(--text-secondary)', marginTop: '0.35rem', fontSize: '0.9rem' }}>
              Phase: <strong>{progress.phase.replaceAll('_', ' ')}</strong> — {progress.message}
            </p>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress.percent)}
              aria-label="Scan progress"
            >
              <div
                className="progress-fill"
                style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
              />
            </div>
            <p className="mono" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              {Math.round(progress.percent)}%
              {progress.processedRows !== undefined && progress.totalRows !== undefined
                ? ` · ${progress.processedRows.toLocaleString()} / ${progress.totalRows.toLocaleString()} rows`
                : ''}
            </p>
            <div style={{ marginTop: '1.5rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleCancelScan}
              >
                <XCircle size={16} aria-hidden="true" />
                Cancel Scan
              </button>
            </div>
          </section>
        )}

        {step === 'results' && result && (
          <>
            {/* Control Bar */}
            <section className="glass-panel control-bar" aria-label="Screening controls">
              <div className="control-row">
                <div className="control-group">
                  <div className="control-field">
                    <label htmlFor="jurisdiction-select" className="field-label">
                      Jurisdiction
                    </label>
                    <select
                      id="jurisdiction-select"
                      className="select-input"
                      value={config.jurisdiction}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          jurisdiction: e.target.value as JurisdictionId,
                        }))
                      }
                    >
                      {SUPPORTED_JURISDICTIONS.map((jid) => (
                        <option key={jid} value={jid}>
                          {JURISDICTIONS[jid]?.name ?? jid}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <span className="field-label">Sensitivity Profile</span>
                    <div className="segmented-group" role="group" aria-label="Sensitivity profile">
                      {PROFILE_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`segmented-btn${config.profile === opt.id ? ' active' : ''}`}
                          aria-pressed={config.profile === opt.id}
                          onClick={() =>
                            setConfig((prev) => ({ ...prev, profile: opt.id }))
                          }
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={config.enableIsolationForest}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          enableIsolationForest: e.target.checked,
                        }))
                      }
                    />
                    <span>Isolation Forest</span>
                  </label>
                </div>

                <div className="control-group">
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    aria-expanded={showWhatIf}
                    onClick={() => {
                      setWhatIfThresholds(result.summary.thresholds);
                      setShowWhatIf((v) => !v);
                    }}
                  >
                    <Sliders size={14} aria-hidden="true" />
                    What-If Simulator
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleRerunWithConfig(config)}
                    disabled={!hasStagedRows}
                    title={
                      hasStagedRows
                        ? 'Re-run engine with updated jurisdiction, profile, or Isolation Forest setting'
                        : 'Re-upload source ledger to change scoring parameters'
                    }
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    Re-run Scan
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    onClick={() => void handleStartNewUpload()}
                  >
                    <Upload size={14} aria-hidden="true" />
                    New Ledger
                  </button>
                </div>
              </div>

              <div
                style={{
                  fontSize: '0.76rem',
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '0.9rem',
                }}
              >
                <span>
                  Active Source: <strong>{sourceLabel || 'Current Ledger'}</strong>
                </span>
                <span>
                  {JURISDICTIONS[result.summary.config.jurisdiction]?.regulatoryCitation ?? ''}
                </span>
                {result.summary.inputSha256 && (
                  <span className="mono">
                    SHA-256: {result.summary.inputSha256.slice(0, 16)}…
                  </span>
                )}
              </div>

              {showWhatIf && (
                <div className="whatif-panel" role="region" aria-label="What-If threshold simulator">
                  <div className="whatif-sliders">
                    <div className="whatif-slider-box">
                      <label htmlFor="whatif-critical">
                        <span>Critical Threshold</span>
                        <span className="mono">{whatIfThresholds.critical}</span>
                      </label>
                      <input
                        id="whatif-critical"
                        type="range"
                        min={50}
                        max={99}
                        value={whatIfThresholds.critical}
                        onChange={(e) =>
                          setWhatIfThresholds((prev) => ({
                            ...prev,
                            critical: Number(e.target.value),
                          }))
                        }
                      />
                    </div>
                    <div className="whatif-slider-box">
                      <label htmlFor="whatif-high">
                        <span>High Threshold</span>
                        <span className="mono">{whatIfThresholds.high}</span>
                      </label>
                      <input
                        id="whatif-high"
                        type="range"
                        min={25}
                        max={90}
                        value={whatIfThresholds.high}
                        onChange={(e) =>
                          setWhatIfThresholds((prev) => ({
                            ...prev,
                            high: Number(e.target.value),
                          }))
                        }
                      />
                    </div>
                    <div className="whatif-slider-box">
                      <label htmlFor="whatif-medium">
                        <span>Medium Threshold</span>
                        <span className="mono">{whatIfThresholds.medium}</span>
                      </label>
                      <input
                        id="whatif-medium"
                        type="range"
                        min={10}
                        max={75}
                        value={whatIfThresholds.medium}
                        onChange={(e) =>
                          setWhatIfThresholds((prev) => ({
                            ...prev,
                            medium: Number(e.target.value),
                          }))
                        }
                      />
                    </div>
                  </div>

                  {whatIfPreview ? (
                    <div className="whatif-deltas">
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
                        <span>
                          Critical Entities:{' '}
                          <strong>{whatIfPreview.entityTierCounts.CRITICAL}</strong>{' '}
                          <span className="mono" style={{ color: 'var(--text-secondary)' }}>
                            ({whatIfPreview.entityTierCounts.CRITICAL - result.summary.entityTierCounts.CRITICAL >= 0 ? '+' : ''}
                            {whatIfPreview.entityTierCounts.CRITICAL - result.summary.entityTierCounts.CRITICAL})
                          </span>
                        </span>
                        <span>
                          High Entities:{' '}
                          <strong>{whatIfPreview.entityTierCounts.HIGH}</strong>{' '}
                          <span className="mono" style={{ color: 'var(--text-secondary)' }}>
                            ({whatIfPreview.entityTierCounts.HIGH - result.summary.entityTierCounts.HIGH >= 0 ? '+' : ''}
                            {whatIfPreview.entityTierCounts.HIGH - result.summary.entityTierCounts.HIGH})
                          </span>
                        </span>
                        <span>
                          Medium Entities:{' '}
                          <strong>{whatIfPreview.entityTierCounts.MEDIUM}</strong>
                        </span>
                        <span>
                          Simulated Alert Rate:{' '}
                          <strong>{formatPercent(whatIfPreview.alertRatePct / 100)}</strong>
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={applyWhatIfThresholds}
                        disabled={!hasStagedRows}
                      >
                        Apply Thresholds
                      </button>
                    </div>
                  ) : (
                    <p style={{ color: 'var(--risk-critical-text)', fontSize: '0.82rem' }}>
                      Thresholds must strictly satisfy Critical &gt; High &gt; Medium.
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Workspace Tabs & Export Menu */}
            <div className="workspace-tabs-bar">
              <div className="tablist" role="tablist" aria-label="Workspace views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'overview'}
                  className="tab-btn"
                  onClick={() => setActiveTab('overview')}
                >
                  <Activity size={15} aria-hidden="true" />
                  Overview
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'alerts'}
                  className="tab-btn"
                  onClick={() => setActiveTab('alerts')}
                >
                  Entity Alerts Queue
                  <span className="tab-count">{flagCount.toLocaleString()}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'transactions'}
                  className="tab-btn"
                  onClick={() => setActiveTab('transactions')}
                >
                  Transactions Ledger
                  <span className="tab-count">
                    {result.transactions.length.toLocaleString()}
                  </span>
                </button>
              </div>

              <div className="export-menu-wrapper" ref={exportMenuRef}>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  aria-expanded={showExportMenu}
                  disabled={exportBusy}
                  onClick={() => setShowExportMenu((v) => !v)}
                >
                  <Download size={14} aria-hidden="true" />
                  {exportBusy ? 'Exporting…' : 'Export'}
                </button>
                {showExportMenu && (
                  <div className="export-popover" role="menu">
                    <button
                      type="button"
                      className="export-option"
                      role="menuitem"
                      onClick={() => {
                        exportFlaggedAlertsCsv(result, reviews);
                        setShowExportMenu(false);
                      }}
                    >
                      <FileText size={15} aria-hidden="true" />
                      Export Flagged Alerts CSV
                    </button>
                    <button
                      type="button"
                      className="export-option"
                      role="menuitem"
                      onClick={() => {
                        exportFullLedgerCsv(result, reviews);
                        setShowExportMenu(false);
                      }}
                    >
                      <FileText size={15} aria-hidden="true" />
                      Export Full Scored Ledger CSV
                    </button>
                    <button
                      type="button"
                      className="export-option"
                      role="menuitem"
                      onClick={() => void handleExportXlsx()}
                    >
                      <FileSpreadsheet size={15} aria-hidden="true" />
                      Export Alerts Excel (.xlsx)
                    </button>
                  </div>
                )}
              </div>
            </div>

            {activeTab === 'overview' && (
              <OverviewPanel
                result={result}
                ruleNamesById={ruleNamesById}
                onJumpToTier={(tier) => {
                  setAlertsInitialTier(tier);
                  setActiveTab('alerts');
                }}
              />
            )}

            {activeTab === 'alerts' && (
              <EntityAlertsTable
                alerts={result.entityAlerts}
                reviews={reviews}
                initialTierFilter={alertsInitialTier}
                onSelectEntity={(address) => setSelectedEntityAddress(address)}
                onQuickDisposition={handleQuickDisposition}
              />
            )}

            {activeTab === 'transactions' && (
              <TransactionsTable
                transactions={result.transactions}
                onSelectEntity={(address) => setSelectedEntityAddress(address)}
              />
            )}
          </>
        )}
      </main>

      <footer className="workspace-footer">
        <div className="workspace-footer-inner">
          <span>{LEGAL_DISCLAIMER}</span>
          <span className="mono">
            {ENGINE_NAME} v{ENGINE_VERSION}
          </span>
        </div>
      </footer>

      {selectedEntityAlert && result && (
        <EntityCaseModal
          result={result}
          alert={selectedEntityAlert}
          review={reviews[selectedEntityAlert.address]}
          activeRules={activeRules}
          onSaveReview={handleSaveReview}
          onPivotEntity={(address) => setSelectedEntityAddress(address)}
          onClose={() => setSelectedEntityAddress(null)}
        />
      )}

      {showMethodology && (
        <MethodologyModal
          rules={activeRules}
          listsMeta={result?.summary.listsMeta ?? {}}
          onClose={() => setShowMethodology(false)}
        />
      )}

      {showEvaluation && (
        <EvaluationModal
          result={result}
          onLoadBenchmarkDemo={() => void handleLoadDemo(true)}
          onClose={() => setShowEvaluation(false)}
        />
      )}
    </div>
  );
}
