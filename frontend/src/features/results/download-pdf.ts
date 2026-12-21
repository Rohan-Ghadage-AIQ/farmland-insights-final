import { session } from '@/lib/session';

/** Rendering a full HTML report to PDF on the server can take minutes on a busy backend. */
export const REPORT_PDF_TIMEOUT_MS = 300_000;

const GENERIC_MESSAGE = 'The report PDF could not be downloaded. Please try again.';

/**
 * Authored message from a failed render-pdf response body: `{detail:{code,message}}`
 * or `{detail: "…"}`. Anything else falls back to the generic line.
 */
async function pdfErrorMessage(response: Response): Promise<string> {
  try {
    let body: unknown;
    try {
      body = await response.clone().json();
    } catch {
      // A response without a usable clone (e.g. a test double): read it directly.
      body = await response.json();
    }
    if (typeof body === 'object' && body !== null && 'detail' in body) {
      const detail: unknown = body.detail;
      if (typeof detail === 'object' && detail !== null && 'message' in detail) {
        const message: unknown = detail.message;
        if (typeof message === 'string' && message !== '') return message;
      } else if (typeof detail === 'string' && detail !== '') {
        return detail;
      }
    }
  } catch {
    // Non-JSON error body: keep the generic line.
  }
  return GENERIC_MESSAGE;
}

/**
 * Renders `html` to a PDF via `POST /api/v1/reports/render-pdf` (session-authenticated,
 * same pattern as `MlClustersPage.downloadPdfReport`) and downloads the returned PDF
 * bytes as `filename`. Throws an `Error` carrying the server's authored message on failure.
 */
export async function downloadReportPdf(html: string, filename: string): Promise<void> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    controller.abort();
  }, REPORT_PDF_TIMEOUT_MS);
  try {
    const response = await fetch('/api/v1/reports/render-pdf', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.getToken() ?? ''}`,
      },
      body: JSON.stringify({ html, filename }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(await pdfErrorMessage(response));
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
    } finally {
      URL.revokeObjectURL(url);
    }
  } finally {
    window.clearTimeout(timer);
  }
}
