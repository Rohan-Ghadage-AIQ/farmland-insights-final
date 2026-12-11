import { useEffect, useRef } from 'react';
import { useMapActions } from './map-context';
import {
  PICTURE_BEFORE_LAYER_ID,
  PICTURE_LAYER_IDS,
  boundsToCoordinates,
  clampPictureOpacity,
  pictureLayerId,
  pictureUrl,
  type PictureLayer,
  type PictureLayerId,
  type PictureVisibility,
} from './picture-layers';

export interface PictureOverlayProps {
  /** `response.layers`; empty before an analysis or when none could be made. */
  readonly layers: readonly PictureLayer[];
  readonly visible: PictureVisibility;
  /** 0 to 1, for every picture. */
  readonly opacity: number;
}

/**
 * Puts the switched-on pictures on the map as image sources with a raster layer each, and takes
 * them off again when they are switched off, replaced by a new analysis, or no longer in the
 * response. Runs again after every style load, because changing the basemap or theme replaces
 * the style and with it every source and layer. Order -1: before `GridOverlay` (order 0), so on a
 * reload the pictures are added first and the grid ends up on top. Renders nothing.
 */
export function PictureOverlay({ layers, visible, opacity }: PictureOverlayProps) {
  const actions = useMapActions();
  // The picture each id was last drawn from, so a new analysis replaces a stale image.
  const drawn = useRef(new Map<PictureLayerId, PictureLayer>());

  useEffect(
    () =>
      actions.onStyleReady(() => {
        const alpha = clampPictureOpacity(opacity);
        for (const id of PICTURE_LAYER_IDS) {
          const mapId = pictureLayerId(id);
          const wanted = visible[id] ? layers.find((layer) => layer.id === id) : undefined;
          const present = actions.hasImageLayer(mapId);
          if (wanted === undefined) {
            if (present) actions.removeImageLayer(mapId);
            drawn.current.delete(id);
            continue;
          }
          // After a style reload the layer is gone even though `drawn` remembers it.
          if (present && drawn.current.get(id) !== wanted) actions.removeImageLayer(mapId);
          if (!actions.hasImageLayer(mapId)) {
            actions.addImageLayer({
              id: mapId,
              url: pictureUrl(wanted),
              coordinates: boundsToCoordinates(wanted.bounds),
              opacity: alpha,
              beforeId: PICTURE_BEFORE_LAYER_ID,
            });
          } else {
            actions.setPaint(mapId, 'raster-opacity', alpha);
          }
          drawn.current.set(id, wanted);
        }
      }, -1),
    [actions, layers, visible, opacity],
  );

  // Leaving the map (unmount) takes the pictures with it, so none are left behind.
  useEffect(() => {
    const ownDrawn = drawn.current;
    return () => {
      for (const id of ownDrawn.keys()) actions.removeImageLayer(pictureLayerId(id));
      ownDrawn.clear();
    };
  }, [actions]);

  return null;
}
