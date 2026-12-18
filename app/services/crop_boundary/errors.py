"""Error type for the crop-boundary package.

``CropBoundaryError`` is ``ml_crop_service.MlCropError`` when that module is
importable (the normal case inside Farmland Insights, so the endpoint layer
keeps mapping the same status/code/detail contract), otherwise a standalone
fallback class with the identical signature and attributes.
"""
from __future__ import annotations

from pathlib import Path

try:  # ml_crop_service does not import this package at top level (no cycle)
    from app.services.ml_crop_service import ML_DIR, MlCropError
except Exception:  # pragma: no cover - import fallback for direct module use
    # app/services/crop_boundary/errors.py -> parents[2] is app/
    ML_DIR = Path(__file__).resolve().parents[2] / "ml_data"

    class MlCropError(Exception):  # type: ignore[no-redef]
        def __init__(self, status_code, code, message, detail=None):
            super().__init__(message)
            self.status_code, self.code = status_code, code
            self.message, self.detail = message, detail


CropBoundaryError = MlCropError

__all__ = ["CropBoundaryError", "MlCropError", "ML_DIR"]
