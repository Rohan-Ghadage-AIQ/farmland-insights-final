"""Boundary U-Net definition and lazy checkpoint loading.

Moved verbatim from the former ``app/services/model_delineation.py``:
a 5-level U-Net (base 16) with SE-gated bottlenecks and per-scale
1-channel heads. Only the full-resolution ``preds[5]`` head is used by
:mod:`app.services.crop_boundary.inference`; the ``queries.*`` heads are
unused. Parameter names match ``best_model.pth`` (strict load).

Model-swap seam: replace ``SegUNet`` here (same ``forward`` contract:
``(1,3,H,W)`` tensor -> ``(1,1,H,W)`` logits) or point
``ML_BOUNDARY_MODEL_PATH`` / ``BOUNDARY_MODEL_PATH`` at another checkpoint
with the same state-dict layout.
"""
from __future__ import annotations

import os
import threading
from pathlib import Path

from .errors import CropBoundaryError, ML_DIR

# --------------------------------------------------------------------- model
try:
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
except Exception:  # torch is a declared dep; keep import-time boot safe
    torch = None  # type: ignore[assignment]
    nn = None  # type: ignore[assignment]
    F = None  # type: ignore[assignment]

BOUNDARY_MODEL_PATH = ML_DIR / "best_model.pth"

if nn is not None:

    class DoubleConv(nn.Module):
        def __init__(self, in_c, out_c):
            super().__init__()
            self.net = nn.Sequential(
                nn.Conv2d(in_c, out_c, 3, padding=1, bias=False),
                nn.BatchNorm2d(out_c),
                nn.ReLU(inplace=True),
                nn.Conv2d(out_c, out_c, 3, padding=1, bias=False),
                nn.BatchNorm2d(out_c),
                nn.ReLU(inplace=True),
            )

        def forward(self, x):
            return self.net(x)

    class SEGate(nn.Module):
        """Squeeze-excite: GAP -> 1x1 c->c//8 -> ReLU -> 1x1 c//8->c -> sigmoid -> scale."""

        def __init__(self, c):
            super().__init__()
            self.net = nn.Sequential(
                nn.Conv2d(c, c // 8, 1),
                nn.ReLU(inplace=True),
                nn.Conv2d(c // 8, c, 1),
            )

        def forward(self, x):
            g = torch.sigmoid(self.net(F.adaptive_avg_pool2d(x, 1)))
            return x * g

    class DownBlock(nn.Module):
        def __init__(self, in_c, out_c):
            super().__init__()
            self.down = nn.Sequential(
                nn.Conv2d(in_c, in_c, 2, stride=2, bias=False),
                nn.BatchNorm2d(in_c),
                nn.ReLU(inplace=True),
            )
            self.conv = nn.ModuleList([DoubleConv(in_c, out_c), SEGate(out_c)])

        def forward(self, x):
            return self.conv[1](self.conv[0](self.down(x)))

    class UpBlock(nn.Module):
        def __init__(self, in_c, out_c, skip_c):
            super().__init__()
            self.up = nn.Sequential(
                nn.ConvTranspose2d(in_c, out_c, 2, stride=2, bias=False),
                nn.BatchNorm2d(out_c),
                nn.ReLU(inplace=True),
            )
            self.conv = nn.ModuleList([DoubleConv(out_c + skip_c, out_c), SEGate(out_c)])

        def forward(self, x, skip):
            x = self.up(x)
            x = torch.cat([x, skip], dim=1)
            return self.conv[1](self.conv[0](x))

    class SegUNet(nn.Module):
        """Reconstruction of best_model.pth; parameter names match the checkpoint."""

        def __init__(self):
            super().__init__()
            self.init = nn.Conv2d(3, 16, 1)
            ch = [16, 32, 64, 128, 256, 512]
            self.downs = nn.ModuleList([DownBlock(ch[i], ch[i + 1]) for i in range(5)])
            self.ups = nn.ModuleList([UpBlock(ch[5 - i], ch[4 - i], ch[4 - i]) for i in range(5)])
            self.preds = nn.ModuleList([nn.Conv2d(c, 1, 1) for c in [512, 256, 128, 64, 32, 16]])
            self.queries = nn.ModuleList([nn.Conv2d(c, 1, 1) for c in [512, 256, 128, 64, 32, 16]])

        def encode_decode(self, x):
            stem = self.init(x)
            pool = [stem]
            y = stem
            for d in self.downs:
                y = d(y)
                pool.append(y)
            feats = [y]
            for i, u in enumerate(self.ups):
                y = u(y, pool[-2 - i])
                feats.append(y)
            return feats

        def forward(self, x):
            feats = self.encode_decode(x)
            return self.preds[5](feats[-1])

else:  # pragma: no cover
    SegUNet = None  # type: ignore[assignment]
    DoubleConv = None  # type: ignore[assignment]
    SEGate = None  # type: ignore[assignment]
    DownBlock = None  # type: ignore[assignment]
    UpBlock = None  # type: ignore[assignment]

_model = None
_model_lock = threading.Lock()


def load_model(path=None):
    """Lazy singleton load of best_model.pth (strict). Missing -> 503.

    Checkpoint resolution: explicit ``path`` argument, else env
    ``ML_BOUNDARY_MODEL_PATH``, else env ``BOUNDARY_MODEL_PATH`` (legacy),
    else ``BOUNDARY_MODEL_PATH`` (``ML_DIR / "best_model.pth"``). Once a
    model is cached it is returned as-is (the singleton wins over later
    path arguments, matching the former ``_load_model`` behaviour).
    """
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is not None:
            return _model
        if torch is None or SegUNet is None:
            raise CropBoundaryError(503, "ML_MODEL_UNAVAILABLE",
                                    "The boundary model could not be loaded (torch unavailable).",
                                    "Install deps (uv sync).")
        if path is None:
            path = os.environ.get("ML_BOUNDARY_MODEL_PATH") or os.environ.get("BOUNDARY_MODEL_PATH") \
                or BOUNDARY_MODEL_PATH
        path = Path(path)
        if not path.exists():
            raise CropBoundaryError(503, "ML_MODEL_UNAVAILABLE",
                                    "The boundary model file is missing on this server.",
                                    f"Expected {path}.")
        try:
            ckpt = torch.load(path, map_location="cpu", weights_only=True)
            state = ckpt["model_state_dict"] if isinstance(ckpt, dict) and "model_state_dict" in ckpt else ckpt
            model = SegUNet()
            model.load_state_dict(state, strict=True)
        except CropBoundaryError:
            raise
        except Exception as exc:
            raise CropBoundaryError(503, "ML_MODEL_UNAVAILABLE",
                                    "The boundary model could not be loaded on this server.",
                                    f"{type(exc).__name__}: {exc}") from exc
        model.eval()
        _model = model
        return _model


def _load_model(path=None):
    """Back-compat alias for :func:`load_model` (former module-level name)."""
    return load_model(path)


__all__ = [
    "BOUNDARY_MODEL_PATH", "ML_DIR", "SegUNet", "DoubleConv", "SEGate",
    "DownBlock", "UpBlock", "load_model", "_load_model",
]
