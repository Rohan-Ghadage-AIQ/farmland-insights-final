import {
  Badge,
  Button,
  CheckIcon,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui';
import type { FarmFeatureCollection } from '@/domain';
import { FieldSummary } from './FieldSummary';
import { PasteField } from './PasteField';
import { SAMPLE_FIELD } from './sample-field';
import { UploadField } from './UploadField';

export interface FieldStepProps {
  /** The current field, normalized by draw, upload or paste. Null until one is given. */
  readonly value: FarmFeatureCollection | null;
  readonly onChange: (collection: FarmFeatureCollection) => void;
  /** Pans/zooms the shared map to the field; omit where the map is not reachable from here. */
  readonly onZoomToField?: () => void;
  /** True while an analysis is running: the step locks (spec 3.4). */
  readonly disabled?: boolean;
}

/**
 * Step 1, "Field" (spec 3.3.1): draw on the map (default), upload or paste a GeoJSON file, plus
 * a sample field and the area/vertex summary. The three inputs all produce the same normalized
 * `FarmFeatureCollection` through `domain.validateFarmGeometry`.
 *
 * The actual drawing canvas lives on the shared map (`features/map`'s `DrawControl`), driven by
 * the same `value`/`onChange`; this step only shows the Draw tab's instructions and status.
 */
export function FieldStep({ value, onChange, onZoomToField, disabled = false }: FieldStepProps) {
  const loadSample = (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled}
      onClick={() => {
        onChange(SAMPLE_FIELD);
      }}
    >
      Load sample field
    </Button>
  );

  return (
    <section aria-labelledby="field-step-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={
              value === null
                ? 'flex size-6 items-center justify-center rounded-full border border-border-strong text-sm font-medium text-fg-muted'
                : 'flex size-6 items-center justify-center rounded-full bg-accent text-accent-fg'
            }
          >
            {value === null ? 1 : <CheckIcon size={14} />}
          </span>
          <h3 id="field-step-title" className="text-base font-semibold text-fg">
            <span className="sr-only">Step 1: </span>Field
          </h3>
          <Badge tone={value === null ? 'neutral' : 'success'}>
            {value === null ? 'To do' : 'Done'}
          </Badge>
        </div>
        {value === null ? null : loadSample}
      </div>

      {value === null ? (
        <div className="flex flex-col items-start gap-2 rounded-panel border border-dashed border-border-strong bg-surface-muted p-3">
          <p className="text-base font-medium text-fg">Start by showing us your field</p>
          <p className="text-sm text-fg-muted">
            Draw its outline on the map, upload a file, or paste one in. Just want a look around?
            Try the sample field.
          </p>
          {loadSample}
        </div>
      ) : null}

      <Tabs defaultValue="draw">
        <TabsList aria-label="How to give the farm boundary">
          <TabsTrigger value="draw" disabled={disabled}>
            Draw
          </TabsTrigger>
          <TabsTrigger value="upload" disabled={disabled}>
            Upload
          </TabsTrigger>
          <TabsTrigger value="paste" disabled={disabled}>
            Paste
          </TabsTrigger>
        </TabsList>

        <TabsContent value="draw">
          <p className="text-sm text-fg-muted">
            {value === null
              ? 'Draw the field outline on the map: press “Draw field” in the toolbar on the map, click each corner of your field, then click the last corner again to finish.'
              : 'Change the outline on the map: use “Edit corners” in the map toolbar to move them, or “Draw field” to start again.'}
          </p>
        </TabsContent>

        <TabsContent value="upload">
          <UploadField onLoad={onChange} disabled={disabled} />
        </TabsContent>

        <TabsContent value="paste">
          <PasteField onLoad={onChange} disabled={disabled} />
        </TabsContent>
      </Tabs>

      {value === null ? null : (
        <FieldSummary field={value} {...(onZoomToField === undefined ? {} : { onZoomToField })} />
      )}
    </section>
  );
}
