import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { logger } from '@/lib/logger';
import {
  createDrawController,
  createTerraDraw,
  farmsEqual,
  type DrawController,
  type DrawState,
} from './draw';
import { useMapActions, useMapInstance } from './map-context';
import type { FarmFeatureCollection } from './types';

export interface DrawControlProps {
  /** The current farm from outside the editor (upload, paste, sample). Loaded for editing. */
  readonly value?: FarmFeatureCollection | null;
  /** Called after every completed change; null when the drawing is empty. */
  readonly onChange?: (farm: FarmFeatureCollection | null) => void;
  readonly onStateChange?: (state: DrawState) => void;
  readonly disabled?: boolean;
  /** `D` starts drawing and `Escape` cancels. On by default; ignored while typing in a field. */
  readonly shortcuts?: boolean;
  /** True when a parent places the toolbar (no floating position of its own). */
  readonly inline?: boolean;
}

const IDLE: DrawState = { mode: 'idle', canUndo: false, canRedo: false, hasPolygon: false };

const isTypingTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

const TOOL_CLASS =
  'bg-surface text-fg hover:bg-surface-muted border-border-strong min-h-8 rounded-control border px-2.5 py-1 text-sm aria-disabled:opacity-50 disabled:opacity-50';
const ACTIVE_CLASS =
  'bg-accent text-accent-fg ring-ring min-h-8 rounded-control border border-transparent px-2.5 py-1 text-sm font-semibold ring-2 ring-offset-1 ring-offset-surface';

/** The one line of help shown under the toolbar for the tool that is in use. */
export function drawHint(mode: DrawState['mode'], disabled: boolean): string | null {
  if (disabled) return 'Drawing is paused while the analysis runs.';
  if (mode === 'drawing')
    return 'Click to add corners, double-click to finish. Press Esc to cancel.';
  if (mode === 'editing') return 'Drag a corner dot to move it. Press Esc when you are done.';
  return null;
}

/**
 * Polygon drawing and vertex editing on the map, with undo/redo. Must be rendered inside
 * `<MapView>`. Terra Draw is created once the basemap style is ready and rebuilt after a
 * basemap switch (which wipes its layers), keeping the drawn field.
 */
export function DrawControl({
  value = null,
  onChange,
  onStateChange,
  disabled = false,
  shortcuts = true,
  inline = false,
}: DrawControlProps) {
  const map = useMapInstance();
  const actions = useMapActions();
  const [state, setState] = useState<DrawState>(IDLE);
  const controllerRef = useRef<DrawController | null>(null);

  const emitChange = useEffectEvent((farm: FarmFeatureCollection | null) => {
    onChange?.(farm);
  });
  const reportState = useEffectEvent((next: DrawState) => {
    setState(next);
    onStateChange?.(next);
  });
  const latestValue = useEffectEvent(() => value);

  useEffect(() => {
    const teardown = (): void => {
      try {
        controllerRef.current?.destroy();
      } catch (error) {
        // After a style reload Terra Draw's layers are already gone; there is nothing to recover.
        logger.warn('Terra Draw teardown failed', error);
      }
      controllerRef.current = null;
    };

    // Order 2: after the grid and farm layers, so drawing renders on top of them.
    const off = actions.onStyleReady(() => {
      const keep = controllerRef.current?.getValue() ?? latestValue();
      teardown();
      const controller = createDrawController(createTerraDraw(map), {
        onChange: emitChange,
        onState: reportState,
      });
      controller.start();
      controller.setFarm(keep);
      controllerRef.current = controller;
    }, 2);

    return () => {
      off();
      teardown();
    };
  }, [actions, map]);

  // Load a farm that changed outside the editor, but never echo the editor's own edits back.
  useEffect(() => {
    const controller = controllerRef.current;
    if (controller === null || farmsEqual(controller.getValue(), value)) return;
    controller.setFarm(value);
  }, [value]);

  useEffect(() => {
    if (disabled) controllerRef.current?.stopDrawing();
  }, [disabled]);

  const startDrawing = useEffectEvent(() => {
    if (!disabled) controllerRef.current?.startDrawing();
  });
  const cancel = useEffectEvent(() => {
    controllerRef.current?.stopDrawing();
  });

  useEffect(() => {
    if (!shortcuts) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTypingTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'd' || event.key === 'D') startDrawing();
      else if (event.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [shortcuts]);

  const drawing = state.mode === 'drawing';
  const editing = state.mode === 'editing';
  const hint = drawHint(state.mode, disabled);

  return (
    <div
      className={
        'bg-surface text-fg border-border rounded-panel shadow-float flex w-fit max-w-full flex-col gap-1 border p-1' +
        (inline ? '' : ' absolute top-3 left-3 z-10')
      }
    >
      <div role="toolbar" aria-label="Drawing tools" className="flex flex-wrap gap-1">
        <button
          type="button"
          aria-pressed={drawing}
          disabled={disabled}
          onClick={() => {
            if (drawing) controllerRef.current?.stopDrawing();
            else controllerRef.current?.startDrawing();
          }}
          className={drawing ? ACTIVE_CLASS : TOOL_CLASS}
        >
          Draw field
        </button>
        <button
          type="button"
          aria-pressed={editing}
          disabled={disabled || !state.hasPolygon}
          onClick={() => {
            if (editing) controllerRef.current?.stopDrawing();
            else controllerRef.current?.startEditing();
          }}
          className={editing ? ACTIVE_CLASS : TOOL_CLASS}
        >
          Edit corners
        </button>
        <button
          type="button"
          disabled={disabled || !state.canUndo}
          onClick={() => controllerRef.current?.undo()}
          className={TOOL_CLASS}
        >
          Undo
        </button>
        <button
          type="button"
          disabled={disabled || !state.canRedo}
          onClick={() => controllerRef.current?.redo()}
          className={TOOL_CLASS}
        >
          Redo
        </button>
        <button
          type="button"
          disabled={disabled || !state.hasPolygon}
          onClick={() => controllerRef.current?.clear()}
          className={TOOL_CLASS}
        >
          Clear
        </button>
      </div>
      <p aria-live="polite" className={hint === null ? 'sr-only' : 'text-fg px-1.5 pb-1 text-xs'}>
        {hint}
      </p>
    </div>
  );
}
