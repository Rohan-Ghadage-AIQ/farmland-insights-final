"""Render a full HTML document to PDF bytes with a headless Chrome/Edge.

Used by POST /api/v1/reports/render-pdf: the frontend builds the whole
report page as HTML and the server prints it to PDF via
``chrome --headless=new --print-to-pdf``. This module is stdlib-only and
never launches a browser at import time; a missing browser raises
``PdfRenderUnavailableError`` so the endpoint can map it to a clean 503
(e.g. in Docker images that ship no Chrome).

Browser discovery order:
1. ``FARMLAND_PDF_BROWSER`` env var (explicit override, trusted as-is;
   ``shutil.which`` is tried first so bare names resolve too).
2. ``shutil.which`` for chrome / google-chrome / google-chrome-stable /
   chromium / chromium-browser / msedge / microsoft-edge.
3. Well-known Windows install paths for Chrome/Edge.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

__all__ = [
    "HtmlPdfError",
    "PdfRenderError",
    "PdfRenderUnavailableError",
    "RenderUnavailableError",
    "find_browser",
    "render_html_to_pdf",
    "require_browser",
]

_BROWSER_NAMES = (
    "chrome",
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "msedge",
    "microsoft-edge",
)

_WINDOWS_BROWSER_PATHS = (
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
)

_RENDER_TIMEOUT_SECONDS = 120
_STDERR_TAIL_CHARS = 2000

_UNAVAILABLE_MESSAGE = (
    "PDF rendering unavailable on this server: no Chrome/Edge/Chromium "
    "browser was found. Install Chrome, Edge or Chromium, or set "
    "FARMLAND_PDF_BROWSER to a browser executable."
)


class HtmlPdfError(RuntimeError):
    """HTML-to-PDF rendering failed (browser ran but produced no PDF)."""


class PdfRenderUnavailableError(HtmlPdfError):
    """No usable headless browser exists on this server."""


# Aliases for callers/tests that use the plainer names.
PdfRenderError = HtmlPdfError
RenderUnavailableError = PdfRenderUnavailableError


def find_browser() -> str | None:
    """First usable Chrome/Edge/Chromium executable, or None."""
    env_browser = (os.environ.get("FARMLAND_PDF_BROWSER") or "").strip()
    if env_browser:
        # Explicit override wins: resolve bare names via PATH when
        # possible, otherwise trust the configured path/name as-is.
        return shutil.which(env_browser) or env_browser
    for name in _BROWSER_NAMES:
        resolved = shutil.which(name)
        if resolved:
            return resolved
    for path in _WINDOWS_BROWSER_PATHS:
        if Path(path).is_file():
            return path
    return None


def require_browser() -> str:
    """Like ``find_browser`` but raises ``PdfRenderUnavailableError``."""
    browser = find_browser()
    if not browser:
        raise PdfRenderUnavailableError(_UNAVAILABLE_MESSAGE)
    return browser


def _tail(value: bytes | str | None) -> str:
    """Bounded tail of captured subprocess output, for error messages."""
    if value is None:
        return ""
    if isinstance(value, (bytes, bytearray)):
        text = bytes(value).decode("utf-8", errors="replace")
    else:
        text = str(value)
    text = text.strip()
    if len(text) > _STDERR_TAIL_CHARS:
        text = text[-_STDERR_TAIL_CHARS:]
    return text


def render_html_to_pdf(html: str) -> bytes:
    """Print a full HTML document to PDF bytes via headless Chrome/Edge.

    Raises ``PdfRenderUnavailableError`` when no browser is available and
    ``HtmlPdfError`` on timeout / nonzero exit / missing or empty output
    (with a bounded stderr tail in the message). ``ValueError`` is raised
    for a non-string or blank ``html`` (the endpoint pre-validates this
    into a 422, so it should be unreachable through the API).
    """
    if not isinstance(html, str) or not html.strip():
        raise ValueError("html must be a non-empty string")

    browser = require_browser()

    with tempfile.TemporaryDirectory(prefix="farmland-pdf-") as tmp:
        tmp_path = Path(tmp)
        html_path = tmp_path / "report.html"
        html_path.write_text(html, encoding="utf-8")
        pdf_path = tmp_path / "report.pdf"
        try:
            file_url = html_path.as_uri()
        except Exception:
            file_url = "file://" + str(html_path)
        cmd = [
            browser,
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--no-pdf-header-footer",
            f"--print-to-pdf={pdf_path}",
            "--virtual-time-budget=30000",
            f"--user-data-dir={tmp_path / 'browser-profile'}",
            file_url,
        ]
        try:
            proc = subprocess.run(
                cmd,
                timeout=_RENDER_TIMEOUT_SECONDS,
                capture_output=True,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            tail = _tail(exc.stderr) or _tail(exc.stdout)
            detail = f" (stderr tail: {tail})" if tail else ""
            raise HtmlPdfError(
                f"PDF rendering timed out after {_RENDER_TIMEOUT_SECONDS}s "
                f"while running the headless browser{detail}."
            ) from exc
        except OSError as exc:
            raise PdfRenderUnavailableError(
                f"PDF rendering unavailable on this server: could not "
                f"launch browser {browser!r}: {type(exc).__name__}: {exc}"
            ) from exc

        if proc.returncode != 0:
            tail = _tail(getattr(proc, "stderr", None)) or _tail(
                getattr(proc, "stdout", None))
            detail = f": {tail}" if tail else ""
            raise HtmlPdfError(
                f"Headless browser failed to render PDF "
                f"(exit {proc.returncode}){detail}."
            )
        if not pdf_path.is_file():
            tail = _tail(getattr(proc, "stderr", None)) or _tail(
                getattr(proc, "stdout", None))
            detail = f" (stderr tail: {tail})" if tail else ""
            raise HtmlPdfError(
                f"Headless browser produced no PDF output{detail}.")
        pdf_bytes = pdf_path.read_bytes()
        if not pdf_bytes:
            raise HtmlPdfError("Headless browser produced an empty PDF.")
        return pdf_bytes
