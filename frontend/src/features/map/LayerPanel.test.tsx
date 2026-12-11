import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LayerPanel, type LayerPanelProps } from './LayerPanel';
import { DEFAULT_LAYER_STATE } from './layer-visibility';

function setup(overrides: Partial<LayerPanelProps> = {}) {
  const onChange = vi.fn();
  const onBasemapChange = vi.fn();
  render(
    <LayerPanel
      state={DEFAULT_LAYER_STATE}
      onChange={onChange}
      basemaps={['streets', 'satellite', 'hybrid']}
      basemapKind="streets"
      onBasemapChange={onBasemapChange}
      {...overrides}
    />,
  );
  return { onChange, onBasemapChange };
}

describe('LayerPanel', () => {
  it('lists the basemap, grid and farm boundary switches, all on by default', () => {
    setup();
    expect(screen.getByRole('region', { name: 'Map layers' })).toBeInTheDocument();
    for (const name of ['Show base map', 'Grid cells', 'Farm boundary']) {
      expect(screen.getByRole('checkbox', { name })).toBeChecked();
    }
  });

  it.each([
    ['Show base map', 'basemap'],
    ['Grid cells', 'grid'],
    ['Farm boundary', 'boundary'],
  ] as const)('switching %s off reports only that change', async (name, key) => {
    const { onChange } = setup();
    await userEvent.click(screen.getByRole('checkbox', { name }));
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_LAYER_STATE, [key]: false });
  });

  it('shows the current basemap and reports a different choice', async () => {
    const { onBasemapChange } = setup({ basemapKind: 'hybrid' });
    expect(screen.getByRole('button', { name: 'Hybrid' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Satellite' }));
    expect(onBasemapChange).toHaveBeenCalledWith('satellite');
  });

  it('fades the grid with the opacity slider and shows the percentage', () => {
    const { onChange } = setup({ state: { ...DEFAULT_LAYER_STATE, gridOpacity: 0.6 } });
    const slider = screen.getByRole('slider', { name: 'Grid opacity' });
    expect(slider).toHaveValue('60');
    expect(screen.getByText('60%')).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: '35' } });
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_LAYER_STATE, gridOpacity: 0.35 });
  });

  it('disables the opacity slider while the grid is switched off', () => {
    setup({ state: { ...DEFAULT_LAYER_STATE, grid: false } });
    expect(screen.getByRole('slider', { name: 'Grid opacity' })).toBeDisabled();
  });

  it('collapses to a header and expands again', async () => {
    setup();
    const header = screen.getByRole('button', { name: /map options/i });
    expect(header).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('checkbox', { name: 'Grid cells' })).not.toBeInTheDocument();
    await userEvent.click(header);
    expect(screen.getByRole('checkbox', { name: 'Grid cells' })).toBeInTheDocument();
  });
});

describe('LayerPanel picture layers', () => {
  it('lists only the pictures it is given, off by default, in a fixed order', () => {
    setup({ pictureLayers: ['dem', 'rgb'] });
    const group = screen.getByRole('group', { name: 'Satellite pictures' });
    const boxes = within(group).getAllByRole('checkbox');
    expect(boxes.map((box) => box.closest('label')?.textContent)).toEqual([
      'True colour',
      'Terrain (DEM)',
    ]);
    for (const box of boxes) expect(box).not.toBeChecked();
  });

  it('shows no picture section when there are none', () => {
    setup();
    expect(screen.queryByRole('group', { name: 'Satellite pictures' })).not.toBeInTheDocument();
  });

  it('switching one on reports only that picture', async () => {
    const { onChange } = setup({ pictureLayers: ['rgb', 'rgb_enhanced', 'dem'] });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Enhanced true colour' }));
    // The grid fill sits above the pictures, so showing one fades the grid to 30%.
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_LAYER_STATE,
      pictures: { rgb: false, rgb_enhanced: true, dem: false },
      gridOpacity: 0.3,
    });
  });

  it('keeps a grid that is already fainter than that when a picture is switched on', async () => {
    const { onChange } = setup({
      pictureLayers: ['rgb'],
      state: { ...DEFAULT_LAYER_STATE, gridOpacity: 0.2 },
    });
    await userEvent.click(screen.getByRole('checkbox', { name: 'True colour' }));
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_LAYER_STATE,
      gridOpacity: 0.2,
      pictures: { rgb: true, rgb_enhanced: false, dem: false },
    });
  });

  it('does not touch the grid when a picture is switched off', async () => {
    const { onChange } = setup({
      pictureLayers: ['rgb'],
      state: { ...DEFAULT_LAYER_STATE, pictures: { rgb: true, rgb_enhanced: false, dem: false } },
    });
    await userEvent.click(screen.getByRole('checkbox', { name: 'True colour' }));
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_LAYER_STATE,
      pictures: { rgb: false, rgb_enhanced: false, dem: false },
    });
  });

  it('reflects which pictures are on', () => {
    setup({
      pictureLayers: ['rgb', 'dem'],
      state: { ...DEFAULT_LAYER_STATE, pictures: { rgb: true, rgb_enhanced: false, dem: false } },
    });
    expect(screen.getByRole('checkbox', { name: 'True colour' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Terrain (DEM)' })).not.toBeChecked();
  });

  it('fades the pictures with their own slider, enabled once one is on', () => {
    const { onChange } = setup({
      pictureLayers: ['rgb'],
      state: {
        ...DEFAULT_LAYER_STATE,
        pictures: { rgb: true, rgb_enhanced: false, dem: false },
        pictureOpacity: 0.8,
      },
    });
    const slider = screen.getByRole('slider', { name: 'Picture opacity' });
    expect(slider).toBeEnabled();
    expect(slider).toHaveValue('80');
    fireEvent.change(slider, { target: { value: '45' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ pictureOpacity: 0.45 }));
  });

  it('tells the user the grid sits over the pictures', () => {
    setup({ pictureLayers: ['rgb'] });
    expect(screen.getByText(/fade or hide the grid cells/i)).toBeInTheDocument();
  });
});

describe('LayerPanel colour-blind view', () => {
  it('has no switch unless it is given the palette and a handler', () => {
    setup();
    expect(screen.queryByRole('checkbox', { name: 'Colour-blind view' })).not.toBeInTheDocument();
  });

  it('shows the switch with its state and a description', () => {
    setup({ paletteMode: 'standard', onPaletteModeChange: vi.fn() });
    const sw = screen.getByRole('checkbox', { name: 'Colour-blind view' });
    expect(sw).not.toBeChecked();
    expect(sw).toHaveAccessibleDescription(/dark purple \(low\) to yellow \(healthy\) colours/i);
  });

  it('is checked in colour-blind mode', () => {
    setup({ paletteMode: 'colourblind', onPaletteModeChange: vi.fn() });
    expect(screen.getByRole('checkbox', { name: 'Colour-blind view' })).toBeChecked();
  });

  it('asks for the other palette when switched', async () => {
    const onPaletteModeChange = vi.fn();
    setup({ paletteMode: 'standard', onPaletteModeChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Colour-blind view' }));
    expect(onPaletteModeChange).toHaveBeenCalledWith('colourblind');
  });

  it('asks for the standard palette when switched off', async () => {
    const onPaletteModeChange = vi.fn();
    setup({ paletteMode: 'colourblind', onPaletteModeChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Colour-blind view' }));
    expect(onPaletteModeChange).toHaveBeenCalledWith('standard');
  });
});

describe('LayerPanel grouping and help', () => {
  it('groups the switches under Base map, Data on the field and Accessibility', () => {
    setup({ paletteMode: 'standard', onPaletteModeChange: vi.fn() });
    const base = screen.getByRole('group', { name: 'Base map' });
    expect(within(base).getByRole('checkbox', { name: 'Show base map' })).toBeInTheDocument();
    const data = screen.getByRole('group', { name: 'Data on the field' });
    expect(within(data).getByRole('checkbox', { name: 'Grid cells' })).toBeInTheDocument();
    expect(within(data).getByRole('checkbox', { name: 'Farm boundary' })).toBeInTheDocument();
    const access = screen.getByRole('group', { name: 'Accessibility' });
    expect(within(access).getByRole('checkbox', { name: 'Colour-blind view' })).toBeInTheDocument();
  });

  it('can start collapsed, for small screens', () => {
    setup({ defaultOpen: false });
    expect(screen.getByRole('button', { name: /map options/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('checkbox', { name: 'Grid cells' })).not.toBeInTheDocument();
  });

  it('explains each picture in one plain line behind a ? button', async () => {
    setup({ pictureLayers: ['rgb', 'dem'] });
    expect(screen.queryByText(/photo-like picture/i)).not.toBeInTheDocument();
    const help = screen.getByRole('button', { name: 'What is True colour?' });
    expect(help).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(help);
    expect(help).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/photo-like picture/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'What is Terrain (DEM)?' }));
    expect(screen.getByText(/how high or low the ground is/i)).toBeInTheDocument();
  });

  it('explains that the grid fades by itself when a picture is on', () => {
    setup({ pictureLayers: ['rgb'] });
    expect(screen.getByRole('slider', { name: 'Grid opacity' })).toHaveAccessibleDescription(
      /fades by itself/i,
    );
  });

  it('shows the date a picture was taken', () => {
    setup({ pictureLayers: ['rgb'], pictureDates: { rgb: '2026-11-24' } });
    expect(screen.getByText('Taken 24 Nov 2026')).toBeInTheDocument();
  });

  it('offers "Show grid again" only while a picture is on and the grid is faded', async () => {
    const pictures = { rgb: true, rgb_enhanced: false, dem: false };
    const { onChange } = setup({
      pictureLayers: ['rgb'],
      state: { ...DEFAULT_LAYER_STATE, pictures, gridOpacity: 0.3 },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Show grid again' }));
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_LAYER_STATE,
      pictures,
      grid: true,
      gridOpacity: 1,
    });
  });

  it('does not offer it when no picture is on', () => {
    setup({ pictureLayers: ['rgb'] });
    expect(screen.queryByRole('button', { name: 'Show grid again' })).not.toBeInTheDocument();
  });

  it('shows extra content such as the coordinate box at the top', () => {
    setup({ extra: <p>Go to a place</p> });
    expect(screen.getByText('Go to a place')).toBeInTheDocument();
  });
});
