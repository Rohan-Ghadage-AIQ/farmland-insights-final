import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { endpoints, isApiError, userMessage, type MlClusterResult } from '@/api';
import { areaHectares, type FarmAnalysisRequest, type FarmFeatureCollection } from '@/domain';
import { session } from '@/lib/session';
import { Button } from '@/components/ui';
import {
  mlCropSummaries,
  mlFieldCount,
  mlIndexValue,
  safeCropColor,
  withOtherLast,
  type MlCropSummary,
} from './ml-crops';
import { rabiSeasonForPeriod } from './ml-season';

export interface MlCropCardProps {
  /** The drawn/loaded field to delineate inside; null disables the run. */
  readonly farm: FarmFeatureCollection | null;
  /** The submitted analysis request, for the Rabi season window; defaults when missing. */
  readonly request?: FarmAnalysisRequest | null;
  /**
   * The ML result, when the parent owns it (controlled). When given — including `null` —
   * THAT is the result the card displays, so remounting the card (view/selection switches
   * move it between branches) can never lose an identification the parent still holds.
   * Runs report through `onResult`. Omitting it keeps the card's own internal result
   * (standalone use and tests).
   */
  readonly result?: MlClusterResult | null;
  /** Reports every outcome upward so the exports can include the ML result in the reports. */
  readonly onResult?: (result: MlClusterResult | null) => void;
  /**
   * Reports each started run upward as ONE promise that resolves to that run's identified
   * result on success and `null` on error or when superseded, so a report download clicked
   * while a run is still in flight can await the run and then include the fresh result
   * instead of silently omitting the ML pages.
   */
  readonly onRunStart?: (run: Promise<MlClusterResult | null>) => void;
}

/** The season indices shown per crop in the compact table, with the key styles servers send. */
const MINI_INDEX_COLUMNS = [
  { label: 'NDVI peak', keys: ['NDVI_peak', 'ndvi_peak'] },
  { label: 'NDVI mean', keys: ['NDVI_mean', 'ndvi_mean'] },
  { label: 'NDMI mean', keys: ['NDMI_mean', 'ndmi_mean'] },
  { label: 'NDRE mean', keys: ['NDRE_mean', 'ndre_mean'] },
] as const;

/** How many crops the compact indices table lists (the busiest ones). */
const MINI_TABLE_CROPS = 6;

function formatMiniIndex(value: number | null): string {
  return value === null ? '—' : value.toFixed(2);
}

/**
 * Plain-words message for a failed identification run. The ML endpoints author
 * their messages for the user (e.g. "season has not finished yet — use the
 * latest completed Rabi season…", Earth Engine unavailable), so a structured
 * server detail is shown here — scoped to this card, unlike the global
 * `userMessage` copy which never leaks raw 5xx text elsewhere.
 */
function mlRunErrorMessage(err: unknown): string {
  if (!isApiError(err)) return 'Crop identification failed. Please try again in a moment.';
  if (err.kind === 'timeout') {
    return 'Crop identification took too long. It can run for several minutes; please try again.';
  }
  if (err.kind === 'server' && err.detail.trim() !== '' && err.detail !== 'Internal Server Error') {
    return err.detail;
  }
  return userMessage(err);
}

/** Authored message from a failed PDF response body, if one is present. */
async function pdfErrorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.clone().json();
    if (typeof body === 'object' && body !== null && 'detail' in body) {
      const detail: unknown = body.detail;
      if (typeof detail === 'string' && detail !== '') return detail;
      if (typeof detail === 'object' && detail !== null && 'message' in detail) {
        const message: unknown = detail.message;
        if (typeof message === 'string' && message !== '') return message;
      }
    }
  } catch {
    // Non-JSON body: fall through to the generic line.
  }
  return 'The ML report could not be downloaded. Please try again.';
}

function CropChips({ crops }: { readonly crops: readonly MlCropSummary[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Identified crops">
      {crops.map((crop) => (
        <li
          key={crop.crop}
          className="border-border bg-surface text-fg inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-sm"
        >
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: safeCropColor(crop.cropColor) }}
          />
          <span>
            {crop.crop} · {String(crop.farms)} {crop.farms === 1 ? 'field' : 'fields'}
          </span>
        </li>
      ))}
    </ul>
  );
}

function MiniIndexTable({ crops }: { readonly crops: readonly MlCropSummary[] }) {
  const top = withOtherLast(
    [...crops].sort((a, b) => b.farms - a.farms).slice(0, MINI_TABLE_CROPS),
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr>
            <th scope="col" className="py-1 pr-2 text-left font-medium">
              Crop
            </th>
            {MINI_INDEX_COLUMNS.map((column) => (
              <th key={column.label} scope="col" className="py-1 pr-2 text-right font-medium">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {top.map((crop) => (
            <tr key={crop.crop} className="border-border border-t">
              <th scope="row" className="py-1 pr-2 text-left font-medium">
                {crop.crop}
              </th>
              {MINI_INDEX_COLUMNS.map((column) => (
                <td key={column.label} className="py-1 pr-2 text-right tabular-nums">
                  {formatMiniIndex(mlIndexValue(crop.indices, column.keys))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Runs ML delineation + crop identification inside the analyzed field and summarises the
 * result here; the outcome is handed up via `onResult` so the downloadable reports can carry
 * the ML pages. Identification runs AUTOMATICALLY once per field+period (see the auto-run
 * effect below — the card only mounts after a successful analysis, so that is the gate);
 * the button then only re-runs it. The result is cleared whenever the field or the analysis
 * period changes, so a stale identification is never exported against a different field —
 * but never on mount/remount with the same field+period (a view switch remounts this card,
 * and the parent-owned controlled `result` must survive that).
 */
export function MlCropCard({
  farm,
  request,
  result: controlledResult,
  onResult,
  onRunStart,
}: MlCropCardProps) {
  const [running, setRunning] = useState(false);
  const [targetFieldHa, setTargetFieldHa] = useState<string>('1');
  const [error, setError] = useState<string | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfStatus, setPdfStatus] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [internalResult, setInternalResult] = useState<MlClusterResult | null>(null);
  const headingId = useId();
  const hintId = useId();
  // The latest callback in a ref, and a run counter, so a farm change mid-request (the ML
  // call can run for minutes) cannot resurrect a result for the previous field.
  const onResultRef = useRef(onResult);
  const onRunStartRef = useRef(onRunStart);
  const runRef = useRef(0);
  // Farm+period signatures already auto-attempted by THIS mount, and a stable per-object id
  // for each farm (identities, not serialized geometry, so a signature is cheap and exact).
  // The set makes StrictMode's double effect and everyday re-renders fire at most once; a
  // failed attempt stays recorded, so there is no automatic retry loop — the manual button
  // is the retry. Selector changes are not part of the signature, so they never auto-rerun.
  const attemptedRef = useRef(new Set<string>());
  const farmIdsRef = useRef(new WeakMap<FarmFeatureCollection, number>());
  const nextFarmIdRef = useRef(1);

  useEffect(() => {
    onResultRef.current = onResult;
    onRunStartRef.current = onRunStart;
  });

  const seasonStart = request?.start_date ?? '';
  const seasonEnd = request?.end_date ?? '';
  const period = `${seasonStart}..${seasonEnd}`;
  // The farm+period this mount last notified the parent about, initialised to the MOUNT
  // key: the clear effect below fires only when the key actually changes while mounted,
  // never on mount/remount with the same key.
  const previousKeyRef = useRef<{
    readonly farm: FarmFeatureCollection | null;
    readonly period: string;
  }>({
    farm,
    period,
  });
  // Adjusting state during render (the React-endorsed pattern for resetting on prop change):
  // a new farm or period clears any result from the previous field before it can be seen,
  // and invalidates an in-flight run. The parent is told in the effect below, after commit.
  // Initialised to the mount farm/period, so a fresh mount never clears anything.
  const [previousFarm, setPreviousFarm] = useState(farm);
  const [previousPeriod, setPreviousPeriod] = useState(period);
  if (farm !== previousFarm || period !== previousPeriod) {
    setPreviousFarm(farm);
    setPreviousPeriod(period);
    setInternalResult(null);
    setError(null);
    setRunning(false);
    setDownloadingPdf(false);
    setPdfStatus(null);
    setPdfError(null);
  }
  useEffect(() => {
    const previous = previousKeyRef.current;
    if (previous.farm === farm && previous.period === period) return;
    previousKeyRef.current = { farm, period };
    runRef.current += 1;
    onResultRef.current?.(null);
  }, [farm, period]);

  const season = rabiSeasonForPeriod(seasonStart, seasonEnd);
  const hasFarm = farm !== null && farm.features.length > 0;
  const farmAreaHa = useMemo(() => (farm === null ? 0 : areaHectares(farm)), [farm]);
  const targetHa = Number(targetFieldHa);
  const expectedFields = targetHa > 0 ? Math.max(1, Math.round(farmAreaHa / targetHa)) : 0;
  const tooLarge = farmAreaHa > 2000;
  // Controlled when the parent supplies `result` (even null): that is the displayed result.
  const result = controlledResult === undefined ? internalResult : controlledResult;

  const run = async (): Promise<void> => {
    if (farm === null || farm.features.length === 0 || running) return;
    runRef.current += 1;
    const runId = runRef.current;
    setRunning(true);
    setError(null);
    // The whole run is ONE promise handed upward via `onRunStart` before it is awaited
    // here: it resolves to the identified result on success and to `null` on error or
    // when superseded (a newer run, or a farm/period change bumped `runRef`), so a
    // download clicked mid-run can await it without ever seeing a stale result.
    const runPromise = (async (): Promise<MlClusterResult | null> => {
      try {
        const identified = await endpoints.mlDelineate(farm, {
          seasonStart: season.seasonStart,
          seasonEnd: season.seasonEnd,
          includePixels: false,
          targetFieldHa: targetHa > 0 ? targetHa : 1,
        });
        if (runRef.current !== runId) return null;
        // Uncontrolled keeps its own copy; controlled leaves ownership to the parent.
        if (controlledResult === undefined) setInternalResult(identified);
        onResultRef.current?.(identified);
        return identified;
      } catch (err) {
        if (runRef.current !== runId) return null;
        if (controlledResult === undefined) setInternalResult(null);
        onResultRef.current?.(null);
        setError(mlRunErrorMessage(err));
        return null;
      } finally {
        if (runRef.current === runId) setRunning(false);
      }
    })();
    onRunStartRef.current?.(runPromise);
    await runPromise;
  };

  // The latest `run` in a ref (same pattern as `onResultRef`), so the auto-run effect can
  // call the current closure without `run` — recreated every render — being a dependency.
  const latestRunRef = useRef(run);
  useEffect(() => {
    latestRunRef.current = run;
  });

  // AUTOMATIC identification: once this mount has a usable farm (the card only mounts in
  // the downloads block after a successful analysis), within the 2,000 ha limit, with no
  // result yet for this farm+period and no attempt already recorded, run delineation +
  // identification exactly once — the same season/target defaults as the manual button
  // (Rabi season of the request, `includePixels: false`, the selector's current value,
  // `'1'` ha until changed). The signature is recorded BEFORE running: StrictMode's
  // double effect, re-renders and a remount that finds a controlled result already
  // present cannot double-fire, and a failed attempt is not retried automatically (the
  // button becomes "Retry crop identification"). Changing the typical-field-size selector
  // afterwards does NOT auto-rerun — that stays a manual re-run.
  useEffect(() => {
    if (farm === null || !hasFarm || tooLarge || running || result !== null) return;
    let farmId = farmIdsRef.current.get(farm);
    if (farmId === undefined) {
      farmId = nextFarmIdRef.current;
      nextFarmIdRef.current += 1;
      farmIdsRef.current.set(farm, farmId);
    }
    const signature = `${String(farmId)}:${period}`;
    if (attemptedRef.current.has(signature)) return;
    attemptedRef.current.add(signature);
    void latestRunRef.current();
  }, [farm, hasFarm, tooLarge, running, result, period]);

  /**
   * Downloads the ML PDF straight from the already-processed result above:
   * the identification (delineation + crops + indices) is NOT re-run, and no
   * heatmaps are regenerated (`includeHeatmaps: false`), so the download is
   * just the server rendering the PDF from `result` — near-instant.
   */
  const downloadMlReport = async (): Promise<void> => {
    if (result === null || downloadingPdf) return;
    setDownloadingPdf(true);
    setPdfError(null);
    setPdfStatus(null);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      controller.abort();
    }, 120_000);
    try {
      const response = await fetch('/api/v1/ml/report-pdf', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.getToken() ?? ''}`,
        },
        body: JSON.stringify({ result, mapImage: null, includeHeatmaps: false }),
        signal: controller.signal,
      });
      if (!response.ok) {
        setPdfError(await pdfErrorMessage(response));
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'farmland-ml-report.pdf';
        anchor.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      setPdfStatus('ML report downloaded.');
    } catch {
      setPdfError('The ML report could not be downloaded. Please try again.');
    } finally {
      window.clearTimeout(timer);
      setDownloadingPdf(false);
    }
  };

  const crops = result === null ? [] : mlCropSummaries(result);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h4 id={headingId} className="text-base font-semibold text-fg">
        Crop identification (ML)
      </h4>
      {hasFarm ? (
        <p className="text-sm text-fg-muted">
          Field area ~{farmAreaHa.toFixed(farmAreaHa >= 100 ? 0 : 1)} ha · ~{expectedFields}{' '}
          delineated fields expected at {targetFieldHa} ha each.
        </p>
      ) : null}
      <label className="text-fg inline-flex items-center gap-2 text-sm font-medium">
        Typical field size
        <select
          aria-label="Typical field size"
          value={targetFieldHa}
          disabled={running}
          onChange={(event) => {
            setTargetFieldHa(event.target.value);
          }}
          className="border-border-strong bg-surface text-fg min-h-9 rounded-control border px-2 text-sm"
        >
          <option value="0.5">0.5 ha</option>
          <option value="1">1 ha</option>
          <option value="2">2 ha</option>
        </select>
      </label>
      <Button
        variant="secondary"
        size="md"
        className="self-start"
        disabled={!hasFarm || running || tooLarge}
        disabledReason={
          !hasFarm
            ? 'Draw or load a field first.'
            : tooLarge
              ? 'ML delineation supports up to 2,000 ha — split this field or use a smaller polygon.'
              : undefined
        }
        loading={running}
        aria-describedby={hintId}
        onClick={() => {
          void run();
        }}
      >
        {running
          ? 'Delineating and identifying…'
          : result !== null
            ? 'Re-run crop identification'
            : error !== null
              ? 'Retry crop identification'
              : 'Delineate + identify crops in this field'}
      </Button>
      <p id={hintId} className="text-sm text-fg-muted">
        Runs automatically after analysis: splits this field into individual fields and identifies
        each one&apos;s crop over the latest completed Rabi imagery ({season.seasonStart} to{' '}
        {season.seasonEnd}). This can take several minutes. Use the button to re-run it.
      </p>
      {tooLarge ? (
        <p role="alert" className="text-sm text-danger">
          This field is ~{farmAreaHa.toFixed(0)} ha — ML delineation supports up to 2,000 ha. Split
          the polygon or use a smaller one on the Delineate page.
        </p>
      ) : farmAreaHa > 500 ? (
        <p role="status" className="text-sm text-warning">
          Large field (~{farmAreaHa.toFixed(0)} ha, ~{expectedFields} delineated fields expected) —
          delineation + identification can take several minutes. A larger typical field size reduces
          the count.
        </p>
      ) : null}

      {running ? (
        <p role="status" aria-live="polite" className="text-sm text-fg-muted">
          Delineating fields and identifying crops…
        </p>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      {result === null ? null : (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-fg">
            {String(mlFieldCount(result))} fields delineated · {String(crops.length)} crops ·{' '}
            {String(result.clusters.length)} clusters
          </p>
          <CropChips crops={crops} />
          {result.crops.length === 0 ? null : <MiniIndexTable crops={crops} />}
          <p className="text-sm text-fg-muted">
            These delineated fields, crop colours and indices are included in the full report
            download. The ML report below renders instantly from this processed result — no
            re-delineation.
          </p>
          <Button
            variant="secondary"
            size="md"
            className="self-start"
            loading={downloadingPdf}
            onClick={() => {
              void downloadMlReport();
            }}
          >
            {downloadingPdf ? 'Preparing ML report…' : 'Download ML report (PDF)'}
          </Button>
          {pdfError === null ? null : (
            <p role="alert" className="text-sm text-danger">
              {pdfError}
            </p>
          )}
          {pdfStatus === null ? null : (
            <p role="status" className="text-sm text-fg-muted">
              {pdfStatus}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
