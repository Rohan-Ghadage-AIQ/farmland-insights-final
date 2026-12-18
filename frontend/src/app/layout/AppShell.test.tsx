import type { ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMatchMedia, type MediaQueryController } from '@/components/ui/test-support';
import { TestProviders } from '../test-utils';
import { AppShell, DESKTOP_QUERY, WIDE_QUERY } from './AppShell';
import { useShell } from './ShellContext';

let media: MediaQueryController | undefined;
let restoreMatchMedia: (() => void) | undefined;
afterEach(() => {
  media?.restore();
  media = undefined;
  restoreMatchMedia?.();
  restoreMatchMedia = undefined;
});

function OpenInspectorButton() {
  const { openInspector } = useShell();
  return (
    <button type="button" onClick={openInspector}>
      Select a cell
    </button>
  );
}

/** wide: 1280px and up. medium: 1024 to 1279px. compact: phones and tablets. */
type Size = 'wide' | 'medium' | 'compact';

function setScreenSize(size: Size): void {
  const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  const matches = (query: string): boolean =>
    query === WIDE_QUERY ? size === 'wide' : query === DESKTOP_QUERY ? size !== 'compact' : false;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) =>
      ({
        matches: matches(query),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  });
  restoreMatchMedia = () => {
    if (original) Object.defineProperty(window, 'matchMedia', original);
    else Reflect.deleteProperty(window, 'matchMedia');
  };
}

function renderShell({
  size = 'wide',
  compactAction,
  onOpenShortcuts,
}: {
  readonly size?: Size;
  readonly compactAction?: ReactNode;
  readonly onOpenShortcuts?: () => void;
} = {}) {
  setScreenSize(size);
  const user = userEvent.setup();
  render(
    <TestProviders>
      <AppShell
        healthSlot={<span>health slot</span>}
        userSlot={<span>user slot</span>}
        setupPanel={<p>setup content</p>}
        map={
          <>
            <p>map content</p>
            <OpenInspectorButton />
          </>
        }
        inspector={<p>inspector content</p>}
        {...(compactAction === undefined ? {} : { compactAction })}
        {...(onOpenShortcuts === undefined ? {} : { onOpenShortcuts })}
      />
    </TestProviders>,
  );
  return { user };
}

describe('AppShell on a wide screen', () => {
  it('provides banner, setup, map and inspector landmarks, each holding its slot', () => {
    renderShell();

    expect(
      within(screen.getByRole('banner')).getByRole('heading', {
        level: 1,
        name: 'Farmland Insights',
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('complementary', { name: 'Setup' })).getByText('setup content'),
    ).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByText('map content')).toBeInTheDocument();
    expect(
      within(screen.getByRole('complementary', { name: 'Inspector' })).getByText(
        'inspector content',
      ),
    ).toBeInTheDocument();
  });

  it('is exactly one window tall and never scrolls the page', () => {
    renderShell();
    const shell = screen.getByRole('banner').parentElement;

    expect(shell).toHaveClass('h-dvh', 'overflow-hidden');
  });

  it('puts the health slot, user slot, theme toggle and panel buttons in the top bar', () => {
    renderShell();
    const bar = screen.getByRole('banner');

    expect(within(bar).getByText('health slot')).toBeInTheDocument();
    expect(within(bar).getByText('user slot')).toBeInTheDocument();
    expect(
      within(bar).getByRole('button', { name: /Switch to (dark|light) theme/ }),
    ).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Hide setup panel' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Hide inspector' })).toBeInTheDocument();
  });

  it('offers crop clusters and delineate fields links opening in a new tab', () => {
    renderShell();
    const bar = screen.getByRole('banner');

    expect(within(bar).getByRole('link', { name: 'Crop clusters ↗' })).toHaveAttribute(
      'href',
      '/ml-clusters',
    );
    const delineate = within(bar).getByRole('link', { name: 'Delineate fields ↗' });
    expect(delineate).toHaveAttribute('href', '/ml-delineate');
    expect(delineate).toHaveAttribute('target', '_blank');
    expect(delineate).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('offers a skip link straight to the map', () => {
    renderShell();

    expect(screen.getByRole('link', { name: 'Skip to map' })).toHaveAttribute('href', '#map');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'map');
  });

  it('has no section bar and no desktop notice', () => {
    renderShell();

    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByText(/best on a desktop screen/i)).not.toBeInTheDocument();
  });

  it('collapses and restores the inspector with its toggle, reporting the state', async () => {
    const { user } = renderShell();
    const toggle = screen.getByRole('button', { name: 'Hide inspector' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    await user.click(toggle);

    expect(screen.queryByRole('complementary', { name: 'Inspector' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show inspector' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );

    await user.click(screen.getByRole('button', { name: 'Show inspector' }));

    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeInTheDocument();
  });

  it('collapses and restores the setup panel too, keeping it mounted', async () => {
    const { user } = renderShell();

    await user.click(screen.getByRole('button', { name: 'Hide setup panel' }));

    expect(screen.queryByRole('complementary', { name: 'Setup' })).not.toBeInTheDocument();
    expect(screen.getByText('setup content')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show setup panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );

    await user.click(screen.getByRole('button', { name: 'Show setup panel' }));

    expect(screen.getByRole('complementary', { name: 'Setup' })).toBeInTheDocument();
  });

  it('keeps the inspector mounted while collapsed so its state is not lost', async () => {
    const { user } = renderShell();

    await user.click(screen.getByRole('button', { name: 'Hide inspector' }));

    expect(screen.getByText('inspector content')).toBeInTheDocument();
  });

  it('lets content in a slot open the inspector through useShell', async () => {
    const { user } = renderShell();
    await user.click(screen.getByRole('button', { name: 'Hide inspector' }));

    await user.click(screen.getByRole('button', { name: 'Select a cell' }));

    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
  });

  it('asks the workspace to open the shortcut sheet from the header button', async () => {
    const onOpenShortcuts = vi.fn();
    const { user } = renderShell({ onOpenShortcuts });

    await user.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));

    expect(onOpenShortcuts).toHaveBeenCalledOnce();
  });

  it('by default presses "?" so the workspace opens its own shortcut sheet', async () => {
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    window.addEventListener('keydown', listener);
    const { user } = renderShell();

    await user.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    window.removeEventListener('keydown', listener);

    expect(seen).toContain('?');
  });

  it('does not show the compact action on a desktop', () => {
    renderShell({ compactAction: <button type="button">Analyze now</button> });

    expect(screen.queryByRole('button', { name: 'Analyze now' })).not.toBeInTheDocument();
  });
});

describe('AppShell on a mid-sized screen (1024 to 1279px)', () => {
  it('shows the setup panel beside the map and the inspector as a drawer', async () => {
    const { user } = renderShell({ size: 'medium' });

    expect(screen.getByRole('complementary', { name: 'Setup' })).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show inspector' }));

    const drawer = screen.getByRole('dialog', { name: 'Inspector' });
    expect(within(drawer).getByText('inspector content')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the drawer when content selects something', async () => {
    const { user } = renderShell({ size: 'medium' });

    await user.click(screen.getByRole('button', { name: 'Select a cell' }));

    expect(screen.getByRole('dialog', { name: 'Inspector' })).toBeInTheDocument();
  });
});

describe('AppShell on a tablet or phone', () => {
  it('starts on the map, with Field and Results sections one tap away', () => {
    renderShell({ size: 'compact' });

    const bar = screen.getByRole('navigation', { name: 'Workspace sections' });
    expect(within(bar).getByRole('button', { name: 'Map' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('main')).toBeVisible();
    expect(screen.queryByRole('complementary', { name: 'Setup' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).not.toBeInTheDocument();
  });

  it('shows the Field section over the map, then the Results section, keeping all three mounted', async () => {
    const { user } = renderShell({ size: 'compact' });
    const bar = screen.getByRole('navigation', { name: 'Workspace sections' });

    await user.click(within(bar).getByRole('button', { name: 'Field' }));
    expect(screen.getByRole('complementary', { name: 'Setup' })).toBeVisible();
    expect(within(bar).getByRole('button', { name: 'Field' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await user.click(within(bar).getByRole('button', { name: 'Results' }));
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    expect(screen.queryByRole('complementary', { name: 'Setup' })).not.toBeInTheDocument();
    expect(screen.getByText('setup content')).toBeInTheDocument();
    expect(screen.getByText('map content')).toBeInTheDocument();

    await user.click(within(bar).getByRole('button', { name: 'Map' }));
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).not.toBeInTheDocument();
  });

  it('keeps the primary action in view on every section', async () => {
    const { user } = renderShell({
      size: 'compact',
      compactAction: <button type="button">Analyze now</button>,
    });

    expect(screen.getByRole('button', { name: 'Analyze now' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Field' }));
    expect(screen.getByRole('button', { name: 'Analyze now' })).toBeVisible();
  });

  it('opens the Results section when content selects something', async () => {
    const { user } = renderShell({ size: 'compact' });

    await user.click(screen.getByRole('button', { name: 'Select a cell' }));

    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
  });

  it('hides the desktop-only header buttons but keeps the theme toggle', () => {
    renderShell({ size: 'compact' });
    const bar = screen.getByRole('banner');

    expect(within(bar).queryByRole('button', { name: 'Keyboard shortcuts' })).toBeNull();
    expect(within(bar).queryByRole('button', { name: /inspector/i })).toBeNull();
    expect(within(bar).getByRole('button', { name: /Switch to/ })).toBeInTheDocument();
  });

  it('the skip link brings the map back into view', async () => {
    const { user } = renderShell({ size: 'compact' });
    await user.click(screen.getByRole('button', { name: 'Field' }));

    await user.click(screen.getByRole('link', { name: 'Skip to map' }));

    expect(
      within(screen.getByRole('navigation')).getByRole('button', { name: 'Map' }),
    ).toHaveAttribute('aria-current', 'page');
  });
});

describe('AppShell resizing', () => {
  it('adapts when the window is resized across the breakpoints', () => {
    media = mockMatchMedia(true);
    render(
      <TestProviders>
        <AppShell
          setupPanel={<p>setup content</p>}
          map={<p>map content</p>}
          inspector={<p>inspector content</p>}
        />
      </TestProviders>,
    );
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeInTheDocument();

    act(() => {
      media?.setMatches(false);
    });

    expect(screen.getByRole('navigation', { name: 'Workspace sections' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('refuses useShell outside the shell', () => {
    function Bad() {
      useShell();
      return null;
    }
    expect(() => render(<Bad />)).toThrow(/AppShell/);
  });
});
