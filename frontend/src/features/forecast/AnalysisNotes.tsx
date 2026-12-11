import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { endpoints, isApiError, userMessage } from '@/api';
import {
  AlertIcon,
  Badge,
  Button,
  CheckIcon,
  CloseIcon,
  InfoIcon,
  type BadgeTone,
} from '@/components/ui';
import { DisclosureSection } from '@/features/results';
import {
  sanitizeFeatureCollection,
  type FarmAnalysisResponse,
  type FarmFeatureCollection,
} from '@/domain';
import { formatDay } from './weather-format';

type RadarInfo = NonNullable<FarmAnalysisResponse['radar']>;
type HistoryInfo = NonNullable<FarmAnalysisResponse['history']>;
type TerrainInfo = NonNullable<FarmAnalysisResponse['terrain']>;

export interface AnalysisNotesProps {
  /** The result on screen; only its radar, history and terrain notes are used. */
  readonly response: Pick<FarmAnalysisResponse, 'radar' | 'history' | 'terrain'>;
  /** The field, needed to ask for the NDVI history to be built. */
  readonly farm?: FarmFeatureCollection | null;
}

type StatusIcon = 'ok' | 'care' | 'none' | 'wait';

/** A word and a small symbol on every status, so colour is never the only way to read it. */
const CONFIDENCE: Record<
  RadarInfo['confidence'],
  { label: string; tone: BadgeTone; icon: StatusIcon; advice: string }
> = {
  normal: {
    label: 'Normal confidence',
    tone: 'success',
    icon: 'ok',
    advice: 'You can rely on this reading.',
  },
  low: {
    label: 'Low confidence',
    tone: 'warning',
    icon: 'care',
    advice: 'Use this reading with care.',
  },
  unavailable: {
    label: 'Not available',
    tone: 'neutral',
    icon: 'none',
    advice: 'There is no soil moisture reading to show.',
  },
};

const HISTORY_STATUS: Record<
  HistoryInfo['status'],
  { label: string; tone: BadgeTone; icon: StatusIcon }
> = {
  ready: { label: 'Ready', tone: 'success', icon: 'ok' },
  building: { label: 'Being built', tone: 'accent', icon: 'wait' },
  not_started: { label: 'Not started', tone: 'neutral', icon: 'none' },
  unavailable: { label: 'Not available', tone: 'neutral', icon: 'none' },
};

function StatusBadge({
  tone,
  icon,
  children,
}: {
  readonly tone: BadgeTone;
  readonly icon: StatusIcon;
  readonly children: string;
}) {
  return (
    <Badge tone={tone}>
      {icon === 'ok' ? (
        <CheckIcon size={12} />
      ) : icon === 'care' ? (
        <AlertIcon size={12} />
      ) : icon === 'wait' ? (
        <InfoIcon size={12} />
      ) : (
        <CloseIcon size={12} />
      )}
      {children}
    </Badge>
  );
}

const plural = (count: number, word: string): string =>
  `${String(count)} ${count === 1 ? word : `${word}${word.endsWith('ss') ? 'es' : 's'}`}`;

function Reasons({ reasons }: { readonly reasons: readonly string[] | undefined }) {
  if (reasons === undefined || reasons.length === 0) return null;
  return (
    <ul className="text-fg-muted list-disc pl-5 text-sm">
      {reasons.map((reason) => (
        <li key={reason}>{reason}</li>
      ))}
    </ul>
  );
}

function RadarNote({ radar }: { readonly radar: RadarInfo }) {
  const confidence = CONFIDENCE[radar.confidence];
  const passes = radar.reference_passes;
  return (
    <DisclosureSection
      title="Radar soil moisture"
      headingLevel={4}
      defaultOpen
      meta={
        <StatusBadge tone={confidence.tone} icon={confidence.icon}>
          {confidence.label}
        </StatusBadge>
      }
    >
      <p className="text-sm font-medium">{confidence.advice}</p>
      <p className="text-sm">
        {radar.date === null || radar.date === undefined
          ? 'No radar pass was used.'
          : `Radar pass of ${formatDay(radar.date)}${
              radar.orbit === null || radar.orbit === undefined
                ? ''
                : `, orbit ${String(radar.orbit)}`
            }.`}
      </p>
      <p className="text-fg-muted text-sm">
        {passes === 0
          ? 'There were no earlier passes to compare with.'
          : `Compared with ${plural(passes, 'earlier pass')} over the last ${plural(radar.reference_months, 'month')} on the same orbit.`}
      </p>
      <p className="text-fg-muted text-sm">
        It shows how wet the field is compared with its own driest and wettest state, not a measured
        amount of water.
      </p>
      <Reasons reasons={radar.reasons} />
    </DisclosureSection>
  );
}

function TerrainNote({ terrain }: { readonly terrain: TerrainInfo }) {
  const text =
    terrain.note ??
    (terrain.per_cell_available
      ? null
      : `This field is ${terrain.field_area_ha.toFixed(2)} ha, below the ${String(terrain.min_field_area_ha)} ha needed for terrain numbers per cell. The terrain picture shows the surroundings instead.`);
  if (text === null) return null;
  return (
    <DisclosureSection
      title="Terrain"
      headingLevel={4}
      defaultOpen
      meta={
        terrain.per_cell_available ? null : (
          <StatusBadge tone="warning" icon="care">
            Small field
          </StatusBadge>
        )
      }
    >
      <p className="text-sm">{text}</p>
    </DisclosureSection>
  );
}

function HistoryNote({
  history,
  farm,
}: {
  readonly history: HistoryInfo;
  readonly farm: FarmFeatureCollection | null;
}) {
  // What the server said last: starts as the analysis's own answer, then follows build and refresh.
  const [current, setCurrent] = useState<HistoryInfo>(history);
  const [buildState, setBuildState] = useState<{ status: string; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const body = farm === null ? null : { farm_geojson: sanitizeFeatureCollection(farm) };
  const fail = (cause: unknown): void => {
    setError(
      isApiError(cause) ? userMessage(cause) : 'That did not work. Please try again in a moment.',
    );
  };

  const build = useMutation({
    mutationFn: () => {
      if (body === null) throw new Error('No field.');
      return endpoints.historyBuild(body);
    },
    onMutate: () => {
      setError(null);
    },
    onSuccess: (result) => {
      setBuildState({ status: result.status, message: result.message });
    },
    onError: fail,
  });
  const refresh = useMutation({
    mutationFn: () => {
      if (body === null) throw new Error('No field.');
      return endpoints.historyStatus(body);
    },
    onMutate: () => {
      setError(null);
    },
    onSuccess: (result) => {
      setCurrent(result);
      // The server now has its own answer; the build message is out of date.
      setBuildState(null);
    },
    onError: fail,
  });

  const status = HISTORY_STATUS[current.status];
  const buildUnavailable = buildState?.status === 'unavailable';
  const queued = buildState !== null && !buildUnavailable && current.status === 'not_started';
  const baseline = current.baseline_ndvi;
  const spread = current.baseline_sd;
  const queuedLabel = buildState?.status === 'building' ? 'Being built' : 'Queued';
  const waiting = queued || current.status === 'building';

  return (
    <DisclosureSection
      title="NDVI anomaly"
      headingLevel={4}
      defaultOpen
      meta={
        <StatusBadge tone={queued ? 'accent' : status.tone} icon={queued ? 'wait' : status.icon}>
          {queued ? queuedLabel : status.label}
        </StatusBadge>
      }
    >
      <p className="text-fg-muted text-sm">
        Shows whether the field is greener or less green than usual for this time of year.
      </p>
      {current.status === 'ready' ? (
        <p className="text-sm">
          {`Compared with ${plural(current.years_used, 'earlier year')} (${plural(current.observations, 'clear pass')} in a ${String(current.window_days)}-day window around this date).`}
          {baseline === null || baseline === undefined
            ? ''
            : ` The field's usual NDVI for these dates is ${baseline.toFixed(2)}${
                spread === null || spread === undefined
                  ? ''
                  : `, with a spread of ${spread.toFixed(2)}`
              }.`}
        </p>
      ) : null}
      {current.status === 'not_started' && !queued ? (
        <p className="text-sm">
          The anomaly compares this field with its own earlier years. That history has not been
          built yet.
        </p>
      ) : null}
      {buildUnavailable ? (
        <p className="text-sm" role="status">
          {buildState.message === ''
            ? 'The history cannot be built for this field right now.'
            : buildState.message}
        </p>
      ) : null}
      {waiting ? (
        <p className="text-sm" role="status">
          {buildState?.message !== undefined && buildState.message !== ''
            ? buildState.message
            : 'The history is queued and is built in the background. This can take several minutes.'}
        </p>
      ) : null}
      {current.status === 'unavailable' ? (
        <p className="text-sm">The NDVI anomaly could not be worked out for this field.</p>
      ) : null}

      {current.assumption === null || current.assumption === undefined ? null : (
        <p className="flex items-start gap-1.5 text-sm">
          <InfoIcon size={14} className="mt-0.5 shrink-0" />
          <span>
            <strong>Assumption:</strong> {current.assumption}
          </span>
        </p>
      )}
      <Reasons reasons={current.reasons} />

      {error === null ? null : (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {current.status === 'not_started' && !queued ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={farm === null || build.isPending}
            onClick={() => {
              build.mutate();
            }}
          >
            {build.isPending ? 'Queuing…' : 'Build history'}
          </Button>
        ) : null}
        {waiting ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={farm === null || refresh.isPending}
            onClick={() => {
              refresh.mutate();
            }}
          >
            {refresh.isPending ? 'Checking…' : 'Check progress'}
          </Button>
        ) : null}
      </div>
    </DisclosureSection>
  );
}

/**
 * Short notes on what the newer layers of the analysis rest on: the radar pass behind soil
 * moisture and how much to trust it, why terrain numbers may be missing for a small field, and
 * the state of the NDVI history. Shows nothing when the analysis carried none of them.
 */
export function AnalysisNotes({ response, farm = null }: AnalysisNotesProps) {
  const { radar, history, terrain } = response;
  const terrainShown =
    terrain !== null &&
    terrain !== undefined &&
    (terrain.note !== null || !terrain.per_cell_available)
      ? terrain
      : null;
  if (!radar && !history && terrainShown === null) return null;

  // Open from the start only when something deserves a look; otherwise the notes wait folded.
  const needsLook = radar !== null && radar !== undefined && radar.confidence !== 'normal';
  const confidence = radar ? CONFIDENCE[radar.confidence] : null;

  return (
    <DisclosureSection
      title="About these results"
      headingLevel={3}
      defaultOpen={needsLook}
      keepMounted
      meta={
        confidence === null ? null : (
          <StatusBadge tone={confidence.tone} icon={confidence.icon}>
            {`Radar: ${confidence.label.toLowerCase()}`}
          </StatusBadge>
        )
      }
    >
      {radar ? <RadarNote radar={radar} /> : null}
      {terrainShown === null ? null : <TerrainNote terrain={terrainShown} />}
      {history ? (
        // A new analysis brings a new answer, so the note starts over from it.
        <HistoryNote
          key={`${history.field_key ?? ''}|${history.status}|${String(history.years_used)}`}
          history={history}
          farm={farm}
        />
      ) : null}
    </DisclosureSection>
  );
}
