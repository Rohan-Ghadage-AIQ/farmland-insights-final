"""Watershed segmentation, morphological cleaning, polygonization, and
DelAnyFlow-style anchor-guided simplification.

Moved verbatim from the former ``app/services/model_delineation.py``
(``absorb_small_regions``, seed-splitting ``segment_probability``,
``labels_to_polygons``, UTM finalize, rectangle output) plus the new
paper post-processing:

* :func:`morph_clean_labels` -- per-instance morphological cleaning in
  descending area order (DelAnyFlow): 3x3 erosion (1 iteration, cleaves
  1 px bridges) -> keep the largest connected component -> 3x3 dilation
  (1 iteration) constrained to the instance's own pixels (or unlabelled
  pixels), restoring the margin without crossing into neighbours.
  The paper does not state a kernel size; 3x3 / 1 iteration is used here.
  Regions whose cleaned area is < 80% of the original (the paper discards
  them) are instead *absorbed into their longest-border neighbour* --
  a documented deviation: our watershed is a partition, so discarding
  would punch coverage holes; absorbing keeps full AOI coverage.
  Pixels a retained region does not restore (bridge stubs, secondary
  fragments) likewise become unlabelled and are absorbed component-wise
  into the longest-border neighbour by the same step.
* :func:`anchor_guided_simplify` -- anchor-guided simplification
  (DelAnyFlow section 2.5 / Fig. 6 / Supp. S4): densify rings, build a
  vertex-frequency map on a 1 m grid, pin vertices that have a
  strictly-lower-frequency neighbour as permanent anchors, and
  RDP-simplify only the chains between anchors. A chain shared by two
  neighbours has identical input coordinates, hence identical simplified
  output: shared boundaries stay coincident (no gaps/overlaps).
"""
from __future__ import annotations

import numpy as np

from .errors import CropBoundaryError

# Rectangle output (production default): each delineated polygon is
# replaced, in UTM metres, by the rectangle with the same orientation
# and aspect ratio as its minimum-rotated rectangle, scaled about the
# polygon centroid so its area matches the polygon area
# (``"area-vector"``). ``"mrr"`` keeps the full (unscaled)
# minimum-rotated rectangle instead; ``"none"`` disables replacement.
# ``RECT_MIN_FILL`` gates replacement on fill = area / MRR area
# (0.0 = replace every polygon). Applied per polygon part, never to a
# MultiPolygon union as a whole. AOI-edge parcels clipped by the
# post-rectangle AOI re-clip may cease to be rectangles (documented
# exception); interior parcels are exact rectangles.
RECT_MIN_FILL = 0.0
RECT_OUTPUT_MODE = "none"
_RECT_OUTPUT_MODES = ("area-vector", "mrr", "none")

# DelAnyFlow post-processing constants (see module docstring).
MORPH_MIN_REMAINING_FRACTION = 0.8
ANCHOR_SIMPLIFY_TOLERANCE_M = 5.0
_ANCHOR_GRID_M = 1.0
_ANCHOR_DENSIFY_M = 2.0


# --------------------------------------------------------------- segmentation
def absorb_small_regions(labels: np.ndarray, min_area_px: int) -> np.ndarray:
    """Absorb regions < min_area_px into the longest-border neighbour (iterative)."""
    labels = np.asarray(labels)
    if labels.size == 0 or min_area_px <= 1:
        return labels.copy()
    out = labels.copy()
    for _ in range(int(out.max()) + 2 if out.size else 0):
        ids, counts = np.unique(out[out > 0], return_counts=True) if (out > 0).any() else (np.array([]), np.array([]))
        if ids.size == 0:
            break
        small = [int(i) for i, c in zip(ids, counts) if int(c) < int(min_area_px)]
        if not small:
            break
        small.sort(key=lambda i: int(counts[list(ids).index(i)]))
        progressed = False
        for lab in small:
            if not (out == lab).any():
                continue
            borders: dict[int, int] = {}
            # horizontal neighbour pairs
            a, b = out[:, :-1], out[:, 1:]
            m = (a == lab) & (b > 0) & (b != lab)
            for v in b[m].tolist():
                borders[int(v)] = borders.get(int(v), 0) + 1
            m = (b == lab) & (a > 0) & (a != lab)
            for v in a[m].tolist():
                borders[int(v)] = borders.get(int(v), 0) + 1
            # vertical neighbour pairs
            a, b = out[:-1, :], out[1:, :]
            m = (a == lab) & (b > 0) & (b != lab)
            for v in b[m].tolist():
                borders[int(v)] = borders.get(int(v), 0) + 1
            m = (b == lab) & (a > 0) & (a != lab)
            for v in a[m].tolist():
                borders[int(v)] = borders.get(int(v), 0) + 1
            if borders:
                best = sorted(borders.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
                out[out == lab] = best
                progressed = True
        if not progressed:
            break
    return out


def _absorb_orphan_pixels(new_labels: np.ndarray, orphan_mask: np.ndarray) -> np.ndarray:
    """Assign each orphan connected component to its longest-border label.

    Borders are counted on the snapshot of ``new_labels`` (4-neighbour
    pairs), ties go to the smallest label id, and components with no
    labelled neighbour stay 0. This is the absorb step for pixels left
    unlabelled by :func:`morph_clean_labels` (discarded regions and
    non-restored bridge/fragment pixels).
    """
    if not orphan_mask.any() or not (new_labels > 0).any():
        return new_labels
    from scipy import ndimage

    comp, ncomp = ndimage.label(orphan_mask)
    if ncomp == 0:
        return new_labels
    max_lab = int(new_labels.max())
    stride = max_lab + 1

    def _pairs(ca, cb, la, lb):
        m1 = (ca > 0) & (lb > 0)
        m2 = (cb > 0) & (la > 0)
        codes = np.concatenate([
            (ca[m1].astype(np.int64) * stride + lb[m1].astype(np.int64)),
            (cb[m2].astype(np.int64) * stride + la[m2].astype(np.int64)),
        ]) if (m1.any() or m2.any()) else np.zeros(0, dtype=np.int64)
        return codes

    codes = np.concatenate([
        _pairs(comp[:, :-1], comp[:, 1:], new_labels[:, :-1], new_labels[:, 1:]),
        _pairs(comp[:-1, :], comp[1:, :], new_labels[:-1, :], new_labels[1:, :]),
    ]) if new_labels.size else np.zeros(0, dtype=np.int64)
    if codes.size == 0:
        return new_labels
    uniq, cnts = np.unique(codes, return_counts=True)
    borders: dict[int, dict[int, int]] = {}
    for code, cnt in zip(uniq.tolist(), cnts.tolist()):
        cid, lab = int(code) // stride, int(code) % stride
        borders.setdefault(cid, {})[lab] = int(cnt)
    out = new_labels.copy()
    for cid, lab_borders in borders.items():
        best = sorted(lab_borders.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        out[comp == cid] = best
    return out


def morph_clean_labels(labels: np.ndarray, min_area_px: int | None = None, *,
                       min_remaining_fraction: float = MORPH_MIN_REMAINING_FRACTION) -> np.ndarray:
    """Per-instance morphological cleaning in descending area order.

    For each label (largest first; ties by label id): binary erosion
    with a 3x3 structure (1 iteration, cleaving 1 px bridges) -> keep
    only the largest connected component of the erosion -> binary
    dilation (1 iteration) constrained to ``original == 0 | original ==
    label`` (and to pixels not already claimed by an earlier, larger
    label), restoring the margin without crossing into neighbours.

    A label whose restored area is < ``min_remaining_fraction`` (default
    0.8, the DelAnyFlow remaining-area rule) of its original area is
    discarded as an instance; instead of punching a hole (documented
    deviation preserving partition coverage) its pixels -- like any
    non-restored pixels (bridge stubs, secondary fragments) -- become
    unlabelled orphans and are absorbed component-wise into their
    longest-border neighbour (see :func:`_absorb_orphan_pixels`).
    Labels smaller than ``min_area_px`` bypass cleaning unchanged; the
    caller's :func:`absorb_small_regions` merges those next.

    Kernel size is not stated in the paper; 3x3 / 1 iteration is used.
    """
    try:
        from scipy import ndimage
    except Exception as exc:
        raise CropBoundaryError(503, "ML_MODEL_UNAVAILABLE",
                                "Delineation needs scipy on this server.",
                                f"{type(exc).__name__}: {exc}") from exc
    orig = np.asarray(labels)
    if orig.size == 0:
        return orig.copy()
    dtype = orig.dtype if np.issubdtype(orig.dtype, np.integer) else np.int32
    new = np.zeros(orig.shape, dtype=dtype)
    present = orig > 0
    if not present.any():
        return new
    ids, counts = np.unique(orig[present], return_counts=True)
    order = sorted(zip(ids.tolist(), counts.tolist()), key=lambda t: (-int(t[1]), int(t[0])))
    structure = np.ones((3, 3), dtype=bool)
    min_px = int(min_area_px) if min_area_px is not None else 1
    for lab, area in order:
        lab, area = int(lab), int(area)
        if area < min_px:
            new[orig == lab] = lab
            continue
        mask = orig == lab
        eroded = ndimage.binary_erosion(mask, structure=structure, iterations=1)
        restored = np.zeros(orig.shape, dtype=bool)
        if eroded.any():
            cc, ncc = ndimage.label(eroded)
            cc_counts = np.bincount(cc.ravel(), minlength=ncc + 1)
            cc_counts[0] = 0
            core = cc == int(np.argmax(cc_counts))  # largest CC, first max on ties
            dilated = ndimage.binary_dilation(core, structure=structure, iterations=1)
            restored = dilated & (mask | (orig == 0)) & ((new == 0) | (new == lab))
        remaining = float(restored.sum()) / float(area) if area else 0.0
        if remaining >= float(min_remaining_fraction):
            new[restored] = lab
        # else: discarded -> its pixels stay 0 in `new` and are absorbed below.
    orphans = (orig > 0) & (new == 0)
    if orphans.any():
        new = _absorb_orphan_pixels(new, orphans)
    return new


def _make_seeds(interior: np.ndarray, min_area_px: int, seed_min_px: int) -> np.ndarray:
    """Watershed seeds from the sub-threshold interior mask (extracted helper).

    Seeds are connected components of the 1 px-eroded interior; mega-
    components (weak boundary lines leak interiors together) are split
    at distance-transform peaks so the watershed gets one seed per part.
    """
    from scipy import ndimage

    eroded = ndimage.binary_erosion(interior, structure=np.ones((3, 3), dtype=bool), iterations=1)
    seeds_raw, n = ndimage.label(eroded)  # 4-connected
    seeds = np.zeros_like(seeds_raw)
    if n == 0:
        return seeds
    counts = np.bincount(seeds_raw.ravel(), minlength=n + 1)
    nxt = 0
    split_threshold_px = max(int(seed_min_px) * 25, 500)
    for old in range(1, n + 1):
        if counts[old] < int(seed_min_px):
            continue
        members = seeds_raw == old
        peaks = None
        if int(counts[old]) > split_threshold_px:
            try:
                from skimage.feature import peak_local_max

                dist = ndimage.distance_transform_edt(members)
                min_dist = max(8, int(round(float(min_area_px) ** 0.5)))
                coords = peak_local_max(dist, min_distance=min_dist,
                                        threshold_abs=3, labels=members)
                if len(coords) >= 2:
                    peaks = [(int(r), int(c)) for r, c in coords]
            except Exception:
                peaks = None
        if peaks:
            for r, c in peaks:
                nxt += 1
                seeds[r, c] = nxt
        else:
            nxt += 1
            seeds[members] = nxt
    return seeds


def segment_probability(prob: np.ndarray, aoi_mask: np.ndarray, threshold: float = 0.5,
                        min_area_px: int = 10, seed_min_px: int = 20, *,
                        morph_clean: bool = True,
                        morph_min_remaining_fraction: float = MORPH_MIN_REMAINING_FRACTION) -> np.ndarray:
    """Watershed segmentation of a boundary-probability map (pure, array in/out).

    Post-cleaning (default on, DelAnyFlow morphological cleaning):
    after the watershed, :func:`morph_clean_labels` cleaves 1 px
    bridges / drops secondary fragments (discarded regions are absorbed
    into their longest-border neighbour), then small regions are
    absorbed via :func:`absorb_small_regions` as before. Pass
    ``morph_clean=False`` for the former behaviour.
    """
    try:
        from skimage.segmentation import watershed
    except Exception as exc:
        raise CropBoundaryError(503, "ML_MODEL_UNAVAILABLE",
                                "Delineation needs scipy/scikit-image on this server.",
                                f"{type(exc).__name__}: {exc}") from exc
    prob = np.asarray(prob, dtype=np.float32)
    mask = np.asarray(aoi_mask, dtype=bool)
    if prob.shape != mask.shape:
        raise CropBoundaryError(422, "ML_BAD_INPUT", "Probability map and AOI mask shapes differ.")
    labels = np.zeros(prob.shape, dtype=np.int32)
    if not mask.any():
        return labels
    interior = (prob < float(threshold)) & mask
    seeds = _make_seeds(interior, min_area_px, seed_min_px)
    if not (seeds > 0).any():
        return labels
    labels = watershed(prob, seeds, mask=mask).astype(np.int32, copy=False)
    if morph_clean:
        labels = morph_clean_labels(labels, int(min_area_px) if min_area_px else None,
                                    min_remaining_fraction=morph_min_remaining_fraction)
    if min_area_px and int(min_area_px) > 1:
        labels = absorb_small_regions(labels, int(min_area_px))
    return labels


def _pixel_area_m2(transform) -> float:
    try:
        return abs(float(transform.a) * float(transform.e) - float(transform.b) * float(transform.d))
    except Exception:
        return 100.0


def _min_area_px(transform, min_area_ha: float) -> int:
    px = _pixel_area_m2(transform)
    if px <= 0:
        return 1
    return max(1, int(np.ceil(float(min_area_ha) * 10000.0 / px)))


def labels_to_polygons(labels: np.ndarray, transform, aoi_geom=None) -> list:
    """Vectorize a label raster to shapely polygons (raster CRS), one per label."""
    from rasterio import features as rio_features
    from shapely.geometry import shape
    from shapely.ops import unary_union

    labels = np.asarray(labels)
    by_label: dict[int, list] = {}
    if labels.size and (labels > 0).any():
        for geom_dict, value in rio_features.shapes(labels, mask=labels > 0, transform=transform):
            by_label.setdefault(int(value), []).append(shape(geom_dict))
    polys = []
    for lab in sorted(by_label):
        geom = unary_union(by_label[lab]) if len(by_label[lab]) > 1 else by_label[lab][0]
        if geom is None or geom.is_empty:
            continue
        if aoi_geom is not None:
            geom = geom.intersection(aoi_geom)
        if geom.is_empty:
            continue
        if geom.geom_type == "MultiPolygon":
            polys.extend([g for g in geom.geoms if not g.is_empty])
        elif geom.geom_type == "Polygon":
            polys.append(geom)
        else:  # GeometryCollection etc.: keep polygonal parts
            for g in getattr(geom, "geoms", []):
                if g.geom_type == "Polygon" and not g.is_empty:
                    polys.append(g)
                elif g.geom_type == "MultiPolygon":
                    polys.extend([p for p in g.geoms if not p.is_empty])
    return polys


def _finalize_polygons_utm(polys_utm, aoi_geom_utm, min_area_ha: float, simplify_m: float = 5.0) -> list:
    """Clip to AOI (UTM), simplify 5 m preserve_topology, drop < min_area_ha."""
    out = []
    for geom in polys_utm:
        g = geom
        if aoi_geom_utm is not None:
            g = g.intersection(aoi_geom_utm)
        if g.is_empty:
            continue
        parts = [g] if g.geom_type == "Polygon" else (
            list(g.geoms) if g.geom_type == "MultiPolygon" else
            [p for p in getattr(g, "geoms", []) if p.geom_type in ("Polygon", "MultiPolygon")])
        for part in parts:
            sub = part.geoms if part.geom_type == "MultiPolygon" else [part]
            for p in sub:
                if p.is_empty:
                    continue
                s = p.simplify(float(simplify_m), preserve_topology=True) if simplify_m else p
                if s.is_empty:
                    continue
                cands = list(s.geoms) if s.geom_type == "MultiPolygon" else [s]
                for c in cands:
                    if c.geom_type == "Polygon" and float(c.area) >= float(min_area_ha) * 10000.0:
                        out.append(c)
    return out


def _canonical_rect_output(rect_output: str) -> str:
    mode = str(rect_output or RECT_OUTPUT_MODE).strip().lower()
    if mode not in _RECT_OUTPUT_MODES:
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"Unknown rect_output {rect_output!r}.",
                                f"Use one of {list(_RECT_OUTPUT_MODES)}.")
    return mode


def _iter_polygon_parts(geom):
    """Yield Polygon parts of a Polygon/MultiPolygon/GeometryCollection."""
    if geom is None or geom.is_empty:
        return
    if geom.geom_type == "Polygon":
        yield geom
    else:
        for part in getattr(geom, "geoms", []):
            yield from _iter_polygon_parts(part)


def _rectangularize_polygons(polys, *, mode: str = RECT_OUTPUT_MODE,
                             min_fill: float = RECT_MIN_FILL) -> list:
    """Replace each polygon part by a rectangle (see RECT_* constants).

    Per-part replacement: a disjoint label already arrives as separate
    polygons from :func:`labels_to_polygons`, and any MultiPolygon
    passed here is exploded part-by-part, so no union geometry is ever
    collapsed into a single rectangle. Polygons whose fill ratio
    (area / minimum-rotated-rectangle area) is below ``min_fill`` are
    kept unchanged.
    """
    from shapely.affinity import scale as shp_scale

    mode = _canonical_rect_output(mode)
    try:
        min_fill = float(min_fill)
    except Exception as exc:
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"Invalid rect_min_fill: {exc}") from exc
    if not (0.0 <= min_fill <= 1.0):
        raise CropBoundaryError(422, "ML_BAD_INPUT", "rect_min_fill must be between 0 and 1.")
    if mode == "none":
        return list(polys)
    out = []
    for geom in polys:
        for part in _iter_polygon_parts(geom):
            if part.is_empty or float(part.area) <= 0.0:
                continue
            mrr = part.minimum_rotated_rectangle
            if mrr.geom_type != "Polygon" or mrr.is_empty or float(mrr.area) <= 0.0:
                out.append(part)
                continue
            fill = float(part.area) / float(mrr.area)
            if fill < min_fill:
                out.append(part)
            elif mode == "mrr":
                out.append(mrr)
            else:  # "area-vector": same orientation/aspect, polygon's area
                s = float(np.sqrt(fill))
                out.append(shp_scale(mrr, xfact=s, yfact=s, origin=part.centroid))
    return out


def _apply_rect_output(polys, aoi_geom, min_area_ha: float, *, rect_output: str = RECT_OUTPUT_MODE,
                       rect_min_fill: float = RECT_MIN_FILL) -> list:
    """Rectangle-replace finalized polygons, then re-clip to the AOI.

    Rect replacement must run AFTER the clip+simplify finalize pass:
    rectangles derived from the already-clipped shape keep their
    orientation, and the second pass is clip-only (simplify 0) so it
    cannot distort a rectangle. Parcels touching the AOI boundary can
    still be clipped into non-rectangles by the re-clip; that is the
    documented exception to rectangular output.
    """
    if _canonical_rect_output(rect_output) == "none":
        return list(polys)
    rects = _rectangularize_polygons(polys, mode=rect_output, min_fill=rect_min_fill)
    return _finalize_polygons_utm(rects, aoi_geom, min_area_ha, simplify_m=0.0)


# ------------------------------------------------- anchor-guided simplify
def _ring_points(ring) -> list[tuple[float, float]]:
    pts = [(float(x), float(y)) for x, y in ring.coords]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    return pts


def _densify_ring_points(pts: list[tuple[float, float]],
                         max_segment_m: float = _ANCHOR_DENSIFY_M) -> list[tuple[float, float]]:
    """Densify a ring (no closing duplicate) with points every ~max_segment_m."""
    if len(pts) < 2:
        return list(pts)
    from shapely.geometry import LineString

    try:
        from shapely import segmentize
    except Exception:  # pragma: no cover - shapely < 2 fallback
        segmentize = None
    closed = LineString(list(pts) + [pts[0]])
    if segmentize is not None:
        dens = segmentize(closed, float(max_segment_m))
        return [(float(x), float(y)) for x, y in list(dens.coords)[:-1]]
    # Manual fallback: linearly interpolate each segment into equal parts.
    out: list[tuple[float, float]] = []
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        seg_len = float(np.hypot(x1 - x0, y1 - y0))
        out.append((x0, y0))
        parts = int(np.ceil(seg_len / float(max_segment_m))) if seg_len > 0 else 1
        for k in range(1, parts):
            t = k / parts
            out.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
    return out


def _grid_key(pt: tuple[float, float]) -> tuple[int, int]:
    return (int(round(pt[0] / _ANCHOR_GRID_M)), int(round(pt[1] / _ANCHOR_GRID_M)))


def _simplify_densified_ring(pts: list[tuple[float, float]], anchors: list[int],
                             tolerance_m: float) -> list[tuple[float, float]]:
    """RDP-simplify inter-anchor chains of a densified ring, anchors exact."""
    if len(pts) < 3 or not tolerance_m or float(tolerance_m) <= 0:
        return list(pts)
    from shapely.geometry import LineString

    tol = float(tolerance_m)
    if len(anchors) < 2:
        # No frequency transitions (isolated ring): simplify the closed
        # ring whole; callers fall back to the original if this degenerates.
        closed = LineString(list(pts) + [pts[0]])
        simp = closed.simplify(tol, preserve_topology=False)
        coords = [(float(x), float(y)) for x, y in simp.coords]
        if len(coords) >= 4 and coords[0] == coords[-1]:
            return coords[:-1]
        return list(pts)
    out: list[tuple[float, float]] = []
    n = len(pts)
    for idx, a in enumerate(anchors):
        b = anchors[(idx + 1) % len(anchors)]
        chain: list[tuple[float, float]] = []
        i = a
        while True:
            chain.append(pts[i])
            if i == b:
                break
            i = (i + 1) % n
        if len(chain) <= 2:
            seg = chain[:1]
        else:
            simp = LineString(chain).simplify(tol, preserve_topology=False)
            scoords = [(float(x), float(y)) for x, y in simp.coords]
            # Shapely keeps open-LineString endpoints; force them exact anyway.
            if scoords:
                scoords[0] = chain[0]
                scoords[-1] = chain[-1]
                seg = scoords[:-1]  # next anchor starts the next chain
            else:  # pragma: no cover
                seg = chain[:1]
        out.extend(seg)
    return out if len(out) >= 3 else list(pts)


def anchor_guided_simplify(polys_m, tolerance_m: float = ANCHOR_SIMPLIFY_TOLERANCE_M) -> list:
    """Anchor-guided simplification of polygons in (UTM) metres.

    DelAnyFlow section 2.5 / Fig. 6 / Supp. S4, adapted to vector rings:
    each ring is densified (vertices every ~2 m via ``shapely.segmentize``);
    a vertex-frequency map counts densified vertices across *all* rings
    (exteriors + interiors) keyed by coordinates rounded to a 1 m grid;
    a vertex whose previous or next densified neighbour has strictly
    lower frequency is a permanent anchor; RDP simplification
    (``tolerance_m``, ``preserve_topology=False``) runs only on the
    chains between anchors, with anchor endpoints kept exact.

    Shared-boundary consistency: a boundary shared by two neighbours
    appears as the same anchor chain (same coordinates, opposite
    direction) in both rings, and RDP simplification is symmetric in
    chain direction, so both polygons rebuild with identical shared
    geometry -- no gaps or overlaps are introduced between neighbours.
    (Raster-derived shared edges are short equal segments, so densified
    points coincide in both directions.)

    The paper's ``epsilon_scale=2`` over an auto tolerance is not stated
    as a formula; here the inter-anchor RDP tolerance is the explicit
    ``tolerance_m`` (default 5 m, matching the existing finalize
    simplification). Any polygon the simplification empties or makes
    invalid falls back to its original geometry.
    """
    polys = list(polys_m) if polys_m else []
    if not polys or not tolerance_m or float(tolerance_m) <= 0:
        return polys
    from shapely.geometry import Polygon

    parts: list = []
    for geom in polys:
        parts.extend(_iter_polygon_parts(geom))
    if not parts:
        return []
    densified: list[tuple[list, list]] = []  # (exterior pts, [hole pts])
    all_rings: list[list] = []
    for part in parts:
        ext = _densify_ring_points(_ring_points(part.exterior))
        holes = [_densify_ring_points(_ring_points(r)) for r in part.interiors]
        densified.append((ext, holes))
        all_rings.append(ext)
        all_rings.extend(holes)
    freq: dict[tuple[int, int], int] = {}
    for ring_pts in all_rings:
        for pt in ring_pts:
            key = _grid_key(pt)
            freq[key] = freq.get(key, 0) + 1

    def _anchors(ring_pts: list) -> list[int]:
        if len(ring_pts) < 3:
            return []
        fr = [freq.get(_grid_key(pt), 0) for pt in ring_pts]
        n = len(ring_pts)
        return [i for i in range(n)
                if fr[i - 1] < fr[i] or fr[(i + 1) % n] < fr[i]]

    out = []
    for part, (ext, holes) in zip(parts, densified):
        try:
            new_ext = _simplify_densified_ring(ext, _anchors(ext), tolerance_m)
            new_holes = []
            for hole_pts, orig_ring in zip(holes, part.interiors):
                simp_hole = _simplify_densified_ring(hole_pts, _anchors(hole_pts), tolerance_m)
                new_holes.append(simp_hole if len(set(simp_hole)) >= 3
                                 else _ring_points(orig_ring))
            if len(set(new_ext)) < 3:
                out.append(part)
                continue
            cand = Polygon(new_ext, new_holes)
            if cand.is_empty or not cand.is_valid or cand.geom_type != "Polygon" \
                    or float(cand.area) <= 0.0:
                out.append(part)
            else:
                out.append(cand)
        except Exception:
            out.append(part)
    return out


def polygons_from_boundary_core(prob: np.ndarray, transform, aoi_mask: np.ndarray,
                                threshold: float = 0.5, min_area_ha: float = 0.1,
                                aoi_geom=None, simplify_m: float = 5.0, *,
                                rect_output: str = RECT_OUTPUT_MODE,
                                rect_min_fill: float = RECT_MIN_FILL,
                                simplify_anchors: bool = True) -> list:
    """Pure prob->polygons core; returns polygons in the raster CRS (assumed metres).

    Rectangle replacement (``rect_output``/``rect_min_fill``) runs in
    the raster CRS, after clip+simplify finalize; assume metres.
    Anchor-guided simplification (``simplify_anchors``, default on)
    runs after finalize only when ``rect_output == "none"`` (the
    production path), with tolerance ``simplify_m``.
    """
    labels = segment_probability(prob, aoi_mask, threshold=threshold,
                                 min_area_px=_min_area_px(transform, min_area_ha))
    polys = labels_to_polygons(labels, transform, aoi_geom=aoi_geom)
    polys = _finalize_polygons_utm(polys, aoi_geom, min_area_ha, simplify_m=simplify_m)
    if simplify_anchors and _canonical_rect_output(rect_output) == "none" and simplify_m:
        polys = anchor_guided_simplify(polys, tolerance_m=float(simplify_m))
    return _apply_rect_output(polys, aoi_geom, min_area_ha,
                              rect_output=rect_output, rect_min_fill=rect_min_fill)


def _transform_geoms(geoms, src_crs, dst_crs) -> list:
    if src_crs is None or dst_crs is None or str(src_crs) == str(dst_crs):
        return list(geoms)
    from pyproj import Transformer
    from shapely.ops import transform as shp_transform

    tr = Transformer.from_crs(src_crs, dst_crs, always_xy=True)
    return [shp_transform(lambda x, y: tr.transform(x, y), g) for g in geoms]


def _utm_crs_for_lonlat(lon: float, lat: float) -> str:
    zone = int(np.floor((float(lon) + 180.0) / 6.0)) + 1
    zone = max(1, min(60, zone))
    return f"EPSG:{32600 + zone if lat >= 0 else 32700 + zone}"


def polygons_from_boundary(prob: np.ndarray, transform, crs_wgs84="EPSG:4326", aoi_geom_utm=None,
                           threshold: float = 0.5, min_area_ha: float = 0.1, *,
                           raster_crs=None, utm_crs=None,
                           rect_output: str = RECT_OUTPUT_MODE,
                           rect_min_fill: float = RECT_MIN_FILL,
                           simplify_anchors: bool = True) -> list:
    """Boundary prob + raster transform -> WGS84 polygons.

    ``aoi_geom_utm`` is the AOI in (metre) UTM coordinates; ``raster_crs``
    is the CRS of ``transform`` (defaults to ``crs_wgs84``); ``utm_crs``
    defaults to the UTM zone of the raster/AOI centroid.
    Anchor-guided simplification (``simplify_anchors``, default on)
    runs in UTM after finalize only when ``rect_output == "none"``.
    """
    from rasterio.features import rasterize

    src_crs = str(raster_crs) if raster_crs else str(crs_wgs84)
    prob = np.asarray(prob, dtype=np.float32)
    h, w = prob.shape
    if aoi_geom_utm is None:
        mask = np.ones((h, w), dtype=bool)
        aoi_src = None
    else:
        utm_for_centroid = utm_crs
        if utm_for_centroid is None:
            if src_crs.upper() in ("EPSG:4326", "WGS84", "CRS84"):
                cx, cy = transform * (w / 2.0, h / 2.0)
                utm_for_centroid = _utm_crs_for_lonlat(float(cx), float(cy))
            else:
                utm_for_centroid = src_crs
        aoi_src = _transform_geoms([aoi_geom_utm], utm_for_centroid, src_crs)[0]
        mask = rasterize([(aoi_src, 1)], out_shape=(h, w), transform=transform,
                         fill=0, dtype="uint8", all_touched=True).astype(bool)
    if src_crs.upper() in ("EPSG:4326", "WGS84", "CRS84"):
        lat0 = float(transform.f)
        px_area_m2 = (abs(float(transform.a)) * 111320.0 * float(np.cos(np.radians(lat0))))
        px_area_m2 *= abs(float(transform.e)) * 110540.0
        min_area_px = max(1, int(np.ceil(float(min_area_ha) * 10000.0 / max(px_area_m2, 1e-9))))
    else:
        min_area_px = _min_area_px(transform, min_area_ha)
    labels = segment_probability(prob, mask, threshold=threshold, min_area_px=min_area_px)
    polys_src = labels_to_polygons(labels, transform)
    if not polys_src:
        return []
    utm = utm_crs
    if utm is None:
        if src_crs.upper() in ("EPSG:4326", "WGS84", "CRS84"):
            c = polys_src[0].centroid
            utm = _utm_crs_for_lonlat(float(c.x), float(c.y))
        else:
            utm = src_crs
    polys_utm = _transform_geoms(polys_src, src_crs, utm)
    polys_utm = _finalize_polygons_utm(polys_utm, aoi_geom_utm, min_area_ha, simplify_m=5.0)
    if simplify_anchors and _canonical_rect_output(rect_output) == "none":
        polys_utm = anchor_guided_simplify(
            polys_utm, tolerance_m=ANCHOR_SIMPLIFY_TOLERANCE_M)
    polys_utm = _apply_rect_output(polys_utm, aoi_geom_utm, min_area_ha,
                                   rect_output=rect_output, rect_min_fill=rect_min_fill)
    return _transform_geoms(polys_utm, utm, str(crs_wgs84))


__all__ = [
    "RECT_MIN_FILL", "RECT_OUTPUT_MODE", "MORPH_MIN_REMAINING_FRACTION",
    "ANCHOR_SIMPLIFY_TOLERANCE_M", "absorb_small_regions", "morph_clean_labels",
    "segment_probability", "labels_to_polygons", "anchor_guided_simplify",
    "polygons_from_boundary_core", "polygons_from_boundary",
    "_pixel_area_m2", "_min_area_px", "_finalize_polygons_utm",
    "_canonical_rect_output", "_iter_polygon_parts", "_rectangularize_polygons",
    "_apply_rect_output", "_transform_geoms", "_utm_crs_for_lonlat", "_make_seeds",
]
