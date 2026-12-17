import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import '@/components/ui/test-support';
import { defaultAnalysisSetupValues, type AnalysisSetupFormValues } from './schema';
import { makePass } from './pass-test-support';
import { SatelliteDateField } from './SatelliteDateField';
import type { SatelliteDatesState } from './use-satellite-dates';

const READY: SatelliteDatesState = {
  status: 'ready',
  passes: [
    makePass({ date: '2026-11-02', optical: true, cloud_cover: 80, radar: true }),
    makePass({ date: '2026-10-28', optical: true, cloud_cover: 5, radar: false }),
    makePass({ date: '2026-10-20', optical: false, cloud_cover: null, radar: true }),
  ],
};

function Harness({ imageDate }: { readonly imageDate: string }) {
  const { control } = useForm<AnalysisSetupFormValues>({
    defaultValues: { ...defaultAnalysisSetupValues(), imageDate },
  });
  return <SatelliteDateField control={control} dates={READY} />;
}

describe('SatelliteDateField', () => {
  it('says the cloud level in words (and percent) on every optical day, not just by colour', () => {
    render(<Harness imageDate="2026-10-28" />);
    const group = screen.getByRole('radiogroup', { name: 'Satellite image date' });
    const cloudy = within(group)
      .getByRole('radio', { name: /2 Nov 2026/ })
      .closest('label');
    expect(cloudy).toHaveTextContent('Cloudy');
    expect(cloudy).toHaveTextContent('80% cloud');
    expect(cloudy).toHaveTextContent('+ Radar');
    const clear = within(group)
      .getByRole('radio', { name: /28 Oct 2026/ })
      .closest('label');
    expect(clear).toHaveTextContent('Clear sky');
    expect(clear).toHaveTextContent('5% cloud');
  });

  it('keeps radar-only days clearly apart from optical ones', () => {
    render(<Harness imageDate="2026-10-28" />);
    const radar = screen.getByRole('radio', { name: /20 Oct 2026/ }).closest('label');
    expect(radar).toHaveTextContent('Radar only');
    expect(radar).toHaveTextContent(/No photo this day/);
  });

  it('marks the suggested day and explains what the choice changes in one line', () => {
    render(<Harness imageDate="2026-10-28" />);
    expect(screen.getByText('Suggested')).toBeVisible();
    expect(screen.getByText(/built from the one day you pick/i)).toBeVisible();
  });

  it('warns when the chosen day is cloudy, and when it is radar only', async () => {
    const user = userEvent.setup();
    render(<Harness imageDate="2026-11-02" />);
    expect(screen.getByText(/this day is cloudy/i)).toBeVisible();

    await user.click(screen.getByRole('radio', { name: /20 Oct 2026/ }));
    expect(screen.getByText(/this day has radar only/i)).toBeVisible();

    await user.click(screen.getByRole('radio', { name: /28 Oct 2026/ }));
    expect(screen.queryByText(/this day is cloudy|has radar only/i)).not.toBeInTheDocument();
  });
});
