import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import '@/components/ui/test-support';
import { session } from '@/lib/session';
import { createTestQueryClient } from '../api-hooks/test-wrapper';
import { UserMenu } from './UserMenu';

function renderMenu() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <UserMenu />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  session.signOut();
});

describe('UserMenu', () => {
  it('renders nothing while signed out', () => {
    const client = createTestQueryClient();
    const { container } = render(
      <QueryClientProvider client={client}>
        <UserMenu />
      </QueryClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("offers an account button that opens the signed-in user's email and a sign out button", async () => {
    const user = userEvent.setup();
    session.setSession({
      user_id: 'u_1',
      email: 'farmer@example.com',
      access_token: 'tok',
      expires_in_minutes: 480,
    });
    renderMenu();

    const trigger = screen.getByRole('button', { name: 'Account menu: farmer@example.com' });
    expect(screen.queryByRole('button', { name: /sign out/i })).not.toBeInTheDocument();

    await user.click(trigger);

    expect(screen.getByText('Signed in as')).toBeInTheDocument();
    expect(screen.getAllByText('farmer@example.com').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /sign out/i })).toBeInTheDocument();
  });

  it('draws the avatar initial with a pseudo-element so the visible label starts with the email (WCAG 2.5.3)', () => {
    session.setSession({
      user_id: 'u_1',
      email: 'farmer@example.com',
      access_token: 'tok',
      expires_in_minutes: 480,
    });
    renderMenu();

    const trigger = screen.getByRole('button', { name: 'Account menu: farmer@example.com' });
    const avatar = trigger.querySelector('[data-initial]');
    expect(avatar).toHaveAttribute('data-initial', 'F');
    expect(avatar).toHaveClass('after:content-[attr(data-initial)]');
    // No text node for the initial: the only text in the button is the email.
    expect(trigger).toHaveTextContent(/^farmer@example\.com$/);
    expect(trigger.getAttribute('aria-label')).toContain('farmer@example.com');
  });

  it('closes with Escape and gives focus back to the account button', async () => {
    const user = userEvent.setup();
    session.setSession({
      user_id: 'u_1',
      email: 'farmer@example.com',
      access_token: 'tok',
      expires_in_minutes: 480,
    });
    renderMenu();
    const trigger = screen.getByRole('button', { name: /account menu/i });

    await user.click(trigger);
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('button', { name: /sign out/i })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('signs out and clears the session on click', async () => {
    const user = userEvent.setup();
    session.setSession({
      user_id: 'u_1',
      email: 'farmer@example.com',
      access_token: 'tok',
      expires_in_minutes: 480,
    });
    renderMenu();

    await user.click(screen.getByRole('button', { name: /account menu/i }));
    await user.click(screen.getByRole('button', { name: /sign out/i }));

    expect(session.getSession()).toBeNull();
  });
});
