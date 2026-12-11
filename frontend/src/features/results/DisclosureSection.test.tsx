import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DisclosureSection } from './DisclosureSection';

describe('DisclosureSection', () => {
  it('is a labelled region whose heading is the button, closed by default', () => {
    render(
      <DisclosureSection title="Raw metrics" headingLevel={4}>
        <p>Details</p>
      </DisclosureSection>,
    );
    expect(screen.getByRole('region', { name: 'Raw metrics' })).toBeInTheDocument();
    const heading = screen.getByRole('heading', { level: 4, name: 'Raw metrics' });
    expect(heading).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Raw metrics' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Details')).toBeNull();
  });

  it('opens and closes from the keyboard', async () => {
    const user = userEvent.setup();
    render(
      <DisclosureSection title="Raw metrics">
        <p>Details</p>
      </DisclosureSection>,
    );
    await user.tab();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Details')).toBeInTheDocument();
    await user.keyboard(' ');
    expect(screen.queryByText('Details')).toBeNull();
  });

  it('shows its short status on the closed heading', () => {
    render(
      <DisclosureSection title="Radar" meta={<span>Normal confidence</span>}>
        <p>Details</p>
      </DisclosureSection>,
    );
    expect(screen.getByRole('button', { name: /radar/i })).toHaveTextContent('Normal confidence');
  });

  it('can keep closed content in the page, hidden from everyone, so it keeps its state', async () => {
    const user = userEvent.setup();
    render(
      <DisclosureSection title="About" keepMounted>
        <p>Kept</p>
      </DisclosureSection>,
    );
    expect(screen.getByText('Kept').closest('[hidden]')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'About' }));
    expect(screen.getByText('Kept').closest('[hidden]')).toBeNull();
  });
});
