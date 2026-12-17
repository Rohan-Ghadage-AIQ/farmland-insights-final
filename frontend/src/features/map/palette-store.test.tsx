import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPaletteStore, PALETTE_STORAGE_KEY, usePaletteMode } from './palette-store';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe('createPaletteStore', () => {
  it('defaults to the standard palette', () => {
    expect(createPaletteStore(() => memoryStorage()).get()).toBe('standard');
  });

  it('reads a remembered colour-blind choice', () => {
    const storage = memoryStorage({ [PALETTE_STORAGE_KEY]: 'colourblind' });
    expect(createPaletteStore(() => storage).get()).toBe('colourblind');
  });

  it('ignores a stored value it does not know', () => {
    const storage = memoryStorage({ [PALETTE_STORAGE_KEY]: 'neon' });
    expect(createPaletteStore(() => storage).get()).toBe('standard');
  });

  it('remembers a change and tells subscribers, once per change', () => {
    const storage = memoryStorage();
    const store = createPaletteStore(() => storage);
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    store.set('colourblind');
    expect(store.get()).toBe('colourblind');
    expect(storage.data.get(PALETTE_STORAGE_KEY)).toBe('colourblind');
    expect(calls).toBe(1);
    off();
    store.set('standard');
    expect(calls).toBe(1);
  });

  it('works without any storage', () => {
    const store = createPaletteStore(() => null);
    expect(store.get()).toBe('standard');
    store.set('colourblind');
    expect(store.get()).toBe('colourblind');
  });

  it('works when touching storage throws, on read and on write', () => {
    const store = createPaletteStore(() => {
      throw new Error('blocked');
    });
    expect(store.get()).toBe('standard');
    expect(() => {
      store.set('colourblind');
    }).not.toThrow();
    expect(store.get()).toBe('colourblind');
  });

  it('works when the write itself fails (quota)', () => {
    const store = createPaletteStore(() => ({
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    }));
    store.set('colourblind');
    expect(store.get()).toBe('colourblind');
  });

  it('refuses a value that is not a palette', () => {
    const store = createPaletteStore(() => memoryStorage());
    // @ts-expect-error: deliberately not a PaletteMode
    store.set('neon');
    expect(store.get()).toBe('standard');
  });
});

describe('usePaletteMode', () => {
  let store = createPaletteStore(() => memoryStorage());
  beforeEach(() => {
    store = createPaletteStore(() => memoryStorage());
  });

  it('returns the mode and a setter, and re-renders on change', () => {
    const { result } = renderHook(() => usePaletteMode(store));
    expect(result.current[0]).toBe('standard');
    act(() => {
      result.current[1]('colourblind');
    });
    expect(result.current[0]).toBe('colourblind');
  });

  it('keeps every component using the same store in step', () => {
    const first = renderHook(() => usePaletteMode(store));
    const second = renderHook(() => usePaletteMode(store));
    act(() => {
      first.result.current[1]('colourblind');
    });
    expect(second.result.current[0]).toBe('colourblind');
  });
});
