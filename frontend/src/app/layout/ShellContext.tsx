import { createContext, useContext } from 'react';

/** The three sections of the phone and tablet layout. */
export type CompactPanel = 'field' | 'map' | 'results';

export interface ShellApi {
  /** At least 1280px wide: inspector sits beside the map. Below that it is an overlay drawer. */
  readonly isWide: boolean;
  /** Under 1024px (phones and tablets): the workspace is three sections, Field / Map / Results. */
  readonly isCompact: boolean;
  readonly inspectorOpen: boolean;
  /** Feature code calls this when something is selected (for example a map cell). */
  readonly openInspector: () => void;
  readonly closeInspector: () => void;
  readonly toggleInspector: () => void;
  /** Which section is showing in the compact layout. Always 'map' on larger screens. */
  readonly activePanel: CompactPanel;
  /** Switches section in the compact layout. A no-op on larger screens. */
  readonly showPanel: (panel: CompactPanel) => void;
}

export const ShellContext = createContext<ShellApi | null>(null);

/** Lets content placed in the shell's slots control the inspector. */
export function useShell(): ShellApi {
  const api = useContext(ShellContext);
  if (api === null) {
    throw new Error('useShell must be used inside an <AppShell>.');
  }
  return api;
}
