import { useController, type Control } from 'react-hook-form';
import { TextField } from '@/components/ui';
import { todayIso, type IsoDate } from '@/domain';
import type { AnalysisSetupFormValues } from './schema';

export interface SowingDateFieldProps {
  readonly control: Control<AnalysisSetupFormValues>;
  readonly disabled?: boolean;
  readonly today?: IsoDate;
  /** Called after the date changes, so the form can re-check it against the period. */
  readonly onChange?: () => void;
}

/** The optional sowing date. Blank is fine: advice is then general rather than stage-specific. */
export function SowingDateField({
  control,
  disabled = false,
  today = todayIso(),
  onChange,
}: SowingDateFieldProps) {
  const { field, fieldState } = useController({ control, name: 'sowingDate' });
  return (
    <TextField
      label="Sowing date (optional)"
      type="date"
      name={field.name}
      value={field.value}
      max={today}
      disabled={disabled}
      description="Gives stage-specific advice. You can leave it blank."
      error={fieldState.error?.message}
      onChange={(event) => {
        field.onChange(event.target.value);
        onChange?.();
      }}
      onBlur={field.onBlur}
    />
  );
}
