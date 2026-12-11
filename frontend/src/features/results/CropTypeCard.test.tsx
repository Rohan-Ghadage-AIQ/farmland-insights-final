import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FarmAnalysisResponse } from '@/domain';
import { CropTypeCard } from './CropTypeCard';

type CropTypeInfo = NonNullable<FarmAnalysisResponse['crop_type']>;

const cropType: CropTypeInfo = {
  predicted_crop: 'Wheat',
  predicted_crop_category: 'cereals_c3_temperate',
  confidence: 0.873,
  probabilities: [
    { crop: 'Wheat', crop_category: 'cereals_c3_temperate', probability: 0.873 },
    { crop: 'Barley', crop_category: 'cereals_c3_temperate', probability: 0.102 },
  ],
  season_window_start: '2024-10-01',
  season_window_end: '2025-04-30',
  model_version: 'rabi-xgboost-1',
  field_key: 'f_1',
  notes: [],
  reasons: [],
};

describe('CropTypeCard', () => {
  it('shows the predicted crop, its confidence and the next most likely crop', () => {
    render(<CropTypeCard cropType={cropType} />);

    expect(screen.getByText('Wheat')).toBeInTheDocument();
    expect(screen.getByText(/87\.3% confidence/)).toBeInTheDocument();
    expect(screen.getByText(/next most likely Barley \(10\.2%\)/)).toBeInTheDocument();
  });

  it('renders nothing when there is no prediction', () => {
    const { container } = render(<CropTypeCard cropType={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});
