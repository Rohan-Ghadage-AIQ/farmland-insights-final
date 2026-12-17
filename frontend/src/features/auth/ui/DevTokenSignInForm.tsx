import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button, Callout, ErrorBanner, TextField } from '@/components/ui';
import { isApiError } from '@/api';
import { useTokenMutation } from '../api-hooks';
import { applyAuthFormError } from './apply-auth-error';
import { devSignInFormSchema, type DevSignInFormValues } from './schemas';

const FORM_FIELDS = ['email'] as const;

export interface DevTokenSignInFormProps {
  /** Called once a token is issued and the session is stored. */
  readonly onSuccess?: () => void;
}

/**
 * "Sign in" tab, dev mode only (spec 2.2, 3.5): mints a token for an email with no password.
 * Shown only behind `VITE_ENABLE_DEV_TOKEN_LOGIN`; never presented as a real sign-in.
 */
export function DevTokenSignInForm({ onSuccess }: DevTokenSignInFormProps) {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<DevSignInFormValues>({ resolver: zodResolver(devSignInFormSchema) });
  const mutation = useTokenMutation();
  const [banner, setBanner] = useState<string | null>(null);

  const onSubmit = handleSubmit(async (values) => {
    setBanner(null);
    try {
      await mutation.mutateAsync(values);
      onSuccess?.();
    } catch (error) {
      if (!isApiError(error)) throw error;
      const { bannerMessage } = applyAuthFormError(
        error,
        (field, message) => {
          setError(field as keyof DevSignInFormValues, { message });
        },
        FORM_FIELDS,
        { action: 'signIn' },
      );
      setBanner(bannerMessage);
    }
  });

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void onSubmit(event)} noValidate>
      <Callout tone="warning" title="Dev only: test sign-in">
        Type any email to get a test token. There is no password, and this is not a real sign-in.
      </Callout>
      {banner ? <ErrorBanner title="We could not sign you in" message={banner} /> : null}
      <TextField
        label="Email address"
        type="email"
        autoComplete="email"
        placeholder="you@example.com"
        error={errors.email?.message}
        {...register('email')}
      />
      <Button type="submit" loading={mutation.isPending} className="mt-1 w-full">
        Get token
      </Button>
    </form>
  );
}
