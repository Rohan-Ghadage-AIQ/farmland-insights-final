import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ColourByControl } from './ColourByControl';
import type { LegendModel } from './legend-model';
import type { ClusterOption, MetricOption } from './types';

const clusters: ClusterOption[] = [
  { key: 'Structural', label: 'Canopy structure', metricKeys: ['ndvi'] },
  { key: 'Water_Drought', label: 'Water & drought', metricKeys: ['ndmi'] },
];
const metrics: MetricOption[] = [
  { key: 'ndvi', label: 'NDVI', unit: '', cluster: 'Structural', scope: 'cell' },
  { key: 'ndmi', label: 'NDMI', unit: '', cluster: 'Water_Drought', scope: 'cell' },
];
const legend: LegendModel = {
  title: 'Canopy structure',
  unit: null,
  gradient: 'linear-gradient(to right, #440154 0%, #fde725 100%)',
  min: '0.00',
  max: '1.00',
  midpoint: null,
  lowLabel: 'Needs attention',
  highLabel: 'Healthy',
  clippedNote: null,
  flatNote: null,
  colourBlind: null,
  noData: null,
};

function setup(defaultOpen = true) {
  const onChange = vi.fn();
  render(
    <ColourByControl
      clusters={clusters}
      metrics={metrics}
      value={{ kind: 'cpi', cluster: 'Structural' }}
      onChange={onChange}
      legend={legend}
      defaultOpen={defaultOpen}
    />,
  );
  return { onChange };
}

describe('ColourByControl', () => {
  it('puts the picker and its legend in one labelled box', () => {
    setup();
    const box = screen.getByRole('region', { name: 'Colour the map by' });
    expect(within(box).getByRole('group', { name: 'Map layer' })).toBeInTheDocument();
    const key = within(box).getByRole('group', { name: 'Legend: Canopy structure' });
    expect(key).toHaveTextContent('Needs attention');
    expect(key).toHaveTextContent('Healthy');
  });

  it('passes picker changes through', async () => {
    const { onChange } = setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Topic' }), 'Water_Drought');
    expect(onChange).toHaveBeenCalledWith({ kind: 'cpi', cluster: 'Water_Drought' });
  });

  it('folds the picker away but keeps the legend visible', async () => {
    setup(false);
    const header = screen.getByRole('button', { name: /colour the map by/i });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('combobox', { name: 'Topic' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Legend: Canopy structure' })).toBeInTheDocument();
    await userEvent.click(header);
    expect(screen.getByRole('combobox', { name: 'Topic' })).toBeInTheDocument();
  });
});
