import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PictureStatus, type PictureStatusProps } from './PictureStatus';

const rgb = { label: 'True colour', date: '24 Nov 2026' };

function setup(props: Partial<PictureStatusProps> = {}) {
  const onShowGrid = vi.fn();
  const onHidePictures = vi.fn();
  render(
    <PictureStatus
      pictures={[rgb]}
      gridFaded
      onShowGrid={onShowGrid}
      onHidePictures={onHidePictures}
      {...props}
    />,
  );
  return { onShowGrid, onHidePictures };
}

describe('PictureStatus', () => {
  it('names the picture and its date, and says the grid is faded', () => {
    setup();
    expect(screen.getByText(/True colour, taken 24 Nov 2026/)).toBeInTheDocument();
    expect(screen.getByText(/grid is faded/i)).toBeInTheDocument();
  });

  it('brings the grid back and hides the picture on request', async () => {
    const { onShowGrid, onHidePictures } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Show grid again' }));
    expect(onShowGrid).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Hide picture' }));
    expect(onHidePictures).toHaveBeenCalledTimes(1);
  });

  it('leaves out "Show grid again" when the grid is already fully visible', () => {
    setup({ gridFaded: false });
    expect(screen.queryByRole('button', { name: 'Show grid again' })).not.toBeInTheDocument();
  });

  it('keeps an empty live region, with no box, when no picture is on', () => {
    setup({ pictures: [] });
    expect(screen.getByTestId('picture-status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('lists a picture with no date by name only', () => {
    setup({ pictures: [{ label: 'Terrain (DEM)', date: null }] });
    expect(screen.getByText(/Terrain \(DEM\)$/)).toBeInTheDocument();
  });
});
