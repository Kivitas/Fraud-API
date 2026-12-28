import { clear, del, get, set } from 'idb-keyval';
import type {
  AnalysisResult,
  EngineConfig,
  EntityReviewRecord,
} from '../../core/types.ts';

export type ThemeMode = 'light' | 'dark';

export interface SavedSessionPayload {
  savedAtIso: string;
  sourceLabel: string;
  config: EngineConfig;
  reviews: Record<string, EntityReviewRecord>;
  result: AnalysisResult;
}

const THEME_KEY = 'fraud-sentinel:theme';
const SESSION_KEY = 'fraud-sentinel:saved-session';
const OPT_IN_KEY = 'fraud-sentinel:remember-session';

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

export async function loadThemePreference(): Promise<ThemeMode> {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(THEME_KEY);
      if (stored === 'dark' || stored === 'light') {
        return stored;
      }
    }
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
    }
  } catch {
    // Default to light if storage is unavailable
  }
  return 'light';
}

export function saveThemePreference(theme: ThemeMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_KEY, theme);
    }
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export async function loadOptInFlag(): Promise<boolean> {
  if (!hasIndexedDb()) return false;
  try {
    const val = await get<boolean>(OPT_IN_KEY);
    return val === true;
  } catch {
    return false;
  }
}

export async function saveOptInFlag(enabled: boolean): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await set(OPT_IN_KEY, enabled);
    if (!enabled) {
      await del(SESSION_KEY);
    }
  } catch {
    // Ignore IndexedDB unavailability
  }
}

export async function loadSavedSession(): Promise<SavedSessionPayload | null> {
  if (!hasIndexedDb()) return null;
  try {
    const optIn = await get<boolean>(OPT_IN_KEY);
    if (!optIn) return null;
    const payload = await get<SavedSessionPayload>(SESSION_KEY);
    if (!payload || !payload.result || !payload.config) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function saveSessionSnapshot(
  payload: SavedSessionPayload
): Promise<boolean> {
  if (!hasIndexedDb()) return false;
  try {
    await set(OPT_IN_KEY, true);
    await set(SESSION_KEY, payload);
    return true;
  } catch {
    return false;
  }
}

export async function purgeLocalSessionData(): Promise<void> {
  if (hasIndexedDb()) {
    try {
      await del(SESSION_KEY);
      await del(OPT_IN_KEY);
      await clear();
    } catch {
      // Ignore cleanup errors
    }
  }
}
