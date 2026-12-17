"""Small helpers shared by the picture layers (RGB, enhanced RGB, DEM)."""

from __future__ import annotations

import base64
import io

import numpy as np


def rgb_to_png_base64(rgb: np.ndarray, *, scale: int = 1) -> tuple[str, int, int]:
    """
    Encode an (rows, cols, 3) or (rows, cols, 4) uint8 array as a PNG.

    ``scale`` repeats every pixel ``scale`` times in each direction (nearest neighbour), so a 10 m
    satellite pixel stays a sharp square on screen instead of being blurred by the browser.
    Returns ``(base64 text, width, height)`` of the encoded image.
    """

    from PIL import Image

    array = np.asarray(rgb)
    if array.dtype != np.uint8:
        array = np.clip(array, 0, 255).astype(np.uint8)
    if array.ndim != 3 or array.shape[2] not in (3, 4):
        raise ValueError("rgb must have shape (rows, cols, 3 or 4)")
    image = Image.fromarray(array, mode="RGBA" if array.shape[2] == 4 else "RGB")
    if scale > 1:
        image = image.resize((image.width * scale, image.height * scale), Image.NEAREST)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return base64.b64encode(buffer.getvalue()).decode("ascii"), image.width, image.height
