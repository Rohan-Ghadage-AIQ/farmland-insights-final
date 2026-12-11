import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Button } from './Button';
import { Callout } from './Callout';
import { SectionHeader } from './SectionHeader';
import './test-support';

describe('Callout', () => {
  it('shows a title and text with a tone, and is not announced unless asked', () => {
    render(
      <Callout tone="warning" title="Heads up">
        Check the dates.
      </Callout>,
    );

    expect(screen.getByText('Heads up')).toBeInTheDocument();
    expect(screen.getByText('Check the dates.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('announces itself when live: a status for notes, an alert for danger', () => {
    const { rerender } = render(
      <Callout live tone="success">
        Saved.
      </Callout>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Saved.');

    rerender(
      <Callout live tone="danger">
        Failed.
      </Callout>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Failed.');
  });
});

describe('SectionHeader', () => {
  it('renders a heading at the requested level with a hint and an action', () => {
    render(
      <SectionHeader
        title="Crop"
        description="Pick what you grow."
        level={3}
        action={<Button size="sm">Clear</Button>}
      />,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Crop' })).toBeInTheDocument();
    expect(screen.getByText('Pick what you grow.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument();
  });

  it('defaults to a level 2 heading', () => {
    render(<SectionHeader title="Results" />);

    expect(screen.getByRole('heading', { level: 2, name: 'Results' })).toBeInTheDocument();
  });
});

describe('Button disabled reason', () => {
  it('describes a disabled button with the reason and shows it on focus', async () => {
    const user = userEvent.setup();
    render(
      <Button disabled disabledReason="Draw your field first">
        Analyze
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Analyze' });

    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription('Draw your field first');

    await user.tab();
    expect(button).toHaveFocus();
    expect((await screen.findAllByText('Draw your field first')).length).toBeGreaterThan(0);
  });

  it('ignores the reason while the button is enabled', () => {
    render(<Button disabledReason="Draw your field first">Analyze</Button>);

    expect(screen.getByRole('button', { name: 'Analyze' })).not.toHaveAccessibleDescription();
  });
});
