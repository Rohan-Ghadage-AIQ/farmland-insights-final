"""Report rendering endpoints (mounted at /api/v1 like the ML router).

POST /reports/render-pdf: the frontend sends a complete HTML document and
this endpoint prints it to PDF with a headless browser (see
``app.services.html_pdf``) and streams the bytes back as an attachment.
Auth is required exactly like the ML endpoints. Errors reuse the
``MlCropError`` / ``_raise_http`` detail shape ({code, message}) of
``app.api.endpoints.ml_crop``.
"""
from __future__ import annotations

import logging
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response

from app.auth import require_authenticated_user
from app.services import html_pdf
from app.services.ml_crop_service import MlCropError

log = logging.getLogger(__name__)

router = APIRouter()

AUTH = [Depends(require_authenticated_user)]

MAX_HTML_BYTES = 80 * 1024 * 1024
_DEFAULT_FILENAME = "farmland-report.pdf"


def _raise_http(exc: MlCropError) -> None:
    detail = exc.message + (f" {exc.detail}" if exc.detail else "")
    raise HTTPException(
        status_code=exc.status_code,
        detail={"code": exc.code, "message": detail},
    )


def _sanitize_filename(raw: Any) -> str:
    """Safe ``.pdf`` download filename for arbitrary user input.

    Basename only (both ``/`` and ``\\`` separators, so ``../../evil.html``
    and ``..\\..\\evil.html`` both reduce to ``evil.pdf``), quotes and
    header-unsafe characters stripped, extension forced to ``.pdf``, with
    ``farmland-report.pdf`` as the fallback for empty/dotted names.
    """
    if not isinstance(raw, str) or not raw.strip():
        return _DEFAULT_FILENAME
    name = re.split(r"[\\/]+", raw.strip())[-1]
    # Strip quotes/newlines/control chars so the value is header-safe,
    # and fold anything non-ASCII-printable to "_" (headers are latin-1).
    name = re.sub(r'["\r\n\x00-\x1f\x7f]', "", name)
    name = "".join(ch if 32 <= ord(ch) <= 126 else "_" for ch in name)
    name = name.strip()
    if "." in name:
        stem = name.rsplit(".", 1)[0]
    else:
        stem = name
    stem = stem.strip().rstrip(".").strip(" .")
    if not stem or not stem.strip("."):
        return _DEFAULT_FILENAME
    stem = stem[:200].rstrip(". ")
    if not stem.strip("."):
        return _DEFAULT_FILENAME
    return f"{stem}.pdf"


@router.post("/reports/render-pdf", dependencies=AUTH)
def render_report_pdf(req: dict[str, Any]) -> Response:
    """Render a full HTML document to a PDF download.

    Body: {"html": "<full HTML document>",
           "filename": "farmland-report.pdf" (optional)}.
    Returns 200 application/pdf with a sanitized ``.pdf`` attachment name.
    """
    if not isinstance(req, dict):
        _raise_http(MlCropError(
            422, "ML_BAD_INPUT",
            "Body must be {html: '<full HTML document>', filename?: 'name.pdf'} "
            "with a non-empty html string."))
        raise AssertionError  # unreachable
    html = req.get("html")
    if not isinstance(html, str) or not html.strip():
        _raise_http(MlCropError(
            422, "ML_BAD_INPUT",
            "Body must be {html: '<full HTML document>', filename?: 'name.pdf'} "
            "with a non-empty html string."))
        raise AssertionError  # unreachable
    if len(html.encode("utf-8")) > MAX_HTML_BYTES:
        _raise_http(MlCropError(
            413, "ML_UPLOAD_TOO_LARGE",
            f"HTML document exceeds the {MAX_HTML_BYTES // (1024 * 1024)} MB limit."))
        raise AssertionError  # unreachable

    filename = _sanitize_filename(req.get("filename"))

    try:
        # Via the module object so tests can monkeypatch
        # html_pdf.render_html_to_pdf.
        pdf_bytes = html_pdf.render_html_to_pdf(html)
    except html_pdf.PdfRenderUnavailableError as exc:
        log.warning("reports render-pdf unavailable: %s", exc)
        _raise_http(MlCropError(
            503, "PDF_RENDER_UNAVAILABLE",
            str(exc) or (
                "PDF rendering unavailable on this server: no "
                "Chrome/Edge/Chromium browser was found.")))
        raise AssertionError  # unreachable
    except html_pdf.HtmlPdfError as exc:
        log.warning("reports render-pdf failed: %s", exc)
        message = str(exc).strip()
        _raise_http(MlCropError(
            503, "PDF_RENDER_UNAVAILABLE",
            f"PDF rendering failed on this server: {message}"
            if message else
            "PDF rendering failed on this server. Please try again; "
            "if it keeps failing, the server logs have the details."))
        raise AssertionError  # unreachable
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable
    except Exception:
        log.exception("reports render-pdf failed")
        _raise_http(MlCropError(
            500, "ML_FAILED",
            "Report PDF rendering failed on the server. Please try again; "
            "if it keeps failing, the server logs have the details."))
        raise AssertionError  # unreachable

    if isinstance(pdf_bytes, (bytearray, memoryview)):
        pdf_bytes = bytes(pdf_bytes)
    if not isinstance(pdf_bytes, bytes) or not pdf_bytes:
        log.warning("reports render-pdf returned no PDF bytes")
        _raise_http(MlCropError(
            503, "PDF_RENDER_UNAVAILABLE",
            "PDF rendering failed on this server: the renderer "
            "returned no PDF bytes."))
        raise AssertionError  # unreachable

    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )
