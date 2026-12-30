// Runs in the page's MAIN world so fetch() goes through Telegram Web's active Service Worker
// (stream/, progressive/, hls/) instead of bypassing it and hitting nginx (which returns 302).

type BridgeRequest = {
  channel: 'TGVD_FETCH_REQ';
  requestId: string;
  url: string;
  range?: string;
  mode: 'arrayBuffer' | 'text' | 'headers';
};

type BridgeResponse =
  | {
      channel: 'TGVD_FETCH_RES';
      requestId: string;
      ok: true;
      status: number;
      contentType: string | null;
      contentRange: string | null;
      contentDisposition: string | null;
      hasSwController: boolean;
      body?: ArrayBuffer | string;
    }
  | {
      channel: 'TGVD_FETCH_RES';
      requestId: string;
      ok: false;
      error: string;
      hasSwController: boolean;
    };

const ALLOWED_PATH_RE = /\/(?:stream|document|hls|hls_quality_file|hls_stream|progressive)\//;

function isAllowedUrl(rawUrl: string): boolean {
  const origin = window.location.origin;

  if (rawUrl.startsWith('blob:')) {
    return rawUrl.startsWith(`blob:${origin}/`);
  }

  try {
    const parsed = new URL(rawUrl, window.location.href);
    return parsed.origin === origin && ALLOWED_PATH_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

function installBridge(): void {
  const flag = '__tgvdPageBridgeInstalled__';
  const win = window as unknown as Record<string, unknown>;
  if (win[flag]) return;
  win[flag] = true;

  window.addEventListener('message', async (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) {
      return;
    }

    const data = event.data as Partial<BridgeRequest> | null;
    if (
      !data ||
      data.channel !== 'TGVD_FETCH_REQ' ||
      typeof data.requestId !== 'string' ||
      typeof data.url !== 'string' ||
      (data.mode !== 'arrayBuffer' && data.mode !== 'text' && data.mode !== 'headers')
    ) {
      return;
    }

    const hasSwController = Boolean(navigator.serviceWorker?.controller);
    window.postMessage(
      { channel: 'TGVD_FETCH_ACK', requestId: data.requestId },
      window.location.origin,
    );

    const post = (msg: BridgeResponse, transfer?: Transferable[]) => {
      if (transfer && transfer.length > 0) {
        window.postMessage(msg, window.location.origin, transfer);
      } else {
        window.postMessage(msg, window.location.origin);
      }
    };

    if (!isAllowedUrl(data.url)) {
      post({
        channel: 'TGVD_FETCH_RES',
        requestId: data.requestId,
        ok: false,
        error: 'Blocked disallowed URL',
        hasSwController,
      });
      return;
    }

const BRIDGE_FETCH_TIMEOUT_MS = 65_000;

    let controller: AbortController | undefined;
    let timeoutId: number | undefined;
    try {
      const headers: Record<string, string> = {};
      if (typeof data.range === 'string' && data.range) {
        headers.Range = data.range;
      }

      controller = new AbortController();
      timeoutId = window.setTimeout(() => controller?.abort(), BRIDGE_FETCH_TIMEOUT_MS);

      const response = await window.fetch(data.url, {
        credentials: 'same-origin',
        headers,
        signal: controller.signal,
      });

      const contentType = response.headers.get('content-type');
      const contentRange = response.headers.get('content-range');
      const contentDisposition = response.headers.get('content-disposition');

      if (data.mode === 'headers') {
        await response.body?.cancel().catch(() => {});
        post({
          channel: 'TGVD_FETCH_RES',
          requestId: data.requestId,
          ok: true,
          status: response.status,
          contentType,
          contentRange,
          contentDisposition,
          hasSwController,
        });
        return;
      }

      if (data.mode === 'text') {
        const text = response.ok ? await response.text() : '';
        post({
          channel: 'TGVD_FETCH_RES',
          requestId: data.requestId,
          ok: true,
          status: response.status,
          contentType,
          contentRange,
          contentDisposition,
          hasSwController,
          body: text,
        });
        return;
      }

      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => {});
        post({
          channel: 'TGVD_FETCH_RES',
          requestId: data.requestId,
          ok: true,
          status: response.status,
          contentType,
          contentRange,
          contentDisposition,
          hasSwController,
        });
        return;
      }

      const buffer = await response.arrayBuffer();
      post(
        {
          channel: 'TGVD_FETCH_RES',
          requestId: data.requestId,
          ok: true,
          status: response.status,
          contentType,
          contentRange,
          contentDisposition,
          hasSwController,
          body: buffer,
        },
        [buffer],
      );
    } catch (err) {
      post({
        channel: 'TGVD_FETCH_RES',
        requestId: data.requestId,
        ok: false,
        error:
          err instanceof DOMException && err.name === 'AbortError'
            ? 'Video chunk request timed out'
            : err instanceof Error
              ? err.message
              : 'Fetch failed',
        hasSwController,
      });
    } finally {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
    }
  });
}

installBridge();
