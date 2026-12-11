import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '@/components/ui/test-support';
import { TestProviders } from '../test-utils';
import { LoginPage } from './LoginPage';

describe('LoginPage', () => {
  it('welcomes the visitor: the app name, what it does in one sentence, then the form', () => {
    render(
      <TestProviders>
        <LoginPage>
          <form aria-label="Sign in form" />
        </LoginPage>
      </TestProviders>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Farmland Insights' })).toBeVisible();
    expect(screen.getByText(/outline your field on a map/i)).toBeVisible();
    expect(screen.getByRole('form', { name: 'Sign in form' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toBeInTheDocument();
  });

  it('lets people switch theme before signing in', () => {
    render(
      <TestProviders>
        <LoginPage />
      </TestProviders>,
    );

    expect(screen.getByRole('button', { name: /Switch to (dark|light) theme/ })).toBeVisible();
  });
});
