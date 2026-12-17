import { useCallback, useEffect, useState } from 'react';

/**
 * Whether a floating map panel should start open: only on a screen at least `minWidth` pixels wide
 * (and `minHeight` tall), so small screens start with the field clear. Where `matchMedia` does not
 * exist (older test environments) it answers "open", like a wide desktop.
 */
export function startsOpen(minWidth: number, minHeight = 0): boolean {
  if (typeof window.matchMedia !== 'function') return true;
  return window.matchMedia(
    `(min-width: ${String(minWidth)}px) and (min-height: ${String(minHeight)}px)`,
  ).matches;
}

/**
 * Below this width or window height the floating panels (Map options, Colour the map by) start
 * collapsed, so they do not cover the field. Both panels use the same rule: they are open together
 * only where the map is big enough to show them and the field.
 */
export const PANEL_OPEN_MIN_WIDTH = 1280;
export const PANEL_OPEN_MIN_HEIGHT = 800;

/** Kept as names for the two panels; they share one rule. */
export const LAYER_PANEL_OPEN_FROM = PANEL_OPEN_MIN_WIDTH;
export const COLOUR_PICKER_OPEN_FROM = PANEL_OPEN_MIN_WIDTH;
export const COLOUR_PICKER_OPEN_MIN_HEIGHT = PANEL_OPEN_MIN_HEIGHT;
export const LAYER_PANEL_OPEN_MIN_HEIGHT = PANEL_OPEN_MIN_HEIGHT;

/** Phones (Tailwind's `sm` breakpoint and below): two open panels would cover each other. */
export const PHONE_MAX_WIDTH = 639;

export function isPhone(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(`(max-width: ${String(PHONE_MAX_WIDTH)}px)`).matches;
}

/**
 * Open/closed state for a floating map panel. On a phone only one panel is open at a time:
 * opening one closes the others that use this hook. Elsewhere panels are independent.
 */
const panelOpened = new EventTarget();

export function useFloatingPanel(
  id: string,
  defaultOpen: boolean,
): readonly [boolean, (next: boolean) => void] {
  const [open, setOpenState] = useState(defaultOpen);

  useEffect(() => {
    const onOpened = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail !== id && isPhone()) setOpenState(false);
    };
    panelOpened.addEventListener('opened', onOpened);
    return () => {
      panelOpened.removeEventListener('opened', onOpened);
    };
  }, [id]);

  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      if (next) panelOpened.dispatchEvent(new CustomEvent('opened', { detail: id }));
    },
    [id],
  );

  return [open, setOpen] as const;
}
