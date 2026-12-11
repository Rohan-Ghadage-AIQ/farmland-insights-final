import { useHealthQuery } from '@/api/health';
import { Badge, Tooltip, cn, type BadgeTone } from '@/components/ui';

export type HealthIndicatorStatus = 'checking' | 'healthy' | 'unreachable';

const PRESENTATION: Record<
  HealthIndicatorStatus,
  { text: string; hint: string; tone: BadgeTone; dot: string }
> = {
  checking: {
    text: 'Checking API…',
    hint: 'Checking that the app can reach its server.',
    tone: 'neutral',
    dot: 'bg-fg-muted',
  },
  // "reachable", not "healthy": /health is liveness only (BACKEND_REQUESTS.md #11) and says
  // nothing about PropelAuth or Earth Engine, which are what the user's flow actually depends on.
  healthy: {
    text: 'API reachable',
    hint: 'The app can reach its server.',
    tone: 'success',
    dot: 'bg-success',
  },
  unreachable: {
    text: 'API unreachable',
    hint: 'The app cannot reach its server. Check your connection, then try again in a moment.',
    tone: 'danger',
    dot: 'bg-danger',
  },
};

/**
 * Presentational: a small status dot. The words are always in the page for screen readers and
 * show in a tooltip on hover and keyboard focus; they are printed beside the dot only when
 * something is wrong, so the state never relies on colour alone.
 */
export function HealthBadge({ status }: { readonly status: HealthIndicatorStatus }) {
  const { text, hint, tone, dot } = PRESENTATION[status];
  return (
    <span role="status">
      <Tooltip
        content={
          <>
            <strong className="font-semibold">{text}</strong>
            <br />
            {hint}
          </>
        }
        side="bottom"
      >
        {/* A keyboard stop so the explanation is reachable without a mouse (tooltip trigger). */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <span tabIndex={0} className="inline-flex min-h-6 items-center rounded-control px-1">
          {status === 'unreachable' ? (
            <Badge tone={tone} dot>
              {text}
            </Badge>
          ) : (
            <>
              <span
                data-tone={tone}
                aria-hidden="true"
                className={cn('inline-block size-2.5 rounded-full', dot)}
              />
              <span className="sr-only">{text}</span>
            </>
          )}
        </span>
      </Tooltip>
    </span>
  );
}

/** Top-bar API health slot, polling GET /health through the shared query. */
export function ApiHealthIndicator() {
  const health = useHealthQuery();
  const status: HealthIndicatorStatus = health.isPending
    ? 'checking'
    : health.isError
      ? 'unreachable'
      : 'healthy';
  return <HealthBadge status={status} />;
}
