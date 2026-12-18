import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  ChartIcon,
  Drawer,
  FieldIcon,
  IconButton,
  KeyboardIcon,
  LeafIcon,
  MapIcon,
  PanelLeftIcon,
  PanelRightIcon,
  cn,
} from '@/components/ui';
import { ThemeToggle } from '../theme';
import { ShellContext, type CompactPanel, type ShellApi } from './ShellContext';
import { useMediaQuery } from './use-media-query';

export interface AppShellProps {
  /** API health indicator. */
  readonly healthSlot?: ReactNode;
  /** User menu. */
  readonly userSlot?: ReactNode;
  /** Setup and run panel (the "Field" section on phones and tablets). */
  readonly setupPanel: ReactNode;
  /** Fluid map area. It must always stay mounted and visible on a desktop. */
  readonly map: ReactNode;
  /** Farm summary or selected cell (the "Results" section on phones and tablets). */
  readonly inspector: ReactNode;
  /**
   * The one primary action, kept in reach on phones and tablets (for example "Analyze"). It sits
   * above the Field / Map / Results bar and is not shown on desktop, where the setup panel has it.
   */
  readonly compactAction?: ReactNode;
  /** Opens the keyboard shortcut sheet. Defaults to pressing "?" for the workspace to handle. */
  readonly onOpenShortcuts?: () => void;
}

/** From this width the inspector sits beside the map. Below it, it is an overlay drawer. */
export const WIDE_QUERY = '(min-width: 1280px)';
/** From this width the setup panel sits beside the map. Below it, the workspace is three sections. */
export const DESKTOP_QUERY = '(min-width: 1024px)';

const SECTIONS: readonly {
  readonly panel: CompactPanel;
  readonly label: string;
  readonly icon: ReactNode;
}[] = [
  { panel: 'field', label: 'Field', icon: <FieldIcon size={20} /> },
  { panel: 'map', label: 'Map', icon: <MapIcon size={20} /> },
  { panel: 'results', label: 'Results', icon: <ChartIcon size={20} /> },
];

/** The workspace handles "?" itself (it owns the shortcut sheet), so the button asks it the same way. */
function pressQuestionMark(): void {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
}

function Brand() {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-control bg-accent text-accent-fg"
      >
        <LeafIcon size={18} />
      </span>
      <h1 className="truncate text-md font-semibold tracking-tight text-fg">Farmland Insights</h1>
    </div>
  );
}

function SectionBar({
  active,
  onSelect,
}: {
  readonly active: CompactPanel;
  readonly onSelect: (panel: CompactPanel) => void;
}) {
  return (
    <nav aria-label="Workspace sections" className="grid grid-cols-3 border-t border-border">
      {SECTIONS.map(({ panel, label, icon }) => {
        const current = panel === active;
        return (
          <button
            key={panel}
            type="button"
            aria-current={current ? 'page' : undefined}
            onClick={() => {
              onSelect(panel);
            }}
            className={cn(
              'relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-sm font-medium',
              'transition-colors hover:bg-surface-muted active:bg-accent-subtle',
              current ? 'text-accent' : 'text-fg-muted',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'absolute inset-x-6 top-0 h-0.5 rounded-b-full transition-colors',
                current ? 'bg-accent' : 'bg-transparent',
              )}
            />
            {icon}
            {label}
          </button>
        );
      })}
    </nav>
  );
}

/**
 * The workspace shell. It is exactly the height of the window (100dvh) and never scrolls the page:
 * only the side panels scroll inside it.
 *
 * - 1280px and wider: 56px top bar, setup panel, fluid map, collapsible inspector.
 * - 1024 to 1279px: the inspector becomes an overlay drawer.
 * - Under 1024px (tablets and phones): the map fills the screen, with Field and Results as
 *   full-screen sections picked from a bottom bar, and one persistent primary action above it.
 *
 * It holds no feature logic; features arrive through the typed slots.
 */
export function AppShell({
  healthSlot,
  userSlot,
  setupPanel,
  map,
  inspector,
  compactAction,
  onOpenShortcuts = pressQuestionMark,
}: AppShellProps) {
  const isWide = useMediaQuery(WIDE_QUERY, true);
  const isDesktop = useMediaQuery(DESKTOP_QUERY, true);
  const isCompact = !isDesktop;
  // Separate states so resizing never pops a drawer open, or hides a panel the user left open.
  const [wideOpen, setWideOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(true);
  const [compactPanel, setCompactPanel] = useState<CompactPanel>('map');

  const activePanel: CompactPanel = isCompact ? compactPanel : 'map';
  const inspectorOpen = isCompact ? compactPanel === 'results' : isWide ? wideOpen : drawerOpen;

  const setOpen = useCallback(
    (open: boolean) => {
      if (isCompact) setCompactPanel(open ? 'results' : 'map');
      else if (isWide) setWideOpen(open);
      else setDrawerOpen(open);
    },
    [isCompact, isWide],
  );
  const showPanel = useCallback(
    (panel: CompactPanel) => {
      if (isCompact) setCompactPanel(panel);
    },
    [isCompact],
  );

  const api = useMemo<ShellApi>(
    () => ({
      isWide,
      isCompact,
      inspectorOpen,
      openInspector: () => {
        setOpen(true);
      },
      closeInspector: () => {
        setOpen(false);
      },
      toggleInspector: () => {
        setOpen(!inspectorOpen);
      },
      activePanel,
      showPanel,
    }),
    [isWide, isCompact, inspectorOpen, setOpen, activePanel, showPanel],
  );

  const setupHidden = isCompact ? activePanel !== 'field' : !setupOpen;
  const inspectorHidden = isCompact ? activePanel !== 'results' : !wideOpen;
  // In the compact layout a section covers the map, which stays mounted underneath it.
  const sectionClasses = 'absolute inset-0 z-10 overflow-y-auto bg-surface';

  return (
    <ShellContext.Provider value={api}>
      {/* relative + overflow-hidden: visually hidden (absolute) text inside a scrolling panel must
          not stretch the page, which is what made the document taller than the window. */}
      <div className="relative flex h-dvh flex-col overflow-hidden bg-bg text-fg">
        <a
          href="#map"
          onClick={() => {
            showPanel('map');
          }}
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:shadow-float"
        >
          Skip to map
        </a>

        <header className="flex h-(--topbar-height) shrink-0 items-center gap-1 border-b border-border bg-surface px-3 sm:gap-2 sm:px-4">
          <Brand />
          <div className="min-w-2 flex-1" />
          <a
            href="/ml-clusters"
            target="_blank"
            rel="noopener noreferrer"
            className="border-border bg-surface-muted text-fg hover:bg-border inline-flex items-center rounded-control border px-3 py-1.5 text-sm font-medium"
          >
            Crop clusters ↗
          </a>
          <a
            href="/ml-delineate"
            target="_blank"
            rel="noopener noreferrer"
            className="border-border bg-surface-muted text-fg hover:bg-border inline-flex items-center rounded-control border px-3 py-1.5 text-sm font-medium"
          >
            Delineate fields ↗
          </a>
          {healthSlot}
          {userSlot}
          <ThemeToggle />
          {isCompact ? null : (
            <>
              <IconButton
                label="Keyboard shortcuts"
                icon={<KeyboardIcon size={18} />}
                onClick={onOpenShortcuts}
              />
              <span aria-hidden="true" className="mx-1 h-6 w-px bg-border" />
              <IconButton
                label={setupOpen ? 'Hide setup panel' : 'Show setup panel'}
                icon={<PanelLeftIcon size={18} />}
                aria-expanded={setupOpen}
                aria-controls="setup-panel"
                onClick={() => {
                  setSetupOpen(!setupOpen);
                }}
              />
              <IconButton
                label={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
                icon={<PanelRightIcon size={18} />}
                aria-expanded={inspectorOpen}
                aria-controls="inspector-panel"
                onClick={api.toggleInspector}
              />
            </>
          )}
        </header>

        <div className={cn('min-h-0 flex-1', isCompact ? 'relative' : 'flex')}>
          <aside
            id="setup-panel"
            aria-label="Setup"
            hidden={setupHidden}
            className={cn(
              'fi-scroll min-h-0',
              isCompact
                ? sectionClasses
                : 'relative w-(--setup-width) shrink-0 overflow-y-auto border-r border-border bg-surface',
            )}
          >
            <div className="mx-auto w-full max-w-2xl">{setupPanel}</div>
          </aside>
          <main
            id="map"
            aria-label="Map"
            tabIndex={-1}
            className={cn(
              // isolate: the map's own z-indexes stay below the Field and Results sections.
              'isolate bg-surface-muted outline-none',
              isCompact ? 'absolute inset-0' : 'relative min-w-0 flex-1',
            )}
          >
            {map}
          </main>
          {isDesktop && !isWide ? null : (
            <aside
              id="inspector-panel"
              aria-label="Inspector"
              hidden={inspectorHidden}
              className={cn(
                'fi-scroll min-h-0',
                isCompact
                  ? sectionClasses
                  : 'relative w-(--inspector-width) shrink-0 overflow-y-auto border-l border-border bg-surface',
              )}
            >
              <div className="mx-auto w-full max-w-2xl">{inspector}</div>
            </aside>
          )}
        </div>

        {isCompact ? (
          <div className="shrink-0 bg-surface pb-[env(safe-area-inset-bottom)]">
            {compactAction ? (
              <div className="border-t border-border px-4 py-3">
                <div className="mx-auto w-full max-w-2xl">{compactAction}</div>
              </div>
            ) : null}
            <SectionBar active={activePanel} onSelect={showPanel} />
          </div>
        ) : null}

        {isDesktop && !isWide ? (
          <Drawer open={drawerOpen} onOpenChange={setDrawerOpen} title="Inspector">
            {inspector}
          </Drawer>
        ) : null}
      </div>
    </ShellContext.Provider>
  );
}
