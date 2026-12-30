import type {
  DownloadErrorCode,
  DownloadOutcome,
  DownloadProgress,
  ResolvedVideoSource,
} from './types';

// Stream directly to disk for large files to avoid excessive RAM usage.
const STREAM_TO_DISK_THRESHOLD = 100 * 1024 * 1024; // 100 MB
const MAX_IN_MEMORY_FALLBACK = 1.5 * 1024 * 1024 * 1024; // 1.5 GB
const REQUEST_CHUNK_SIZE = 1024 * 1024; // 1 MB (Web A/K SWs cap or align cleanly)
const MAX_PART_ATTEMPTS = 3;
const BRIDGE_ACK_TIMEOUT_MS = 1_500;
const BRIDGE_RESPONSE_TIMEOUT_MS = 65_000;
const OBJECT_URL_REVOKE_DELAY_MS = 60_000;

type BridgeFetchResult = {
  status: number;
  contentType: string | null;
  contentRange: string | null;
  contentDisposition: string | null;
  hasSwController: boolean;
  body?: ArrayBuffer | string;
};

type BridgeResponseMessage =
  | ({ channel: 'TGVD_FETCH_RES'; requestId: string; ok: true } & BridgeFetchResult)
  | { channel: 'TGVD_FETCH_RES'; requestId: string; ok: false; error: string; hasSwController: boolean }
  | { channel: 'TGVD_FETCH_ACK'; requestId: string };

function isExtensionContext(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.runtime?.id === 'string';
}

function bridgeFetch(
  url: string,
  mode: 'arrayBuffer' | 'text' | 'headers',
  range?: string,
): Promise<BridgeFetchResult> {
  return new Promise((resolve, reject) => {
    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    let acked = false;
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(ackTimer);
      window.clearTimeout(responseTimer);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) {
        return;
      }

      const data = event.data as BridgeResponseMessage | null;
      if (!data || data.requestId !== requestId) return;

      if (data.channel === 'TGVD_FETCH_ACK') {
        acked = true;
        window.clearTimeout(ackTimer);
        return;
      }

      if (data.channel !== 'TGVD_FETCH_RES') return;
      if (settled) return;
      settled = true;
      cleanup();

      if (!data.ok) {
        reject(new DownloadError(data.error || 'Failed to fetch video data'));
        return;
      }

      resolve({
        status: data.status,
        contentType: data.contentType,
        contentRange: data.contentRange,
        contentDisposition: data.contentDisposition,
        hasSwController: data.hasSwController,
        body: data.body,
      });
    };

    const ackTimer = window.setTimeout(() => {
      if (!acked) {
        fail(new DownloadError('Reload Telegram Web (F5) and try again'));
      }
    }, BRIDGE_ACK_TIMEOUT_MS);

    const responseTimer = window.setTimeout(() => {
      fail(new DownloadError('Video chunk request timed out'));
    }, BRIDGE_RESPONSE_TIMEOUT_MS);

    window.addEventListener('message', onMessage);
    window.postMessage(
      { channel: 'TGVD_FETCH_REQ', requestId, url, range, mode },
      window.location.origin,
    );
  });
}

async function pageFetch(
  url: string,
  mode: 'arrayBuffer' | 'text' | 'headers',
  range?: string,
): Promise<BridgeFetchResult> {
  if (isExtensionContext()) {
    return bridgeFetch(url, mode, range);
  }

  const headers: Record<string, string> = {};
  if (range) headers.Range = range;
  const response = await fetch(url, { credentials: 'same-origin', headers });
  const contentType = response.headers.get('content-type');
  const contentRange = response.headers.get('content-range');
  const contentDisposition = response.headers.get('content-disposition');
  const hasSwController = Boolean(
    typeof navigator !== 'undefined' && navigator.serviceWorker?.controller,
  );

  if (mode === 'headers') {
    await response.body?.cancel().catch(() => {});
    return { status: response.status, contentType, contentRange, contentDisposition, hasSwController };
  }

  if (mode === 'text') {
    const body = response.ok ? await response.text() : '';
    return { status: response.status, contentType, contentRange, contentDisposition, hasSwController, body };
  }

  if (!response.ok && response.status !== 206) {
    await response.body?.cancel().catch(() => {});
    return { status: response.status, contentType, contentRange, contentDisposition, hasSwController };
  }

  const body = await response.arrayBuffer();
  return { status: response.status, contentType, contentRange, contentDisposition, hasSwController, body };
}

function errorForHttpStatus(status: number, hasSwController: boolean): DownloadError {
  if (status === 302) {
    return new DownloadError(
      hasSwController
        ? 'Media worker missed request — play video briefly or reload (F5)'
        : 'Reload Telegram Web (F5) so media streaming activates',
      'network-auth',
    );
  }
  if (status === 401 || status === 403) {
    return new DownloadError(
      `Authentication or access error (HTTP ${status}) — refresh Telegram Web`,
      'network-auth',
    );
  }
  if (status === 404 || status === 410) {
    return new DownloadError(
      `Video source unavailable (HTTP ${status}) — play or reopen video`,
      'source-unavailable',
    );
  }
  return new DownloadError(`Network error (HTTP ${status})`, 'network-auth');
}

export class DownloadError extends Error {
  public readonly code: DownloadErrorCode;

  constructor(message: string, code: DownloadErrorCode = 'network-auth') {
    super(message);
    this.name = 'DownloadError';
    this.code = code;
  }
}

type SaveFilePickerWritable = {
  write: (data: BufferSource) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
};

type SaveFilePickerHandle = {
  createWritable: () => Promise<SaveFilePickerWritable>;
};

type WindowWithSavePicker = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<SaveFilePickerHandle>;
};

function getSaveFilePicker() {
  const win = window as WindowWithSavePicker;
  return typeof win.showSaveFilePicker === 'function' ? win.showSaveFilePicker.bind(window) : null;
}

const MIME_TO_EXT: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
  'video/x-m4v': 'm4v',
  'video/ogg': 'ogv',
  'video/3gpp': '3gp',
  'video/mpeg': 'mpeg',
};

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.svg']);

function extFromMime(mime?: string): string {
  if (!mime) return 'mp4';
  const normalized = mime.split(';')[0].trim().toLowerCase();
  return MIME_TO_EXT[normalized] ?? 'mp4';
}

function extractDocIdFromUrl(url: string): string | undefined {
  const progMatch = /\/progressive\/document(\d+)/.exec(url);
  if (progMatch) return progMatch[1];

  const jsonMatch = /\/(?:stream|document|hls|hls_stream)\/([^?#]+)/.exec(url);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(decodeURIComponent(jsonMatch[1])) as {
        docId?: unknown;
        location?: { id?: unknown };
      };
      const id = parsed.docId ?? parsed.location?.id;
      if (typeof id === 'string' || typeof id === 'number') {
        return String(id);
      }
    } catch {
      // Ignore
    }
  }

  return undefined;
}

function parseContentDispositionFilename(header: string | null): string | undefined {
  if (!header) return undefined;

  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(header);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      // Fall through to plain filename
    }
  }

  const plainMatch = /filename\s*=\s*("?)([^";\r\n]+)\1/i.exec(header);
  return plainMatch?.[2]?.trim() || undefined;
}

const EXT_TO_MIME: Record<string, string> = Object.fromEntries(
  Object.entries(MIME_TO_EXT).map(([mime, ext]) => [`.${ext}`, mime]),
);

const MAX_FILENAME_LENGTH = 240;

function trimFilenamePreservingExt(name: string): string {
  if (name.length <= MAX_FILENAME_LENGTH) return name;
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx > 0 && name.length - dotIdx <= 12) {
    const ext = name.slice(dotIdx);
    const stem = name.slice(0, MAX_FILENAME_LENGTH - ext.length).replace(/[. ]+$/g, '');
    return `${stem}${ext}`;
  }
  return name.slice(0, MAX_FILENAME_LENGTH).replace(/[. ]+$/g, '');
}

function sanitizeFilename(raw: string | undefined, mimeType: string | undefined, url: string): string {
  const fallbackExt = extFromMime(mimeType);
  const docId = extractDocIdFromUrl(url);
  const defaultName = `telegram-video-${docId ?? Date.now()}.${fallbackExt}`;

  if (!raw) return defaultName;

  // Replace only OS-forbidden path/control characters so Telegram's original filename stays intact
  let cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '');

  if (!cleaned || /^\.+$/.test(cleaned) || !cleaned.trim()) return defaultName;

  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx > 0) {
    const ext = cleaned.slice(dotIdx).toLowerCase();
    // Avoid accidentally saving a video with an image extension
    if (IMAGE_EXTS.has(ext)) {
      cleaned = `${cleaned.slice(0, dotIdx)}.${fallbackExt}`;
    }
  } else {
    cleaned = `${cleaned}.${fallbackExt}`;
  }

  return trimFilenamePreservingExt(cleaned);
}

type ParsedContentRange = {
  start: number;
  end: number;
  total?: number;
};

function parseContentRange(header: string | null): ParsedContentRange | undefined {
  if (!header) return undefined;
  const match = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(header);
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
    return undefined;
  }
  if (match[3] === '*') {
    return { start, end };
  }
  const total = Number(match[3]);
  return Number.isSafeInteger(total) && total > end ? { start, end, total } : undefined;
}

function isDisallowedContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const normalized = contentType.split(';')[0].trim().toLowerCase();
  return normalized.startsWith('image/') || normalized === 'text/html' || normalized === 'application/json';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

type ChunkResult = {
  bytes: Uint8Array;
  totalSize?: number;
  mimeType?: string;
  contentDisposition?: string | null;
  status: number;
};

async function fetchChunkWithRetry(
  url: string,
  start: number,
  end: number,
): Promise<ChunkResult> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_PART_ATTEMPTS; attempt += 1) {
    try {
      const response = await pageFetch(url, 'arrayBuffer', `bytes=${start}-${end}`);

      if ((response.status < 200 || response.status >= 300) && response.status !== 206) {
        console.warn('[TGVD] Non-OK video chunk response:', {
          status: response.status,
          contentType: response.contentType,
          hasSwController: response.hasSwController,
          range: `bytes=${start}-${end}`,
        });
        throw errorForHttpStatus(response.status, response.hasSwController);
      }

      const contentType = response.contentType;
      if (isDisallowedContentType(contentType)) {
        throw new DownloadError(
          'Received a non-video response instead of video',
          'unsupported-format',
        );
      }

      const buffer = response.body instanceof ArrayBuffer ? response.body : new ArrayBuffer(0);
      const bytes = new Uint8Array(buffer);
      if (bytes.byteLength === 0) {
        throw new DownloadError('Video source returned empty data', 'source-unavailable');
      }

      let totalSize: number | undefined;
      if (response.status === 206) {
        const parsedRange = parseContentRange(response.contentRange);
        if (parsedRange) {
          if (parsedRange.start !== start) {
            throw new DownloadError('Inconsistent video range received', 'network-auth');
          }
          totalSize = parsedRange.total;
        }
      } else {
        if (start !== 0) {
          throw new DownloadError(
            'Media source stopped supporting range requests',
            'network-auth',
          );
        }
        totalSize = bytes.byteLength;
      }

      return {
        bytes,
        totalSize,
        mimeType: contentType?.split(';')[0].trim() || undefined,
        contentDisposition: response.contentDisposition,
        status: response.status,
      };
    } catch (err) {
      lastError = err;
      if (
        err instanceof DownloadError &&
        (err.code === 'unsupported-format' ||
          err.code === 'source-unavailable' ||
          err.message.includes('Reload Telegram Web') ||
          err.message.includes('Media worker missed') ||
          err.message.includes('Authentication or access error') ||
          err.message.includes('Network error (HTTP 40') ||
          err.message.includes('Network error (HTTP 30'))
      ) {
        throw err;
      }
      if (attempt < MAX_PART_ATTEMPTS) {
        await sleep(750 * attempt);
      }
    }
  }

  throw lastError instanceof DownloadError
    ? lastError
    : new DownloadError('Network error while fetching video data', 'network-auth');
}

async function resolveHlsBestStream(
  playlistUrl: string,
): Promise<{ url: string; size?: number; mimeType?: string }> {
  const masterResp = await pageFetch(playlistUrl, 'text');
  if (masterResp.status < 200 || masterResp.status >= 300) {
    throw errorForHttpStatus(masterResp.status, masterResp.hasSwController);
  }
  const masterText = typeof masterResp.body === 'string' ? masterResp.body : '';
  const lines = masterText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  let bestBandwidth = -1;
  let bestVariant: string | null = null;

  const hlsIdx = playlistUrl.indexOf('/hls/');
  const appBase = hlsIdx >= 0 ? playlistUrl.slice(0, hlsIdx + 1) : playlistUrl;

  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    const bwMatch = /BANDWIDTH=(\d+)/.exec(lines[i]);
    const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;
    const nextUrl = lines[i + 1];
    if (nextUrl && !nextUrl.startsWith('#') && bandwidth >= bestBandwidth) {
      bestBandwidth = bandwidth;
      bestVariant = new URL(nextUrl, appBase).toString();
    }
  }

  if (!bestVariant) {
    throw new DownloadError('Adaptive stream — use viewer download', 'unsupported-format');
  }

  const qualityResp = await pageFetch(bestVariant, 'text');
  if (qualityResp.status < 200 || qualityResp.status >= 300) {
    throw errorForHttpStatus(qualityResp.status, qualityResp.hasSwController);
  }
  const qualityText = typeof qualityResp.body === 'string' ? qualityResp.body : '';

  // Web K replaces mtproto:<docId> with <origin>/hls_stream/<encodedJSON>; ensure it stays inside the SW scope (e.g. /k/)
  const absMatch = /https?:\/\/[^\s"'#]+\/hls_stream\/[^\s"'#]+/.exec(qualityText);
  const relMatch = !absMatch ? /(?:^|["'\s])(hls_stream\/[^\s"'#]+)/.exec(qualityText) : null;
  let streamUrl = absMatch?.[0] ?? (relMatch ? new URL(relMatch[1], appBase).toString() : null);
  if (!streamUrl) {
    throw new DownloadError('Adaptive stream — use viewer download', 'unsupported-format');
  }

  try {
    const parsedStream = new URL(streamUrl);
    const parsedBase = new URL(appBase);
    if (
      parsedStream.origin === parsedBase.origin &&
      parsedStream.pathname.startsWith('/hls_stream/') &&
      parsedBase.pathname !== '/'
    ) {
      streamUrl = new URL(parsedStream.pathname.slice(1) + parsedStream.search, appBase).toString();
    }
  } catch {
    // Keep original streamUrl
  }
  let size: number | undefined;
  let mimeType: string | undefined;

  const jsonMatch = /\/hls_stream\/([^?#]+)/.exec(streamUrl);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(decodeURIComponent(jsonMatch[1])) as {
        size?: unknown;
        mimeType?: unknown;
      };
      if (typeof parsed.size === 'number' && parsed.size > 0) size = parsed.size;
      if (typeof parsed.mimeType === 'string' && parsed.mimeType) mimeType = parsed.mimeType;
    } catch {
      // Ignore
    }
  }

  return { url: streamUrl, size, mimeType };
}

function triggerAnchorDownload(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function triggerChromeDownload(url: string, filename: string): Promise<void> {
  try {
    const response = (await chrome.runtime.sendMessage({
      type: 'TGVD_DOWNLOAD_URL',
      url,
      filename,
    })) as { ok: boolean; error?: string } | undefined;

    if (response?.ok) {
      return;
    }
  } catch {
    // Fall back to anchor download for page-origin blob URLs
  }

  if (url.startsWith('blob:')) {
    triggerAnchorDownload(url, filename);
    return;
  }

  throw new DownloadError('Browser download failed to start');
}

async function openSavePicker(
  suggestedName: string,
  mimeType: string,
): Promise<SaveFilePickerHandle | null> {
  const picker = getSaveFilePicker();
  if (!picker) return null;

  // Match the accepted extension to the source filename so Chrome never rewrites .mkv/.mov/.webm to .mp4
  const dotIdx = suggestedName.lastIndexOf('.');
  const nameExt = dotIdx > 0 ? suggestedName.slice(dotIdx).toLowerCase() : '';
  const ext = /^\.[a-z0-9]{1,10}$/.test(nameExt) ? nameExt : `.${extFromMime(mimeType)}`;
  const pickerMime = EXT_TO_MIME[ext] ?? (mimeType.startsWith('video/') ? mimeType : 'application/octet-stream');

  return picker({
    suggestedName,
    types: [
      {
        description: 'Video file',
        accept: { [pickerMime]: [ext] },
      },
    ],
  });
}

async function streamRangeToDisk(
  url: string,
  handle: SaveFilePickerHandle,
  firstChunk: ChunkResult | null,
  knownTotal: number | undefined,
  onProgress: (progress: DownloadProgress) => void,
): Promise<void> {
  const writable = await handle.createWritable();
  let offset = 0;
  let total = knownTotal;

  try {
    if (firstChunk) {
      await writable.write(firstChunk.bytes as Uint8Array<ArrayBuffer>);
      offset += firstChunk.bytes.byteLength;
      total = firstChunk.totalSize ?? total;
      onProgress({ loaded: offset, total });

      if (firstChunk.status === 200) {
        await writable.close();
        return;
      }
    }

    while (total === undefined || offset < total) {
      const end = total !== undefined
        ? Math.min(offset + REQUEST_CHUNK_SIZE - 1, total - 1)
        : offset + REQUEST_CHUNK_SIZE - 1;

      const chunk = await fetchChunkWithRetry(url, offset, end);
      total = chunk.totalSize ?? total;

      await writable.write(chunk.bytes as Uint8Array<ArrayBuffer>);
      offset += chunk.bytes.byteLength;
      onProgress({ loaded: offset, total });

      if (chunk.status === 200) {
        break;
      }
    }

    await writable.close();
  } catch (err) {
    await writable.abort().catch(() => {});
    throw err;
  }
}

async function downloadRangeToBlob(
  url: string,
  firstChunk: ChunkResult,
  knownTotal: number | undefined,
  filename: string,
  mimeType: string,
  onProgress: (progress: DownloadProgress) => void,
): Promise<void> {
  const total = firstChunk.totalSize ?? knownTotal;
  if (total && total > MAX_IN_MEMORY_FALLBACK) {
    throw new DownloadError('Video is too large to buffer in memory');
  }

  const chunks: Uint8Array<ArrayBuffer>[] = [firstChunk.bytes as Uint8Array<ArrayBuffer>];
  let offset = firstChunk.bytes.byteLength;
  let currentTotal = total;

  onProgress({ loaded: offset, total: currentTotal });

  if (firstChunk.status !== 200) {
    while (currentTotal === undefined || offset < currentTotal) {
      const end = currentTotal !== undefined
        ? Math.min(offset + REQUEST_CHUNK_SIZE - 1, currentTotal - 1)
        : offset + REQUEST_CHUNK_SIZE - 1;

      const chunk = await fetchChunkWithRetry(url, offset, end);
      currentTotal = chunk.totalSize ?? currentTotal;

      chunks.push(chunk.bytes as Uint8Array<ArrayBuffer>);
      offset += chunk.bytes.byteLength;
      onProgress({ loaded: offset, total: currentTotal });

      if (chunk.status === 200) {
        break;
      }
    }
  }

  const blob = new Blob(chunks, { type: mimeType || 'video/mp4' });
  const objectUrl = URL.createObjectURL(blob);

  try {
    await triggerChromeDownload(objectUrl, filename);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_REVOKE_DELAY_MS);
  }
}

async function downloadRangeUrl(
  url: string,
  source: ResolvedVideoSource,
  onProgress: (progress: DownloadProgress) => void,
  overrideSize?: number,
  overrideMime?: string,
): Promise<DownloadOutcome> {
  const knownSize = overrideSize ?? source.sizeHint;
  const knownMime = overrideMime ?? source.mimeHint ?? 'video/mp4';

  // Open Save File Picker immediately on user gesture when we already know it's a large file
  if (knownSize && knownSize > STREAM_TO_DISK_THRESHOLD && getSaveFilePicker()) {
    const suggestedName = sanitizeFilename(source.filenameHint, knownMime, url);
    let handle: SaveFilePickerHandle | null = null;
    try {
      handle = await openSavePicker(suggestedName, knownMime);
    } catch (err) {
      if (isAbortError(err)) return 'cancelled';
      // Fall back to in-memory download if the browser blocks the picker
    }

    if (handle) {
      await streamRangeToDisk(url, handle, null, knownSize, onProgress);
      return 'downloaded';
    }
  }

  // Probe & fetch first chunk
  const firstChunk = await fetchChunkWithRetry(url, 0, REQUEST_CHUNK_SIZE - 1);
  const resolvedMime = firstChunk.mimeType || knownMime;
  const resolvedTotal = firstChunk.totalSize ?? knownSize;
  const filename = sanitizeFilename(
    source.filenameHint ?? parseContentDispositionFilename(firstChunk.contentDisposition ?? null),
    resolvedMime,
    url,
  );

  // If the first chunk reveals a large file, try streaming directly to disk
  if (
    resolvedTotal &&
    resolvedTotal > STREAM_TO_DISK_THRESHOLD &&
    firstChunk.status !== 200 &&
    getSaveFilePicker()
  ) {
    let handle: SaveFilePickerHandle | null = null;
    try {
      handle = await openSavePicker(filename, resolvedMime);
    } catch (err) {
      if (isAbortError(err)) return 'cancelled';
      // SecurityError if user activation expired; fall back to Blob if size allows
    }

    if (handle) {
      await streamRangeToDisk(url, handle, firstChunk, resolvedTotal, onProgress);
      return 'downloaded';
    }
  }

  await downloadRangeToBlob(url, firstChunk, resolvedTotal, filename, resolvedMime, onProgress);
  return 'downloaded';
}

async function downloadBlobUrl(
  source: ResolvedVideoSource,
  onProgress: (progress: DownloadProgress) => void,
): Promise<DownloadOutcome> {
  // Confirm the blob is readable and actually a video (MediaSource/HLS blobs fail fetch)
  let response: BridgeFetchResult;
  try {
    response = await pageFetch(source.url, 'headers');
  } catch {
    throw new DownloadError(
      'Adaptive/MediaSource stream — use Telegram viewer download',
      'unsupported-format',
    );
  }

  if (response.status < 200 || response.status >= 300) {
    throw new DownloadError('Loaded video blob is unavailable', 'source-unavailable');
  }

  const contentType = response.contentType?.split(';')[0].trim() || source.mimeHint;
  if (isDisallowedContentType(contentType ?? null)) {
    throw new DownloadError(
      'Received a non-video response instead of video',
      'unsupported-format',
    );
  }

  const filename = sanitizeFilename(source.filenameHint, contentType, source.url);
  onProgress({ loaded: 1, total: 1 });
  await triggerChromeDownload(source.url, filename);
  return 'downloaded';
}

export async function downloadVideo(
  source: ResolvedVideoSource,
  onProgress: (progress: DownloadProgress) => void,
): Promise<DownloadOutcome> {
  const { url } = source;

  if (url.includes('/hls/')) {
    const resolved = await resolveHlsBestStream(url);
    return downloadRangeUrl(resolved.url, source, onProgress, resolved.size, resolved.mimeType);
  }

  if (
    url.includes('/stream/') ||
    url.includes('/document/') ||
    url.includes('/hls_stream/') ||
    url.includes('/progressive/')
  ) {
    return downloadRangeUrl(url, source, onProgress);
  }

  if (url.startsWith('blob:')) {
    return downloadBlobUrl(source, onProgress);
  }

  if (url.startsWith('https://')) {
    const filename = sanitizeFilename(source.filenameHint, source.mimeHint, url);
    onProgress({ loaded: 1, total: 1 });
    await triggerChromeDownload(url, filename);
    return 'downloaded';
  }

  throw new DownloadError('Unsupported video source format', 'unsupported-format');
}
