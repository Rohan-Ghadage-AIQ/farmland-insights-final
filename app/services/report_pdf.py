"""Server-side 2-page PDF report for ML cluster results.

Consumes the dict returned by ``ml_crop_service.cluster_geojson`` /
``delineate_and_cluster`` (``{seasonWindow, membersUsed, modelKind,
clusters, predictions, geojson}``) plus the frontend-captured map PNG and
renders, with ReportLab Platypus on A4 portrait:

* Page 1 -- title/context, the full-width captured map image and the
  colour legend (crop swatches with farm counts and area). Legend rows are
  derived from each farm's OWN predicted crop when ``predictions`` are
  present (counts + ``cropColor`` swatch), otherwise from ``clusters``.
* Page 2 -- the clusters table plus every cluster spectral index in a
  transposed table (rows = index keys, columns = clusters).
* Optional following pages -- one per-index raster heatmap (supplied by
  the caller via ``heatmaps=``); absent/empty keeps the 2-page output.

This module is deliberately dependency-light: it never loads the ML bundle
and never calls Earth Engine. Malformed/absent map images are skipped with
a note in the PDF instead of failing the report.
"""
from __future__ import annotations

import base64
import binascii
import io
import math
from datetime import datetime, timezone
from typing import Any
from xml.sax.saxutils import escape as _xml_escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import (
    Image,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

_TITLE = "Farmland Insights \u2014 ML Crop Identification Report"
_MAX_MAP_BYTES = 8 * 1024 * 1024
_PNG_PREFIX = "data:image/png;base64,"
_FALLBACK_COLOR = "#8a968d"
_EM_DASH = "\u2014"

# Canonical index order for the transposed page-2 table; any extra keys
# found in the payload are appended sorted after these.
_INDEX_ORDER = [
    "NDVI_mean", "NDVI_peak", "EVI_mean", "EVI_peak",
    "NDMI_mean", "NDMI_peak", "NDRE_mean", "NDRE_peak",
    "SAVI_mean", "SAVI_peak", "GNDVI_mean", "GNDVI_peak",
    "VV_mean", "VV_peak", "VH_mean", "VH_peak",
    "VH_VV_mean", "VH_VV_peak", "RVI_mean", "RVI_peak",
]

# --------------------------------------------------------------------- styles
_S_TITLE = ParagraphStyle(
    "ReportTitle", fontName="Helvetica-Bold", fontSize=19, leading=23,
    textColor=colors.HexColor("#1d3557"), spaceAfter=4,
)
_S_SUBTITLE = ParagraphStyle(
    "ReportSubtitle", fontName="Helvetica", fontSize=10.5, leading=14,
    textColor=colors.HexColor("#333333"), spaceAfter=2,
)
_S_CONTEXT = ParagraphStyle(
    "ReportContext", fontName="Helvetica", fontSize=10, leading=13,
    textColor=colors.HexColor("#444444"), spaceAfter=8,
)
_S_H2 = ParagraphStyle(
    "ReportH2", fontName="Helvetica-Bold", fontSize=13, leading=16,
    textColor=colors.HexColor("#1d3557"), spaceBefore=6, spaceAfter=6,
)
_S_NOTE = ParagraphStyle(
    "ReportNote", fontName="Helvetica-Oblique", fontSize=8.5, leading=11,
    textColor=colors.HexColor("#555555"), spaceBefore=4, spaceAfter=6,
)
_S_FOOT = ParagraphStyle(
    "ReportFootnote", fontName="Helvetica", fontSize=8, leading=10.5,
    textColor=colors.HexColor("#555555"), spaceBefore=8,
)
_S_CELL = ParagraphStyle(
    "ReportCell", fontName="Helvetica", fontSize=9, leading=11.5,
)
_S_CELL_SMALL = ParagraphStyle(
    "ReportCellSmall", fontName="Helvetica", fontSize=8, leading=10,
)
_S_CELL_BOLD = ParagraphStyle(
    "ReportCellBold", fontName="Helvetica-Bold", fontSize=9, leading=11.5,
)
_S_HDR = ParagraphStyle(
    "ReportHeader", fontName="Helvetica-Bold", fontSize=9, leading=11,
    textColor=colors.white,
)
_S_HDR_SMALL = ParagraphStyle(
    "ReportHeaderSmall", fontName="Helvetica-Bold", fontSize=7.5, leading=9.5,
    textColor=colors.white, alignment=1,  # centred
)

_HEADER_BG = colors.HexColor("#1d3557")
_GRID = colors.HexColor("#b9c4d0")


def _esc(value: Any) -> str:
    """XML-escape a value for safe inclusion in a ReportLab Paragraph."""
    return _xml_escape("" if value is None else str(value))


def _p(text: Any, style: ParagraphStyle = _S_CELL) -> Paragraph:
    return Paragraph(_esc(text), style)


def _as_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _as_int(value: Any) -> int | None:
    num = _as_float(value)
    return int(num) if num is not None else None


def _fmt_pct(value: Any) -> str:
    """Fraction (0..1) -> '90.0%'; values > 1 are taken as already-percent."""
    num = _as_float(value)
    if num is None:
        return _EM_DASH
    pct = num * 100.0 if abs(num) <= 1.0 else num
    return f"{pct:.1f}%"


def _fmt_ha(value: Any) -> str:
    num = _as_float(value)
    if num is None:
        return _EM_DASH
    return f"{num:,.1f}"


def _fmt_index(value: Any) -> str:
    """2-3 decimals: 3 when needed, trailing zeros trimmed to >= 2 decimals."""
    num = _as_float(value)
    if num is None:
        return _EM_DASH
    text = f"{num:.3f}"
    if "." in text:
        text = text.rstrip("0")
        if text.endswith("."):
            text += "00"
        elif len(text.rsplit(".", 1)[1]) < 2:
            text += "0"
    return text


def _hex_color(value: Any) -> colors.Color | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text.startswith("#"):
        return None
    try:
        return colors.HexColor(text)
    except Exception:
        return None


def _dict_list(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, dict)]


# --------------------------------------------------------------- map image
def _decode_map_image(map_image_b64: Any) -> tuple[bytes | None, str | None]:
    """Decode a canvas PNG data URL (or raw base64) -> (bytes, None) or (None, note)."""
    if map_image_b64 is None:
        return None, "Map image not provided."
    if not isinstance(map_image_b64, str):
        return None, "Map image ignored (not a string)."
    text = map_image_b64.strip()
    if not text:
        return None, "Map image not provided."
    if text.lower().startswith("data:"):
        if text[: len(_PNG_PREFIX)].lower() == _PNG_PREFIX:
            text = text[len(_PNG_PREFIX):]
        else:
            return None, "Map image ignored (expected a PNG data URL)."
    payload = "".join(text.split())  # drop whitespace/newlines
    # Reject oversized payloads before decoding (~8 MB decoded cap).
    if len(payload) > (_MAX_MAP_BYTES * 4 // 3) + 8:
        return None, "Map image ignored (exceeds the 8 MB limit)."
    payload += "=" * (-len(payload) % 4)  # tolerate missing padding
    try:
        raw = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError):
        return None, "Map image ignored (invalid base64 data)."
    if not raw:
        return None, "Map image ignored (empty image data)."
    if len(raw) > _MAX_MAP_BYTES:
        return None, "Map image ignored (exceeds the 8 MB limit)."
    if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return None, "Map image ignored (data is not a PNG image)."
    return raw, None


def _map_flowable(raw: bytes, avail_width: float, max_height: float) -> Image | None:
    """Full-width image preserving aspect ratio, capped in height.

    The bytes are fully decoded with Pillow first: ReportLab defers pixel
    decoding until draw time, so a header-valid but corrupt PNG would
    otherwise raise mid-build instead of being skipped with a note here.
    """
    try:
        from PIL import Image as PILImage

        with PILImage.open(io.BytesIO(raw)) as pil:
            pil.load()
            iw, ih = (float(pil.size[0]), float(pil.size[1]))
        if iw <= 0 or ih <= 0:
            return None
        img = Image(io.BytesIO(raw))
        width = min(avail_width, max_height * iw / ih)
        img.drawWidth = width
        img.drawHeight = width * ih / iw
        img.hAlign = "CENTER"
        return img
    except Exception:
        return None


# ------------------------------------------------------------------- legend
def _geojson_areas_ha(result: dict[str, Any]) -> dict[str, float]:
    """Approximate per-farm area (ha) from result geojson polygons (EPSG:4326).

    Uses degree->metre factors at each polygon's centroid latitude. Any
    feature that fails to parse is simply absent from the result.
    """
    areas: dict[str, float] = {}
    geojson = result.get("geojson")
    features = geojson.get("features") if isinstance(geojson, dict) else None
    if not isinstance(features, list):
        return areas
    try:
        from shapely.geometry import shape
    except Exception:
        return areas
    for feat in features:
        if not isinstance(feat, dict):
            continue
        props = feat.get("properties") or {}
        fid = props.get("field_id")
        geom = feat.get("geometry")
        if fid is None or not isinstance(geom, dict):
            continue
        try:
            poly = shape(geom)
            if poly.is_empty or not poly.area:
                continue
            lat = float(poly.centroid.y)
            m_per_deg_lat = 111320.0
            m_per_deg_lon = 111320.0 * math.cos(math.radians(lat))
            areas[str(fid)] = float(poly.area) * m_per_deg_lat * m_per_deg_lon / 10000.0
        except Exception:
            continue
    return areas


def _legend_rows(
    result: dict[str, Any],
    clusters: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], bool]:
    """Legend rows [{crop, color, farms, areaHa|None}] by farms desc, "Other" last.

    Primarily per the farm's OWN predicted crop (``predictions`` present);
    area per farm comes from the result geojson when available, else the
    mean farm size of the farm's cluster (``areaHa/farms``), else unknown.
    Without predictions, rows aggregate ``clusters`` by crop (exact areas).
    Returns (rows, area_estimated) where the flag marks cluster-mean areas.
    """
    predictions = _dict_list(result.get("predictions"))
    if predictions:
        geo_areas = _geojson_areas_ha(result)
        cluster_by_id = {
            str(c.get("id")): c for c in clusters if c.get("id") is not None
        }
        groups: dict[str, dict[str, Any]] = {}
        estimated = False
        for pred in predictions:
            crop = str(pred.get("predicted") or "Unknown")
            group = groups.setdefault(
                crop, {"crop": crop, "color": None, "farms": 0, "areaHa": 0.0, "areaKnown": True}
            )
            group["farms"] += 1
            if group["color"] is None and _hex_color(pred.get("cropColor")) is not None:
                group["color"] = str(pred.get("cropColor"))
            fid = str(pred.get("field_id")) if pred.get("field_id") is not None else None
            farm_area = geo_areas.get(fid) if fid is not None else None
            if farm_area is None:
                cluster = cluster_by_id.get(str(pred.get("cluster")))
                c_area = _as_float(cluster.get("areaHa")) if cluster else None
                c_farms = _as_int(cluster.get("farms")) if cluster else None
                if cluster is not None and c_area is not None and c_farms:
                    farm_area = c_area / c_farms
                    estimated = True
            if farm_area is None:
                group["areaKnown"] = False
            else:
                group["areaHa"] += float(farm_area)
        rows = [
            {
                "crop": g["crop"],
                "color": g["color"] or _FALLBACK_COLOR,
                "farms": g["farms"],
                "areaHa": g["areaHa"] if g["areaKnown"] else None,
            }
            for g in groups.values()
        ]
        rows.sort(key=lambda r: (r["crop"] == "Other", -r["farms"], r["crop"]))
        return rows, estimated

    groups = {}
    for cluster in clusters:
        crop = str(cluster.get("crop") or "Unknown")
        group = groups.setdefault(
            crop, {"crop": crop, "color": None, "farms": 0, "areaHa": 0.0, "areaKnown": True}
        )
        farms = _as_int(cluster.get("farms"))
        group["farms"] += farms or 0
        area = _as_float(cluster.get("areaHa"))
        if area is None:
            group["areaKnown"] = False
        else:
            group["areaHa"] += area
        if group["color"] is None and _hex_color(cluster.get("color")) is not None:
            group["color"] = str(cluster.get("color"))
    rows = [
        {
            "crop": g["crop"],
            "color": g["color"] or _FALLBACK_COLOR,
            "farms": g["farms"],
            "areaHa": g["areaHa"] if g["areaKnown"] else None,
        }
        for g in groups.values()
    ]
    rows.sort(key=lambda r: (r["crop"] == "Other", -r["farms"], r["crop"]))
    return rows, False


def _legend_table(rows: list[dict[str, Any]], avail_width: float) -> Table:
    data: list[list[Any]] = [
        [_p("Crop", _S_HDR), _p("Colour", _S_HDR), _p("Farms", _S_HDR), _p("Area (ha)", _S_HDR)]
    ]
    commands: list[Any] = [
        ("BACKGROUND", (0, 0), (-1, 0), _HEADER_BG),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 9),
        ("ALIGN", (2, 0), (-1, -1), "RIGHT"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("GRID", (0, 0), (-1, -1), 0.5, _GRID),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]
    for idx, row in enumerate(rows, start=1):
        data.append([
            _p(row["crop"]),
            "",  # swatch cell: filled via BACKGROUND below
            _p(f"{row['farms']:,}"),
            _p(_fmt_ha(row["areaHa"])),
        ])
        swatch = _hex_color(row["color"]) or colors.HexColor(_FALLBACK_COLOR)
        commands.append(("BACKGROUND", (1, idx), (1, idx), swatch))
    if not rows:
        data.append([_p("No crops identified.", _S_CELL), "", _p(_EM_DASH), _p(_EM_DASH)])
    col_widths = [avail_width * 0.42, avail_width * 0.16, avail_width * 0.18, avail_width * 0.24]
    table = Table(data, colWidths=col_widths, repeatRows=1)
    table.setStyle(TableStyle(commands))
    return table


def _clusters_table(clusters: list[dict[str, Any]], avail_width: float) -> Table:
    header = [_p(t, _S_HDR) for t in
              ("Cluster", "Crop", "Farms", "Area (ha)", "Agreement", "Mean confidence")]
    data: list[list[Any]] = [header]
    commands: list[Any] = [
        ("BACKGROUND", (0, 0), (-1, 0), _HEADER_BG),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("GRID", (0, 0), (-1, -1), 0.5, _GRID),
        ("ALIGN", (2, 1), (-1, -1), "RIGHT"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
    ]
    for idx, cluster in enumerate(clusters, start=1):
        data.append([
            _p(cluster.get("id") or _EM_DASH, _S_CELL_BOLD),
            _p(cluster.get("crop") or _EM_DASH),
            _p(f"{_as_int(cluster.get('farms')) or 0:,}"),
            _p(_fmt_ha(cluster.get("areaHa"))),
            _p(_fmt_pct(cluster.get("agreementShare"))),
            _p(_fmt_pct(cluster.get("meanConfidence"))),
        ])
        swatch = _hex_color(cluster.get("color"))
        if swatch is not None:
            commands.append(("BACKGROUND", (0, idx), (0, idx), swatch))
    if not clusters:
        data.append([_p(_EM_DASH), _p("No clusters."), _p(_EM_DASH),
                     _p(_EM_DASH), _p(_EM_DASH), _p(_EM_DASH)])
    col_widths = [avail_width * f for f in (0.11, 0.24, 0.12, 0.16, 0.17, 0.20)]
    table = Table(data, colWidths=col_widths, repeatRows=1)
    table.setStyle(TableStyle(commands))
    return table


def _indices_table(clusters: list[dict[str, Any]], avail_width: float) -> Table:
    # Every indices key present across clusters, canonical order first.
    present: set[str] = set()
    for cluster in clusters:
        indices = cluster.get("indices")
        if isinstance(indices, dict):
            present.update(str(k) for k in indices.keys())
    keys = [k for k in _INDEX_ORDER if k in present]
    keys += sorted(present.difference(_INDEX_ORDER))

    header: list[Any] = [_p("Index", _S_HDR_SMALL)]
    for cluster in clusters:
        label = str(cluster.get("id") or "?")
        crop = str(cluster.get("crop") or "")
        text = f"{_esc(label)}<br/>{_esc(crop)}" if crop else _esc(label)
        header.append(Paragraph(text, _S_HDR_SMALL))
    data: list[list[Any]] = [header]
    for key in keys:
        row: list[Any] = [_p(key, _S_CELL_SMALL)]
        for cluster in clusters:
            indices = cluster.get("indices") if isinstance(cluster.get("indices"), dict) else {}
            row.append(_fmt_index(indices.get(key)))
        data.append(row)
    if not keys:
        data.append([_p("No spectral indices available.", _S_CELL_SMALL)]
                    + [_EM_DASH] * len(clusters))

    n_clusters = max(1, len(clusters))
    first_w = min(avail_width * 0.20, 118.0)
    other_w = (avail_width - first_w) / n_clusters
    col_widths = [first_w] + [other_w] * n_clusters
    table = Table(data, colWidths=col_widths, repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _HEADER_BG),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("GRID", (0, 0), (-1, -1), 0.4, _GRID),
        ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
        ("FONTSIZE", (0, 1), (-1, -1), 7.5),
        ("ALIGN", (1, 1), (-1, -1), "RIGHT"),
        ("LEFTPADDING", (0, 0), (-1, -1), 2.5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 2.5),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f2f5f8")]),
    ]))
    return table


def _footer(canvas, doc) -> None:  # noqa: ANN001 - reportlab canvas/doc types
    canvas.saveState()
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(colors.HexColor("#777777"))
    canvas.drawCentredString(
        doc.pagesize[0] / 2.0, 20,
        f"Farmland Insights - ML Crop Identification Report - page {doc.page}",
    )
    canvas.restoreState()


# ---------------------------------------------------------------------- main
def _heatmap_png_bytes(value: Any) -> bytes | None:
    """Heatmap ``png`` entry (bytes, or a PNG data-URL/raw-base64 string)."""
    if isinstance(value, (bytes, bytearray, memoryview)):
        raw = bytes(value)
        return raw if raw.startswith(b"\x89PNG\r\n\x1a\n") else None
    if isinstance(value, str):
        raw, _note = _decode_map_image(value)
        return raw
    return None


def _fmt_stat(value: Any) -> str:
    num = _as_float(value)
    return f"{num:.3f}" if num is not None else _EM_DASH


def build_report_pdf(
    result: dict,
    map_image_b64: str | None,
    *,
    generated_at: str | None = None,
    heatmaps: list[dict] | None = None,
) -> bytes:
    """Render the A4 PDF report for a cluster-geojson result dict.

    ``result`` is the /ml/cluster-geojson (or /ml/delineate-identify)
    response body; ``map_image_b64`` is the frontend-captured map PNG as a
    data URL (``data:image/png;base64,...``) or raw base64, and may be
    None/invalid -- the image is then skipped with a note. ``generated_at``
    overrides the printed generation date (defaults to today, UTC).
    ``heatmaps`` (optional, from ``index_heatmaps.heatmap_pngs``) appends
    one page per entry after the clusters/indices tables; with
    None/empty the output is exactly the original 2-page report.
    Returns the PDF bytes. Never loads the ML model or calls GEE.
    """
    if not isinstance(result, dict):
        result = {}
    clusters = _dict_list(result.get("clusters"))
    # "Other" (residual rare-crop bucket from training) always lists last,
    # whatever its farm count -- same rule as ml_crop_service._other_last_key.
    clusters.sort(key=lambda c: (str(c.get("crop")) == "Other",
                                 -(_as_int(c.get("farms")) or 0),
                                 str(c.get("crop") or "")))
    predictions = _dict_list(result.get("predictions"))

    season = result.get("seasonWindow") if isinstance(result.get("seasonWindow"), dict) else {}
    season_text = ""
    if season.get("start") or season.get("end"):
        season_text = f"Season window: {season.get('start') or '?'} to {season.get('end') or '?'}"
        if season.get("periods"):
            season_text += f" ({season.get('periods')} periods)"
    generated = str(generated_at).strip() if generated_at else ""
    if not generated:
        generated = datetime.now(timezone.utc).strftime("%d %B %Y")
    subtitle_parts = [p for p in (season_text, f"Generated {generated}") if p]

    total_farms = len(predictions) if predictions else sum(
        _as_int(c.get("farms")) or 0 for c in clusters
    )
    total_area = sum(_as_float(c.get("areaHa")) or 0.0 for c in clusters)
    n_crops = len({str(p.get("predicted")) for p in predictions if p.get("predicted")}) \
        if predictions else len({str(c.get("crop")) for c in clusters if c.get("crop")})
    members = result.get("membersUsed")
    members_text = ", ".join(str(m) for m in members) if isinstance(members, list) and members else ""
    context_parts = [
        f"Farms identified: {total_farms:,}",
        f"Total area: {total_area:,.1f} ha",
        f"Clusters: {len(clusters)}",
        f"Crops: {n_crops}",
    ]
    context = " \u00b7 ".join(context_parts)
    if result.get("modelKind") or members_text:
        model_parts = []
        if result.get("modelKind"):
            model_parts.append(f"Model: {result.get('modelKind')}")
        if members_text:
            model_parts.append(f"Members used: {members_text}")
        context += " \u00b7 " + " \u00b7 ".join(model_parts)

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=36, rightMargin=36, topMargin=36, bottomMargin=40,
        title=_TITLE,
        author="Farmland Insights",
    )
    avail_width = A4[0] - doc.leftMargin - doc.rightMargin

    story: list[Any] = [
        Paragraph(_esc(_TITLE), _S_TITLE),
        Paragraph(_esc(" \u00b7 ".join(subtitle_parts)), _S_SUBTITLE),
        Paragraph(_esc(context), _S_CONTEXT),
    ]

    raw_map, skip_note = _decode_map_image(map_image_b64)
    map_flowable = _map_flowable(raw_map, avail_width, 330.0) if raw_map else None
    if map_flowable is not None:
        story.append(map_flowable)
    else:
        story.append(Paragraph(
            _esc(skip_note or "Map image ignored (could not be decoded)."), _S_NOTE))
    story.append(Spacer(1, 8))

    rows, area_estimated = _legend_rows(result, clusters)
    story.append(Paragraph("Colour legend (by predicted crop)", _S_H2))
    story.append(_legend_table(rows, avail_width))
    if area_estimated:
        story.append(Paragraph(
            "Area by predicted crop is estimated from the mean farm size of "
            "each farm's cluster (per-farm areas unavailable).",
            _S_NOTE,
        ))

    story.append(PageBreak())
    story.append(Paragraph("Clusters", _S_H2))
    story.append(_clusters_table(clusters, avail_width))
    story.append(Spacer(1, 10))
    story.append(Paragraph("Spectral indices by cluster (medians over season)", _S_H2))
    story.append(_indices_table(clusters, avail_width))
    story.append(Paragraph(
        "Indices are per-cluster medians of per-farm season mean/peak values "
        "from Sentinel-1 + Sentinel-2 signatures (mean/peak over the season "
        "window per farm, median across the cluster's farms). Method: hybrid "
        "ensemble, one cluster per identified crop. 'Other' is the training-time "
        "bucket for rare crops (<30 labelled fields each) and is always listed last.",
        _S_FOOT,
    ))

    # Optional per-index raster heatmap pages (one per entry). Entries
    # without a decodable PNG are skipped, so a fully-invalid list still
    # leaves the original 2-page output untouched (no trailing blank page).
    heatmap_entries: list[tuple[str, bytes, dict[str, Any]]] = []
    for entry in heatmaps or []:
        if not isinstance(entry, dict):
            continue
        raw_png = _heatmap_png_bytes(entry.get("png"))
        if raw_png:
            heatmap_entries.append((str(entry.get("index") or "Unknown"), raw_png, entry))
    if heatmap_entries:
        frame_h = float(getattr(doc, "height", 0) or 0)
        max_height = frame_h * 0.62 if frame_h > 0 else A4[1] * 0.62
        for hm_index, raw_png, entry in heatmap_entries:
            story.append(PageBreak())
            story.append(Paragraph(
                _esc(f"Heatmap {_EM_DASH} {hm_index} (season median)"), _S_H2))
            stats_text = (
                f"Min {_fmt_stat(entry.get('vmin'))} \u00b7 "
                f"Max {_fmt_stat(entry.get('vmax'))} \u00b7 "
                f"Mean {_fmt_stat(entry.get('mean'))}"
            )
            story.append(Paragraph(_esc(stats_text), _S_CONTEXT))
            heatmap_flowable = _map_flowable(raw_png, avail_width, max_height)
            if heatmap_flowable is not None:
                story.append(heatmap_flowable)
            else:
                story.append(Paragraph(
                    _esc("Heatmap image could not be displayed."), _S_NOTE))
            story.append(_p(
                "Raster heatmap from Sentinel-1/2 seasonal median over the "
                "uploaded polygon; borders = farm polygons.", _S_FOOT))

    doc.build(story, onFirstPage=_footer, onLaterPages=_footer)
    return buf.getvalue()
