import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm, useWatch } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import { IndexMethodField } from './IndexMethodField';
import { defaultAnalysisSetupValues, type AnalysisSetupFormValues } from './schema';

function Harness() {
  const form = useForm<AnalysisSetupFormValues>({ defaultValues: defaultAnalysisSetupValues() });
  const indexMode = useWatch({ control: form.control, name: 'indexMode' });
  return (
    <>
      <IndexMethodField control={form.control} />
      <output data-testid="form-value">{indexMode}</output>
    </>
  );
}

describe('IndexMethodField', () => {
  it('starts on the standard method and switches to the Farmonaut one', async () => {
    render(<Harness />);
    const standard = screen.getByRole('button', { name: 'Standard' });
    const farmonaut = screen.getByRole('button', { name: 'Match Farmonaut' });
    expect(standard).toHaveAttribute('aria-pressed', 'true');
    expect(farmonaut).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(farmonaut);

    expect(screen.getByTestId('form-value')).toHaveTextContent('farmonaut');
    expect(farmonaut).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/before atmosphere correction/)).toBeInTheDocument();
  });
});
