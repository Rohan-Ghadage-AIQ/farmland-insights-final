import { useSyncExternalStore } from 'react';
import { DEFAULT_PALETTE_MODE, isPaletteMode, type PaletteMode } from '@/domain';

/**
 * The colour-blind view preference. One store for the whole app, so the layer panel (which flips
 * it) and the map slot (which colours the grid and legend) always agree. It is remembered in
 * localStorage; where storage is missing or blocked (private windows, tests) it simply lives in
 * memory for the session.
 */

export const PALETTE_STORAGE_KEY = 'farmland-insights.palette-mode';

export interface PaletteStore {
  readonly get: () => PaletteMode;
  readonly set: (mode: PaletteMode) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

/** `getStorage` is a function so that even touching `window.localStorage` can throw safely. */
export function createPaletteStore(
  getStorage: () => Pick<Storage, 'getItem' | 'setItem'> | null = defaultStorage,
): PaletteStore {
  const listeners = new Set<() => void>();
  let current: PaletteMode | null = null;

  const read = (): PaletteMode => {
    try {
      const stored = getStorage()?.getItem(PALETTE_STORAGE_KEY);
      if (isPaletteMode(stored)) return stored;
    } catch {
      // Storage unavailable: fall through to the default.
    }
    return DEFAULT_PALETTE_MODE;
  };

  return {
    get() {
      current ??= read();
      return current;
    },
    set(mode) {
      if (!isPaletteMode(mode)) return;
      current = mode;
      try {
        getStorage()?.setItem(PALETTE_STORAGE_KEY, mode);
      } catch {
        // Quota or blocked storage: the choice still holds for this session.
      }
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function defaultStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const paletteStore = createPaletteStore();

/** The current palette and a setter. Every component that calls it sees the same value. */
export function usePaletteMode(
  store: PaletteStore = paletteStore,
): [PaletteMode, (mode: PaletteMode) => void] {
  const mode = useSyncExternalStore(store.subscribe, store.get, () => DEFAULT_PALETTE_MODE);
  return [mode, store.set];
}
