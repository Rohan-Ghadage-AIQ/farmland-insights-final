import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockMatchMedia } from '@/components/ui/test-support';
import { AppShell } from '../layout';
import { TestProviders } from '../test-utils';
import { CompactAction } from './CompactAction';
import { renderInWorkspace } from './test-support';

function renderCompact() {
  const media = mockMatchMedia(false);
  const user = userEvent.setup();
  renderInWorkspace(
    <TestProviders>
      <AppShell
        setupPanel={<p>setup content</p>}
        map={<p>map content</p>}
        inspector={<p>inspector content</p>}
        compactAction={<CompactAction />}
      />
    </TestProviders>,
  );
  return { user, media };
}

describe('CompactAction', () => {
  it('names the next missing step and leads to the Field section while nothing is set up', async () => {
    const { user, media } = renderCompact();

    expect(screen.getByText(/Next:/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Set up your field' }));

    expect(screen.getByRole('complementary', { name: 'Setup' })).toBeVisible();
    // On the Field section the primary button is the (disabled) Analyze, with the reason.
    const analyze = screen.getByRole('button', { name: 'Analyze' });
    expect(analyze).toHaveAttribute('aria-disabled', 'true');
    expect(analyze).toHaveAccessibleDescription(/\S/);
    media.restore();
  });
});
