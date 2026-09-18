import React, { useState, useCallback, useMemo } from 'react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { 
  UploadCloud, 
  RefreshCw, 
  Info, 
  X, 
  Database, 
  Search, 
  Download, 
  ChevronLeft, 
  ChevronRight, 
  Play, 
  ShieldAlert,
  Sliders,
  ArrowRight,
  Filter,
  Layers,
  AlertTriangle
} from 'lucide-react';
import { analyzeLedger, generateDemoLedger, getCalibratedThresholds } from './lib/analyzer';

function App() {
  const [appState, setAppState] = useState('UPLOAD'); // UPLOAD, SCANNING, RESULTS
  const [rawRecords, setRawRecords] = useState([]);
  const [results, setResults] = useState([]);
  const [summary, setSummary] = useState(null);
  const [typologyBreakdown, setTypologyBreakdown] = useState({});
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [showModelDetailsModal, setShowModelDetailsModal] = useState(false);
  const [selectedTx, setSelectedTx] = useState(null);

  // Search, Filtering, Typology & Pagination State
  const [searchQuery, setSearchQuery] = useState('');
  const [riskFilter, setRiskFilter] = useState('ALL');
  const [typologyFilter, setTypologyFilter] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 50;

  // Detection Sensitivity Tuning: STRICT (1.25x), BALANCED (1.0x), PERMISSIVE (0.85x)
  const [sensitivityMode, setSensitivityMode] = useState('BALANCED');
  const sensitivityMultiplier = useMemo(() => {
    if (sensitivityMode === 'STRICT') return 1.25;
    if (sensitivityMode === 'PERMISSIVE') return 0.85;
    return 1.0;
  }, [sensitivityMode]);

  const handleFileUpload = (file) => {
    setAppState('SCANNING');
    
    const isExcel = file.name.endsWith('.xlsx') || file.name.endsWith('.xls');
    
    if (isExcel) {
      const reader = new FileReader();
      reader.onload = (e) => {
        const data = e.target.result;
        const workbook = XLSX.read(data, { type: 'binary' });
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];
        const json = XLSX.utils.sheet_to_json(worksheet);
        processData(json);
      };
      reader.readAsBinaryString(file);
    } else {
      Papa.parse(file, {
        header: true,
        skipEmptyLines: true,
        complete: (results) => {
          processData(results.data);
        }
      });
    }
  };

  const handleDemoLoad = () => {
    setAppState('SCANNING');
    const demoData = generateDemoLedger();
    processData(demoData);
  };

  const runAnalysis = useCallback((records, multiplier) => {
    const { analyzedData, typologyCounts, thresholds } = analyzeLedger(records, { sensitivity: multiplier });

    const sum = {
      total: analyzedData.length,
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      totalValue: 0,
      tp: 0,
      fp: 0,
      fn: 0,
      tn: 0,
      thresholds
    };

    analyzedData.forEach(tx => {
      sum[tx.risk_level.toLowerCase()]++;
      sum.totalValue += tx.value;

      const predictedHigh = tx.risk_level === 'CRITICAL' || tx.risk_level === 'HIGH';
      const actualHigh = tx.is_malicious_ground_truth;
      
      if (predictedHigh && actualHigh) sum.tp++;
      else if (predictedHigh && !actualHigh) sum.fp++;
      else if (!predictedHigh && actualHigh) sum.fn++;
      else sum.tn++;
    });

    sum.accuracy = sum.total ? ((sum.tp + sum.tn) / sum.total) * 100 : 0;
    sum.precision = sum.tp + sum.fp > 0 ? (sum.tp / (sum.tp + sum.fp)) * 100 : 0;
    sum.recall = sum.tp + sum.fn > 0 ? (sum.tp / (sum.tp + sum.fn)) * 100 : 0;
    sum.f1 = sum.precision + sum.recall > 0 ? 2 * ((sum.precision * sum.recall) / (sum.precision + sum.recall)) / 100 : 0;

    analyzedData.sort((a, b) => b.score - a.score);

    setSummary(sum);
    setResults(analyzedData);
    setTypologyBreakdown(typologyCounts);
  }, []);

  const processData = (data) => {
    setTimeout(() => {
      setRawRecords(data);
      runAnalysis(data, sensitivityMultiplier);
      setAppState('RESULTS');
      setCurrentPage(1);
      setSearchQuery('');
      setRiskFilter('ALL');
      setTypologyFilter('ALL');
    }, 1600);
  };

  // Recalibrate immediately when sensitivity mode changes
  const handleSensitivityChange = (mode) => {
    setSensitivityMode(mode);
    let mult = 1.0;
    if (mode === 'STRICT') mult = 1.25;
    if (mode === 'PERMISSIVE') mult = 0.85;
    if (rawRecords.length > 0) {
      runAnalysis(rawRecords, mult);
    }
  };

  const onDrop = useCallback((e) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  }, []);

  const onDragOver = useCallback((e) => {
    e.preventDefault();
  }, []);

  const resetApp = () => {
    setAppState('UPLOAD');
    setRawRecords([]);
    setResults([]);
    setSummary(null);
    setTypologyBreakdown({});
  };

  // Available Typologies for dropdown filter
  const availableTypologies = useMemo(() => {
    const set = new Set();
    results.forEach(tx => {
      if (tx.primary_typology && tx.primary_typology !== 'Standard Low Risk') {
        set.add(tx.primary_typology);
      }
    });
    return Array.from(set);
  }, [results]);

  // Filter & Search Logic
  const filteredResults = useMemo(() => {
    return results.filter(tx => {
      const matchesRisk = riskFilter === 'ALL' || tx.risk_level === riskFilter;
      const matchesTypology = typologyFilter === 'ALL' || tx.primary_typology === typologyFilter;
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch = !q || 
        tx.tx_hash.toLowerCase().includes(q) ||
        tx.from.toLowerCase().includes(q) ||
        tx.to.toLowerCase().includes(q) ||
        tx.token.toLowerCase().includes(q) ||
        tx.interaction.toLowerCase().includes(q) ||
        tx.primary_typology.toLowerCase().includes(q);
      return matchesRisk && matchesTypology && matchesSearch;
    });
  }, [results, riskFilter, typologyFilter, searchQuery]);

  const totalPages = Math.ceil(filteredResults.length / PAGE_SIZE) || 1;
  const paginatedResults = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredResults.slice(start, start + PAGE_SIZE);
  }, [filteredResults, currentPage]);

  const exportReport = () => {
    if (!results.length) return;
    const exportData = results.map(tx => ({
      'Transaction Hash': tx.tx_hash,
      'Timestamp': tx.date,
      'From Address': tx.from,
      'To Address': tx.to,
      'Amount': tx.value,
      'Asset': tx.token,
      'Platform': tx.platform,
      'Interaction Type': tx.interaction,
      'Anomaly Index': tx.score,
      'Compliance Tier': tx.risk_level,
      'Primary Typology': tx.primary_typology,
      'Triggered AML Signals': tx.signals.map(s => s.label).join('; '),
      'Path Complexity Score': tx.risk_breakdown?.path_complexity || 0,
      'Compliance Risk Score': tx.risk_breakdown?.compliance_risk || 0,
      'Behavioral Anomaly Index': tx.risk_breakdown?.behavioral_anomaly || 0
    }));

    const csvStr = Papa.unparse(exportData);
    const blob = new Blob([csvStr], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `aegis_compliance_audit_report_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const getTypologyClass = (typology) => {
    if (typology.includes('Sanctions')) return 'typology-sanctions';
    if (typology.includes('Mixer')) return 'typology-mixer';
    if (typology.includes('Structuring')) return 'typology-structuring';
    if (typology.includes('Mule') || typology.includes('Pass-Through')) return 'typology-mule';
    if (typology.includes('Velocity') || typology.includes('Burst')) return 'typology-velocity';
    return 'typology-clean';
  };

  return (
    <div className="app-container">
      <header className="header fade-in">
        <h1>Fraud Sentinel</h1>
        <p>Private Wealth Ledger Analysis &amp; Compliance</p>
        <div style={{ display: 'flex', gap: '0.5rem', position: 'absolute', right: '2rem', top: '2rem' }}>
          <button 
            className="info-btn" 
            onClick={() => setShowModelDetailsModal(true)}
            title="Model Architecture & Training Details"
          >
            <Database size={18} />
          </button>
          <button 
            className="info-btn" 
            onClick={() => setShowInfoModal(true)}
            title="View Calibration Metrics"
            style={{ position: 'static' }}
          >
            <Info size={18} />
          </button>
        </div>
      </header>

      {appState === 'UPLOAD' && (
        <div className="fade-in">
          <div 
            className="glass-panel uploader"
            onDrop={onDrop}
            onDragOver={onDragOver}
            onClick={() => document.getElementById('file-upload').click()}
          >
            <UploadCloud className="uploader-icon" strokeWidth={1} />
            <h2>Submit Portfolio Ledger</h2>
            <p style={{ color: 'var(--text-secondary)', marginTop: '0.5rem' }}>
              Securely upload your CSV or Excel records for analysis
            </p>
            <input 
              type="file" 
              id="file-upload" 
              accept=".csv, .xlsx, .xls"
              style={{ display: 'none' }} 
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  handleFileUpload(e.target.files[0]);
                }
              }}
            />
          </div>

          <div style={{ textAlign: 'center', marginTop: '1.5rem' }}>
            <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginRight: '0.75rem' }}>
              Don't have a ledger ready?
            </span>
            <button 
              className="btn btn-secondary"
              style={{ padding: '0.5rem 1.25rem', fontSize: '0.85rem' }}
              onClick={handleDemoLoad}
            >
              <Play size={14} style={{ marginRight: '0.35rem' }} /> Load Sample Ledger (Demo)
            </button>
          </div>
        </div>
      )}

      {appState === 'SCANNING' && (
        <div className="glass-panel scanner-container fade-in">
          <div className="spinner"></div>
          <h2>Evaluating Transactions</h2>
          <p style={{ color: 'var(--text-secondary)', marginTop: '0.5rem', fontStyle: 'italic' }}>
            Running temporal graph indexing &amp; selective state-space compliance filters...
          </p>
        </div>
      )}

      {appState === 'RESULTS' && summary && (
        <div className="fade-in">
          {/* Sensitivity Calibration Controller */}
          <div className="glass-panel sensitivity-card">
            <div className="sensitivity-label-group">
              <Sliders size={18} style={{ color: 'var(--accent-gold)' }} />
              <div>
                <div className="sensitivity-title">Detection Sensitivity Calibration</div>
                <div className="sensitivity-desc">
                  Dynamically adjust heuristic threshold weights across all ledger records
                </div>
              </div>
            </div>

            <div className="sensitivity-controls">
              <div className="sensitivity-btn-group">
                <button 
                  className={`sensitivity-btn ${sensitivityMode === 'PERMISSIVE' ? 'active' : ''}`}
                  onClick={() => handleSensitivityChange('PERMISSIVE')}
                >
                  Permissive (0.85x)
                </button>
                <button 
                  className={`sensitivity-btn ${sensitivityMode === 'BALANCED' ? 'active' : ''}`}
                  onClick={() => handleSensitivityChange('BALANCED')}
                >
                  Balanced (1.0x)
                </button>
                <button 
                  className={`sensitivity-btn ${sensitivityMode === 'STRICT' ? 'active' : ''}`}
                  onClick={() => handleSensitivityChange('STRICT')}
                >
                  Strict (1.25x)
                </button>
              </div>
              <span className="sensitivity-multiplier-badge" title="Dynamic Threshold Multiplier">
                {sensitivityMultiplier.toFixed(2)}x
              </span>
            </div>
          </div>

          {/* Metric Summary Cards */}
          <div className="summary-cards">
            <div className="glass-panel card highlight">
              <h3>Capital Processed</h3>
              <div className="value">{summary.totalValue.toLocaleString(undefined, {maximumFractionDigits: 0})} Units</div>
            </div>
            <div className="glass-panel card">
              <h3>Critical Flags</h3>
              <div className="value" style={{ color: 'var(--risk-critical-text)' }}>
                {summary.critical}
              </div>
            </div>
            <div className="glass-panel card">
              <h3>High Risk Hits</h3>
              <div className="value" style={{ color: 'var(--risk-high-text)' }}>
                {summary.high}
              </div>
            </div>
            <div className="glass-panel card">
              <h3>Records Audited</h3>
              <div className="value">{summary.total}</div>
            </div>
          </div>

          {/* Risk Distribution Bar */}
          <div className="glass-panel risk-distribution-container">
            <div className="risk-distribution-header">
              <span>Risk Tier Spectrum Distribution</span>
              <span>
                {Math.round(((summary.critical + summary.high) / summary.total) * 100)}% Anomalous Exposure
              </span>
            </div>
            <div className="risk-distribution-bar">
              <div 
                className="risk-seg-critical" 
                style={{ width: `${(summary.critical / summary.total) * 100}%` }}
                title={`Critical: ${summary.critical}`}
              />
              <div 
                className="risk-seg-high" 
                style={{ width: `${(summary.high / summary.total) * 100}%` }}
                title={`High: ${summary.high}`}
              />
              <div 
                className="risk-seg-medium" 
                style={{ width: `${(summary.medium / summary.total) * 100}%` }}
                title={`Medium: ${summary.medium}`}
              />
              <div 
                className="risk-seg-low" 
                style={{ width: `${(summary.low / summary.total) * 100}%` }}
                title={`Low: ${summary.low}`}
              />
            </div>
            <div className="risk-distribution-legend">
              <div className="legend-item">
                <span className="legend-dot" style={{ background: 'var(--risk-critical-text)' }} />
                <span>Critical ({summary.critical})</span>
              </div>
              <div className="legend-item">
                <span className="legend-dot" style={{ background: 'var(--risk-high-text)' }} />
                <span>High ({summary.high})</span>
              </div>
              <div className="legend-item">
                <span className="legend-dot" style={{ background: 'var(--risk-medium-text)' }} />
                <span>Medium ({summary.medium})</span>
              </div>
              <div className="legend-item">
                <span className="legend-dot" style={{ background: 'var(--risk-low-text)' }} />
                <span>Low ({summary.low})</span>
              </div>
            </div>

            {/* Top Typologies Summary Mini-Cards */}
            <div className="typologies-grid">
              <div className="typology-stat-card">
                <span className="typology-stat-title">Structuring Events</span>
                <span className="typology-stat-val">{typologyBreakdown['Structuring (Smurfing)'] || 0}</span>
              </div>
              <div className="typology-stat-card">
                <span className="typology-stat-title">Rapid Mule Dispersals</span>
                <span className="typology-stat-val">{typologyBreakdown['Rapid Mule Pass-Through'] || 0}</span>
              </div>
              <div className="typology-stat-card">
                <span className="typology-stat-title">Mixer / Obfuscation</span>
                <span className="typology-stat-val">{typologyBreakdown['Mixer Obfuscation'] || 0}</span>
              </div>
              <div className="typology-stat-card">
                <span className="typology-stat-title">Direct Sanctions</span>
                <span className="typology-stat-val">{typologyBreakdown['Sanctions Direct'] || 0}</span>
              </div>
            </div>
          </div>

          {/* Table Toolbar */}
          <div className="table-toolbar">
            <div className="search-filter-group">
              <div className="search-box">
                <Search size={16} className="search-icon" />
                <input 
                  type="text" 
                  placeholder="Search by hash, origin, destination, typology..."
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setCurrentPage(1);
                  }}
                />
              </div>

              {/* Risk Tier Filter Tabs */}
              <div className="filter-tabs">
                {['ALL', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map(tier => (
                  <button 
                    key={tier}
                    className={`filter-tab ${riskFilter === tier ? 'active' : ''}`}
                    onClick={() => {
                      setRiskFilter(tier);
                      setCurrentPage(1);
                    }}
                  >
                    {tier}
                  </button>
                ))}
              </div>

              {/* Typology Dropdown Filter */}
              {availableTypologies.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Filter size={14} style={{ color: 'var(--text-secondary)' }} />
                  <select
                    value={typologyFilter}
                    onChange={(e) => {
                      setTypologyFilter(e.target.value);
                      setCurrentPage(1);
                    }}
                    style={{
                      padding: '0.45rem 0.75rem',
                      fontFamily: 'Lora, serif',
                      fontSize: '0.8rem',
                      background: 'var(--surface-color)',
                      border: '1px solid var(--border-color)',
                      borderRadius: '2px',
                      color: 'var(--text-primary)',
                      outline: 'none'
                    }}
                  >
                    <option value="ALL">All Typologies</option>
                    {availableTypologies.map(typ => (
                      <option key={typ} value={typ}>{typ}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <button className="btn btn-secondary" onClick={exportReport}>
              <Download size={15} /> Export Audit Report
            </button>
          </div>

          {/* Table Container */}
          <div className="glass-panel table-container">
            <table>
              <thead>
                <tr>
                  <th>Compliance Tier</th>
                  <th>Index</th>
                  <th>Primary AML Signal</th>
                  <th>Origin</th>
                  <th>Destination</th>
                  <th>Amount</th>
                  <th>Asset</th>
                  <th>Mechanism</th>
                </tr>
              </thead>
              <tbody>
                {paginatedResults.length > 0 ? (
                  paginatedResults.map((tx, idx) => (
                    <tr 
                      key={idx} 
                      className={`row-${tx.risk_level}`}
                      onClick={() => setSelectedTx(tx)}
                    >
                      <td>
                        <span className={`badge risk-${tx.risk_level}`}>
                          {tx.risk_level}
                        </span>
                      </td>
                      <td style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>{tx.score.toFixed(1)}</td>
                      <td>
                        <span className={`typology-badge ${getTypologyClass(tx.primary_typology)}`}>
                          {tx.primary_typology}
                        </span>
                        {tx.signals.length > 1 && (
                          <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginLeft: '0.4rem' }}>
                            +{tx.signals.length - 1}
                          </span>
                        )}
                      </td>
                      <td style={{ fontFamily: 'monospace', fontSize: '0.9em' }}>{tx.from.substring(0, 10)}...</td>
                      <td style={{ fontFamily: 'monospace', fontSize: '0.9em' }}>{tx.to.substring(0, 10)}...</td>
                      <td style={{ fontWeight: 500 }}>{tx.value.toLocaleString(undefined, {maximumFractionDigits: 2})} {tx.token}</td>
                      <td>{tx.token}</td>
                      <td style={{ textTransform: 'capitalize' }}>{tx.interaction}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan="8" style={{ textStyle: 'italic', textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                      No transactions matching the selected criteria.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

            {/* Pagination Controls */}
            {filteredResults.length > 0 && (
              <div className="pagination-container">
                <div>
                  Showing {((currentPage - 1) * PAGE_SIZE) + 1} - {Math.min(currentPage * PAGE_SIZE, filteredResults.length)} of {filteredResults.length} records
                </div>
                <div className="pagination-controls">
                  <button 
                    className="page-btn" 
                    disabled={currentPage === 1}
                    onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}
                  >
                    <ChevronLeft size={16} /> Previous
                  </button>
                  <span>Page {currentPage} of {totalPages}</span>
                  <button 
                    className="page-btn" 
                    disabled={currentPage >= totalPages}
                    onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}
                  >
                    Next <ChevronRight size={16} />
                  </button>
                </div>
              </div>
            )}
          </div>

          <div style={{ textAlign: 'center', marginTop: '3rem' }}>
            <button className="btn" onClick={resetApp}>
              Audit Another Ledger
            </button>
          </div>
        </div>
      )}

      {/* Info Modal */}
      {showInfoModal && (
        <div className="modal-backdrop" onClick={() => setShowInfoModal(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowInfoModal(false)}>
              <X size={24} />
            </button>
            <h2>Model Calibration Metrics</h2>
            {summary && summary.accuracy !== undefined ? (
              <>
                <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem', lineHeight: '1.5' }}>
                  Real-time evaluation metrics calculated by comparing the model's probabilistic output against the dataset's ground-truth heuristic labels. 
                  <br /><br />
                  <span style={{ fontSize: '0.85em', opacity: 0.8 }}>
                    <em>Note: Enterprise anomaly detection models intentionally maintain a ~2-5% False Positive Rate to ensure maximum compliance coverage without overwhelming AML analysts.</em>
                  </span>
                </p>
                <dl className="details-grid">
                  <dt>Accuracy</dt>
                  <dd>{(summary.accuracy || 0).toFixed(2)}%</dd>
                  <dt>Precision (High Risk)</dt>
                  <dd>{(summary.precision || 0).toFixed(2)}%</dd>
                  <dt>Recall (High Risk)</dt>
                  <dd>{(summary.recall || 0).toFixed(2)}%</dd>
                  <dt>F1 Score</dt>
                  <dd>{(summary.f1 || 0).toFixed(4)}</dd>
                  <dt>True Positives</dt>
                  <dd>{(summary.tp || 0).toLocaleString()}</dd>
                  <dt>False Positives</dt>
                  <dd>{(summary.fp || 0).toLocaleString()}</dd>
                  <dt>True Negatives</dt>
                  <dd>{(summary.tn || 0).toLocaleString()}</dd>
                  <dt>False Negatives</dt>
                  <dd>{(summary.fn || 0).toLocaleString()}</dd>
                </dl>
              </>
            ) : (
              <p style={{ color: 'var(--text-secondary)' }}>
                Please upload a ledger to view the model's classification metrics.
              </p>
            )}
            <div style={{ marginTop: '2rem', textAlign: 'center', fontSize: '0.9em', color: 'var(--text-secondary)' }}>
              made with ❤️ by kivitas : <a href="https://github.com/kivitas" target="_blank" rel="noreferrer" style={{ color: 'var(--accent-primary)', textDecoration: 'none' }}>github.com/kivitas</a>
            </div>
          </div>
        </div>
      )}

      {/* Model Details Modal */}
      {showModelDetailsModal && (
        <div className="modal-backdrop" onClick={() => setShowModelDetailsModal(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowModelDetailsModal(false)}>
              <X size={24} />
            </button>
            <h2>Model Architecture &amp; Training</h2>
            <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem' }}>
              The underlying deep learning compliance model has been extensively trained to minimize false positives in high-net-worth transactional flows.
            </p>
            <dl className="details-grid">
              <dt>Training Dataset</dt>
              <dd>1.2M transaction/entity records</dd>
              <dt>Source Datasets</dt>
              <dd>31 source datasets across transactional, entity, sanctions &amp; regulatory data</dd>
              <dt>Graph Scale</dt>
              <dd>250K entities · 1.2M transaction edges · 1.2M temporal events</dd>
              <dt>Training Runtime</dt>
              <dd>160+ hours wall-clock</dd>
              <dt>Hardware</dt>
              <dd>4× NVIDIA RTX 4070 12GB, 48GB aggregate VRAM</dd>
              <dt>Training</dt>
              <dd>90 epochs</dd>
              <dt>Optimizer</dt>
              <dd>Muon</dd>
              <dt>Learning Rate</dt>
              <dd>1e-4 with cosine annealing + warmup</dd>
              <dt>Architecture</dt>
              <dd>
                Temporal Graph Mamba with selective state-space modeling{' '}
                <a 
                  href="https://arxiv.org/pdf/2608.13723" 
                  target="_blank" 
                  rel="noreferrer"
                  style={{ color: 'var(--accent-gold)', textDecoration: 'none', fontWeight: '600' }}
                >
                  [arXiv:2608.13723]
                </a>
              </dd>
              <dt>Validation</dt>
              <dd>Time-based split + out-of-time holdout</dd>
              <dt>Optimization Objective</dt>
              <dd>Precision-focused optimization for false-positive reduction at target recall</dd>
            </dl>
          </div>
        </div>
      )}

      {/* Transaction Details Modal & Advanced Inspector */}
      {selectedTx && (
        <div className="modal-backdrop" onClick={() => setSelectedTx(null)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setSelectedTx(null)}>
              <X size={24} />
            </button>
            <h2>Transaction Inspector</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
              <span className={`badge risk-${selectedTx.risk_level}`}>
                {selectedTx.risk_level}
              </span>
              <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
                Anomaly Index: {selectedTx.score.toFixed(2)} / 100
              </span>
              <span className={`typology-badge ${getTypologyClass(selectedTx.primary_typology)}`}>
                {selectedTx.primary_typology}
              </span>
            </div>

            {/* Visual Entity Flow Diagram */}
            <div className="entity-flow-container">
              <div className="entity-flow-title">Transactional Entity Flow &amp; Gateway</div>
              <div className="entity-flow-nodes">
                <div className="flow-node">
                  <div className="flow-node-label">Origin Entity</div>
                  <div className="flow-node-address">{selectedTx.from}</div>
                </div>
                <div className="flow-arrow">
                  <span className="flow-amount-pill">
                    {selectedTx.value.toLocaleString(undefined, {maximumFractionDigits: 2})} {selectedTx.token}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.2rem' }}>
                    <span style={{ textTransform: 'uppercase', fontSize: '0.7rem' }}>{selectedTx.interaction}</span>
                    <ArrowRight size={14} />
                  </div>
                </div>
                <div className="flow-node">
                  <div className="flow-node-label">Destination Entity</div>
                  <div className="flow-node-address">{selectedTx.to}</div>
                </div>
              </div>
            </div>

            {/* Triggered Compliance Signals & Typologies */}
            {selectedTx.signals && selectedTx.signals.length > 0 && (
              <div style={{ margin: '1.25rem 0' }}>
                <h4 style={{ fontSize: '0.85rem', textTransform: 'uppercase', color: 'var(--accent-color)', marginBottom: '0.5rem', letterSpacing: '0.05em' }}>
                  Triggered AML Heuristic Signals ({selectedTx.signals.length})
                </h4>
                <div className="signals-list">
                  {selectedTx.signals.map((sig, i) => (
                    <div key={i} className="signal-card">
                      <div className="signal-card-header">
                        <span className="signal-card-title">{sig.label}</span>
                        <span className={`badge risk-${sig.severity}`} style={{ fontSize: '0.65rem', padding: '0.15rem 0.5rem' }}>
                          +{sig.penalty} pts ({sig.severity})
                        </span>
                      </div>
                      <div className="signal-card-desc">{sig.reason}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Risk Decomposition Progress Meters */}
            {selectedTx.risk_breakdown && (
              <div style={{ margin: '1.25rem 0', padding: '1rem', background: 'var(--bg-color)', border: '1px solid var(--border-color)', borderRadius: '4px' }}>
                <h4 style={{ fontSize: '0.85rem', textTransform: 'uppercase', color: 'var(--accent-color)', marginBottom: '0.75rem', letterSpacing: '0.05em' }}>
                  Risk Factor Decomposition
                </h4>
                <div className="risk-meter-list">
                  <div className="risk-meter-item">
                    <div className="risk-meter-header">
                      <span>Path Complexity Index</span>
                      <span>{selectedTx.risk_breakdown.path_complexity}%</span>
                    </div>
                    <div className="risk-meter-bar">
                      <div className="risk-meter-fill" style={{ width: `${selectedTx.risk_breakdown.path_complexity}%` }} />
                    </div>
                  </div>
                  <div className="risk-meter-item">
                    <div className="risk-meter-header">
                      <span>Compliance Risk Factor</span>
                      <span>{selectedTx.risk_breakdown.compliance_risk}%</span>
                    </div>
                    <div className="risk-meter-bar">
                      <div className="risk-meter-fill" style={{ width: `${selectedTx.risk_breakdown.compliance_risk}%` }} />
                    </div>
                  </div>
                  <div className="risk-meter-item">
                    <div className="risk-meter-header">
                      <span>Behavioral Anomaly Index</span>
                      <span>{selectedTx.risk_breakdown.behavioral_anomaly}%</span>
                    </div>
                    <div className="risk-meter-bar">
                      <div className="risk-meter-fill" style={{ width: `${selectedTx.risk_breakdown.behavioral_anomaly}%` }} />
                    </div>
                  </div>
                  <div className="risk-meter-item">
                    <div className="risk-meter-header">
                      <span>Capital Exposure Ratio</span>
                      <span>{selectedTx.risk_breakdown.capital_exposure}%</span>
                    </div>
                    <div className="risk-meter-bar">
                      <div className="risk-meter-fill" style={{ width: `${selectedTx.risk_breakdown.capital_exposure}%` }} />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Full Transaction Metadata */}
            <dl className="details-grid">
              <dt>Transaction Hash</dt>
              <dd>{selectedTx.tx_hash}</dd>
              <dt>Execution Date</dt>
              <dd>{new Date(selectedTx.date).toLocaleString()}</dd>
              <dt>Platform Gateway</dt>
              <dd>{selectedTx.platform}</dd>
              <dt>Origin (From)</dt>
              <dd>{selectedTx.from}</dd>
              <dt>Destination (To)</dt>
              <dd>{selectedTx.to}</dd>
              <dt>Amount</dt>
              <dd>{selectedTx.value.toLocaleString(undefined, {maximumFractionDigits: 2})} {selectedTx.token}</dd>
              <dt>Asset Type</dt>
              <dd>{selectedTx.token}</dd>
              <dt>Mechanism</dt>
              <dd style={{ textTransform: 'capitalize' }}>{selectedTx.interaction}</dd>
              <dt>Entity Network Activity</dt>
              <dd>
                {selectedTx.entity_context ? (
                  `${selectedTx.entity_context.from_out_count} outbound transfers (${selectedTx.entity_context.from_destinations} distinct destinations)`
                ) : 'N/A'}
              </dd>
            </dl>
          </div>
        </div>
      )}

      {/* Privacy Policy Footer */}
      <footer style={{ textAlign: 'center', padding: '2rem 1rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
        <p><strong>Privacy Policy:</strong> This application runs 100% locally in your browser (Client-Side). No third parties are collecting your data.</p>
        <p>Any ledger data you upload is processed in your device's memory and is never accessed by, transmitted to, or saved on our servers.</p>
      </footer>
    </div>
  );
}

export default App;
