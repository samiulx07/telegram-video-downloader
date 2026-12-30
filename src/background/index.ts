export type DownloadUrlMessage = {
  type: 'TGVD_DOWNLOAD_URL';
  url: string;
  filename: string;
};

export type DownloadUrlResponse =
  | { ok: true; downloadId: number }
  | { ok: false; error: string };

const ALLOWED_ORIGINS = new Set([
  'https://web.telegram.org',
  'https://webk.telegram.org',
  'https://weba.telegram.org',
]);

function isAllowedDownloadUrl(rawUrl: string): boolean {
  if (rawUrl.startsWith('blob:')) {
    try {
      const inner = new URL(rawUrl.slice('blob:'.length));
      return ALLOWED_ORIGINS.has(inner.origin);
    } catch {
      return false;
    }
  }

  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && ALLOWED_ORIGINS.has(parsed.origin);
  } catch {
    return false;
  }
}

const MAX_FILENAME_LENGTH = 240;

function sanitizeFilename(raw: string): string {
  // Preserve Telegram's original filename; strip only OS-forbidden path/control characters
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '');

  if (!cleaned || /^\.+$/.test(cleaned) || !cleaned.trim()) {
    return `telegram-video-${Date.now()}.mp4`;
  }

  if (cleaned.length <= MAX_FILENAME_LENGTH) {
    return cleaned;
  }

  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx > 0 && cleaned.length - dotIdx <= 12) {
    const ext = cleaned.slice(dotIdx);
    const stem = cleaned.slice(0, MAX_FILENAME_LENGTH - ext.length).replace(/[. ]+$/g, '');
    return `${stem}${ext}`;
  }

  return cleaned.slice(0, MAX_FILENAME_LENGTH).replace(/[. ]+$/g, '');
}

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: DownloadUrlResponse) => void,
  ): boolean => {
    if (
      !message ||
      typeof message !== 'object' ||
      (message as { type?: unknown }).type !== 'TGVD_DOWNLOAD_URL'
    ) {
      return false;
    }

    if (sender.id !== chrome.runtime.id || !sender.tab) {
      sendResponse({ ok: false, error: 'Unauthorized sender' });
      return false;
    }

    const { url, filename } = message as Partial<DownloadUrlMessage>;
    if (typeof url !== 'string' || !isAllowedDownloadUrl(url)) {
      sendResponse({ ok: false, error: 'Unsupported download URL' });
      return false;
    }

    const safeName = sanitizeFilename(typeof filename === 'string' ? filename : '');

    chrome.downloads.download(
      {
        url,
        filename: safeName,
        saveAs: false,
        conflictAction: 'uniquify',
      },
      (downloadId) => {
        const lastError = chrome.runtime.lastError;
        if (lastError || typeof downloadId !== 'number') {
          sendResponse({
            ok: false,
            error: lastError?.message ?? 'Browser download failed to start',
          });
          return;
        }
        sendResponse({ ok: true, downloadId });
      },
    );

    return true;
  },
);
