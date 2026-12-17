import { ErrorBanner } from '@/components/ui';
import { userMessage, type ApiError, type ApiErrorKind } from '@/api';

export interface AnalysisErrorPanelProps {
  readonly error: ApiError;
  /** The copyable request summary (spec 2.6: 500s get one). Ignored for every other kind. */
  readonly requestSummary: string;
  readonly onRetry: () => void;
}

const TITLES: Record<ApiErrorKind, string> = {
  domain: "We couldn't run the analysis",
  validation: 'Some details need fixing',
  auth: 'Please sign in again',
  notFound: "We couldn't find that",
  rateLimited: 'Please wait a moment',
  server: 'Something went wrong',
  network: "Can't reach the server",
  aborted: 'Analysis cancelled',
  timeout: 'The analysis took too long',
  unknown: 'Something unexpected happened',
};

/** What to do next, in plain words. Left out where the message itself already says it. */
const NEXT_STEP: Partial<Record<ApiErrorKind, string>> = {
  domain: 'Check your field, crop and period, change anything that looks wrong, then try again.',
  validation: 'Fix anything marked in the steps above, then press Analyze again.',
  notFound: 'Press Try again. If it keeps happening, contact support.',
  rateLimited: 'Wait a moment, then press Try again.',
  server:
    'Press Try again. If it keeps happening, copy the technical details below and send them to support.',
  aborted: 'Press the button below whenever you want to run it again.',
  unknown: 'Press Try again. If it keeps happening, contact support.',
};

const WARNING_KINDS: ReadonlySet<ApiErrorKind> = new Set(['aborted', 'network', 'rateLimited']);

/** Spec 2.6: one banner for every `/analyze` failure, with Retry and (for 500) a copyable summary. */
export function AnalysisErrorPanel({ error, requestSummary, onRetry }: AnalysisErrorPanelProps) {
  const next = NEXT_STEP[error.kind];
  return (
    <ErrorBanner
      title={TITLES[error.kind]}
      message={
        <>
          <p>{userMessage(error, { action: 'analyze' })}</p>
          {next === undefined ? null : <p className="mt-1">{next}</p>}
        </>
      }
      tone={WARNING_KINDS.has(error.kind) ? 'warning' : 'danger'}
      details={error.kind === 'server' ? requestSummary : undefined}
      {...(error.kind === 'auth' ? {} : { onRetry })}
      {...(error.kind === 'aborted' ? { retryLabel: 'Run it again' } : {})}
    />
  );
}
