import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { session } from '@/lib/session';
import { REPORT_PDF_TIMEOUT_MS, downloadReportPdf } from './download-pdf';

describe('downloadReportPdf', () => {
  let createObjectUrl: ReturnType<typeof vi.fn>;
  let revokeObjectUrl: ReturnType<typeof vi.fn>;
  let downloads: string[];

  beforeEach(() => {
    downloads = [];
    createObjectUrl = vi.fn(() => 'blob:pdf-url');
    revokeObjectUrl = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createObjectUrl,
      revokeObjectURL: revokeObjectUrl,
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this.download);
    });
    session.setSession({
      user_id: 'u_1',
      email: 'farmer@example.com',
      access_token: 'tok-abc',
      expires_in_minutes: 480,
    });
  });

  afterEach(() => {
    session.signOut();
    vi.unstubAllGlobals();
  });

  it('POSTs the html and filename to render-pdf with the session token and downloads the PDF blob', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('%PDF-fake', {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await downloadReportPdf('<html>report</html>', 'farmland-report-2024.pdf');

    expect(REPORT_PDF_TIMEOUT_MS).toBe(300_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/reports/render-pdf');
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok-abc');
    expect(headers['Content-Type']).toBe('application/json');
    if (typeof init.body !== 'string') throw new Error('expected a JSON string body');
    expect(JSON.parse(init.body)).toEqual({
      html: '<html>report</html>',
      filename: 'farmland-report-2024.pdf',
    });
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    const [blob] = createObjectUrl.mock.calls[0] as [Blob];
    expect(blob.type).toBe('application/pdf');
    expect(await blob.text()).toBe('%PDF-fake');
    expect(downloads).toEqual(['farmland-report-2024.pdf']);
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:pdf-url');
  });

  it('throws the authored message from a {detail:{code,message}} error body', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ detail: { code: 'render_failed', message: 'Render exploded' } }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          ),
        ),
    );

    await expect(downloadReportPdf('<html/>', 'x.pdf')).rejects.toThrow('Render exploded');
    expect(createObjectUrl).not.toHaveBeenCalled();
  });

  it('throws a string detail as the error message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: 'PDF rendering is unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(downloadReportPdf('<html/>', 'x.pdf')).rejects.toThrow(
      'PDF rendering is unavailable',
    );
  });

  it('falls back to a generic message when the error body carries no authored detail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not json', { status: 500 })));

    await expect(downloadReportPdf('<html/>', 'x.pdf')).rejects.toThrow(/could not be downloaded/);
  });
});
