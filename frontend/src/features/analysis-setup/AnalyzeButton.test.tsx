import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import '@/components/ui/test-support';
import { AnalyzeButton } from './AnalyzeButton';

describe('AnalyzeButton', () => {
  it('is disabled and lists, on screen, exactly what is still needed', () => {
    render(
      <AnalyzeButton
        canSubmit={false}
        missingReasons={['Add your field', 'Pick a crop']}
        isRunning={false}
        onSubmit={vi.fn()}
      />,
    );

    const button = screen.getByRole('button', { name: 'Analyze' });
    expect(button).toHaveAttribute('aria-disabled', 'true');

    expect(screen.getByText('Add your field')).toBeVisible();
    expect(screen.getByText('Pick a crop')).toBeVisible();
    expect(button).toHaveAccessibleDescription(/Add your field/);
  });

  it('is enabled and clickable once the form is valid', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AnalyzeButton canSubmit missingReasons={[]} isRunning={false} onSubmit={onSubmit} />);

    const button = screen.getByRole('button', { name: 'Analyze' });
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(/still needed/i)).not.toBeInTheDocument();
    expect(screen.getByText(/everything is set/i)).toBeVisible();

    await user.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('is disabled while already running', () => {
    render(<AnalyzeButton canSubmit missingReasons={[]} isRunning onSubmit={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Analyze' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
