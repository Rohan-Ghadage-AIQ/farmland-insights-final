"""Slim tests for the deprecated ``app.services.model_delineation`` shim.

The shim must re-export the ``app.services.crop_boundary`` package:
public names resolve to the identical objects (alias identity for
``delineate_geojson_model``), underscore helpers used by older tests
resolve, and key constants match. Behavioural tests live in
``tests/test_crop_boundary.py``.
"""
from __future__ import annotations

import pytest

from app.services import crop_boundary as cb
from app.services import model_delineation as md
from app.services.crop_boundary import delineate as cb_delineate
from app.services.crop_boundary import imagery as cb_imagery
from app.services.crop_boundary import inference as cb_inference
from app.services.crop_boundary import model as cb_model
from app.services.crop_boundary import polygonize as cb_polygonize


def test_shim_public_api_identity() -> None:
    # delineate_geojson_model is the same function object everywhere.
    assert md.delineate_geojson_model is cb.delineate_geojson_model
    assert md.delineate_geojson_model is cb.delineate_geojson
    assert md.delineate_geojson is cb.delineate_geojson
    # Core pipeline pieces are the identical objects.
    assert md.boundary_probability is cb.boundary_probability
    assert md.segment_probability is cb.segment_probability
    assert md.polygons_from_boundary is cb.polygons_from_boundary
    assert md.polygons_from_boundary_core is cb.polygons_from_boundary_core
    assert md.labels_to_polygons is cb.labels_to_polygons
    assert md.absorb_small_regions is cb.absorb_small_regions
    assert md.download_rgb is cb.download_rgb
    assert md.load_model is cb.load_model
    assert md.SegUNet is cb.SegUNet
    assert md.CropBoundaryError is cb.CropBoundaryError
    assert md.morph_clean_labels is cb.morph_clean_labels
    assert md.anchor_guided_simplify is cb.anchor_guided_simplify


def test_shim_underscore_helpers_resolve() -> None:
    assert md._load_model is cb_model._load_model
    assert md._tile_starts is cb_inference._tile_starts
    assert md._aligned_first_start is cb_inference._aligned_first_start
    assert md._normalize_bands is cb_inference._normalize_bands
    assert md._parse_aoi is cb_imagery._parse_aoi
    assert md._upscale_bands is cb_imagery._upscale_bands
    assert md._scale_transform is cb_imagery._scale_transform
    assert md._transform_geoms is cb_polygonize._transform_geoms
    assert md._rectangularize_polygons is cb_polygonize._rectangularize_polygons
    assert md._finalize_polygons_utm is cb_polygonize._finalize_polygons_utm
    assert md._min_area_px is cb_polygonize._min_area_px
    assert md._pixel_area_m2 is cb_polygonize._pixel_area_m2
    assert md._delineation_window is cb_delineate._delineation_window
    assert md._dry_window is cb_delineate._dry_window
    assert md._canonical_combine is cb_delineate._canonical_combine
    assert md._combine_probability_maps is cb_delineate._combine_probability_maps


def test_shim_constants_equal() -> None:
    assert md.RECT_OUTPUT_MODE == cb.RECT_OUTPUT_MODE == "none"
    assert md.RECT_MIN_FILL == cb.RECT_MIN_FILL == 0.0
    assert md.TILE == cb.TILE == 256
    assert md.TILE_OVERLAP == cb.TILE_OVERLAP == 64
    assert md.DEFAULT_NORM == cb.DEFAULT_NORM == "zscore"
    assert md.DEFAULT_THRESHOLD == cb.DEFAULT_THRESHOLD == 0.4
    assert md.DELINEATION_COMBINE == cb.DELINEATION_COMBINE == "mean"
    assert md.DRY_WINDOW_START_DAYS_BEFORE_END == cb.DRY_WINDOW_START_DAYS_BEFORE_END == 30
    assert md.DEFAULT_BANDS == cb.DEFAULT_BANDS == ("B4", "B3", "B2")
    assert md.DEFAULT_UPSCALE_FACTOR == pytest.approx(cb.DEFAULT_UPSCALE_FACTOR)
    assert md.DEFAULT_UPSCALE_FACTOR == pytest.approx(10.0 / 3.0)
    assert md.DEFAULT_SEASON_START == cb.DEFAULT_SEASON_START
    assert md.DEFAULT_SEASON_END == cb.DEFAULT_SEASON_END
    assert md.PEAK_WINDOW_START_DAYS_BEFORE_END == cb.PEAK_WINDOW_START_DAYS_BEFORE_END
    assert md.PEAK_WINDOW_END_DAYS_BEFORE_END == cb.PEAK_WINDOW_END_DAYS_BEFORE_END
    assert md.MAX_AOI_HA == cb.MAX_AOI_HA
    assert md.BOUNDARY_MODEL_PATH == cb.BOUNDARY_MODEL_PATH
    assert md.NORM_ALIASES == cb.NORM_ALIASES
