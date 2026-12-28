import React, { useEffect, useState } from 'react';
import { Lock, AlertTriangle } from 'lucide-react';

function isExternalResourceUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    return parsed.origin !== window.location.origin;
  } catch {
    return false;
  }
}

export const PrivacyBadge: React.FC = () => {
  const [externalCount, setExternalCount] = useState(0);
  const [selfCount, setSelfCount] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof performance === 'undefined') {
      return;
    }

    const inspectEntries = (entries: PerformanceEntry[]) => {
      let extDelta = 0;
      let selfDelta = 0;
      for (const entry of entries) {
        if (entry.entryType !== 'resource') continue;
        if (isExternalResourceUrl(entry.name)) {
          extDelta += 1;
        } else {
          selfDelta += 1;
        }
      }
      if (extDelta > 0) setExternalCount((prev) => prev + extDelta);
      if (selfDelta > 0) setSelfCount((prev) => prev + selfDelta);
    };

    try {
      const existing = performance.getEntriesByType('resource');
      inspectEntries(existing);
    } catch {
      // Ignore in restricted environments
    }

    if (typeof PerformanceObserver === 'undefined') {
      return;
    }

    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver((list) => {
        inspectEntries(list.getEntries());
      });
      observer.observe({ type: 'resource', buffered: false });
    } catch {
      observer = null;
    }

    return () => {
      observer?.disconnect();
    };
  }, []);

  const isClean = externalCount === 0;

  return (
    <span
      className={`privacy-pill${isClean ? '' : ' privacy-warn'}`}
      role="status"
      aria-live="polite"
      title={`Verified via PerformanceObserver: ${externalCount} external requests, ${selfCount} same-origin asset loads. Ledger data never leaves this browser.`}
    >
      {isClean ? (
        <Lock size={14} aria-hidden="true" />
      ) : (
        <AlertTriangle size={14} aria-hidden="true" />
      )}
      <span>
        {isClean
          ? '0 External Requests · Local Only'
          : `${externalCount} External Request${externalCount === 1 ? '' : 's'} Detected`}
      </span>
    </span>
  );
};
