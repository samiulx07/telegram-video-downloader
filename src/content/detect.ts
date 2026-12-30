import type {
  Platform,
  ResolvedVideoSource,
  TargetProtectionStatus,
  VideoTarget,
} from './types';

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif|svg)(?:$|[?#])/i;

export function detectPlatform(): Platform | null {
  const { hostname, pathname } = window.location;

  if (hostname === 'webk.telegram.org' || pathname === '/k' || pathname.startsWith('/k/')) {
    return 'web-k';
  }
  if (hostname === 'weba.telegram.org' || pathname === '/a' || pathname.startsWith('/a/')) {
    return 'web-a';
  }

  // Fallback DOM check if Telegram serves Web K or Web A at root path
  if (document.querySelector('#column-center, .bubbles-inner')) {
    return 'web-k';
  }
  if (document.querySelector('#MiddleColumn, .MessageList')) {
    return 'web-a';
  }

  return null;
}

function isElementVisible(el: HTMLElement | null): boolean {
  if (!el) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isLikelyNonVideoUrl(url: string): boolean {
  if (url === 'about:blank' || url === '#') return true;
  if (url.startsWith('data:image/')) return true;
  if (url.startsWith('blob:') || url.includes('/stream/') || url.includes('/hls/') || url.includes('/hls_stream/') || url.includes('/hls_quality_file/') || url.includes('/progressive/')) {
    return false;
  }
  try {
    const pageUrl = new URL(window.location.href);
    const parsed = new URL(url, pageUrl);
    if (
      parsed.origin === pageUrl.origin &&
      parsed.pathname === pageUrl.pathname
    ) {
      return true;
    }
  } catch {
    return true;
  }
  return IMAGE_EXT_RE.test(url);
}

function isGifContainerWebK(el: HTMLElement): boolean {
  if (el.classList.contains('media-gif-wrapper') || el.querySelector('.media-gif-wrapper')) {
    return true;
  }
  const timeBadge = el.querySelector('.video-time');
  return timeBadge?.textContent?.trim().toUpperCase() === 'GIF';
}

function isGifContainerWebA(el: HTMLElement): boolean {
  const badge = el.querySelector('.message-media-duration');
  return badge?.textContent?.trim().toUpperCase() === 'GIF';
}

function hasVisibleSpoiler(el: HTMLElement): boolean {
  const spoiler = el.querySelector<HTMLElement>('.media-spoiler, .spoiler-container');
  return spoiler !== null && isElementVisible(spoiler);
}

function getProtectionReasonWebK(el: HTMLElement, isViewer: boolean): string | null {
  if (isViewer) {
    const viewer = el.classList.contains('media-viewer-whole')
      ? el
      : el.closest<HTMLElement>('.media-viewer-whole');
    // Web K toggles .no-forwards strictly from options.cantDownload on the viewer root;
    // do not infer protection from hidden toolbar buttons (which may be hidden for unrelated UI states).
    if (viewer?.classList.contains('no-forwards')) {
      return 'web-k: media-viewer-whole.no-forwards';
    }
    return null;
  }

  // Scope strictly to the target's own message bubble, never unrelated ancestor containers
  const bubble = el.closest<HTMLElement>('.bubble');
  if (bubble?.classList.contains('no-forwards')) {
    return 'web-k: target .bubble.no-forwards';
  }

  return null;
}

function getProtectionReasonWebA(el: HTMLElement, isViewer: boolean): string | null {
  if (isViewer) {
    const viewer = el.id === 'MediaViewer' ? el : el.closest<HTMLElement>('#MediaViewer');
    if (!viewer) return null;
    // Only inspect the active slide — never fall back to the whole viewer where neighbor slides live
    const activeSlide = viewer.querySelector<HTMLElement>('.MediaViewerSlide--active');
    if (!activeSlide) return null;
    if (activeSlide.classList.contains('is-protected')) {
      return 'web-a: active viewer slide .is-protected';
    }
    if (
      activeSlide.querySelector(
        ':scope > .MediaViewerContent .VideoPlayer .protector, .VideoPlayer .protector',
      )
    ) {
      return 'web-a: active viewer slide .protector overlay';
    }
    return null;
  }

  // Scope strictly to the target's own Message container, never unrelated outer containers
  const ownMessage = el.closest<HTMLElement>('.Message.message-list-item, .Message');
  if (ownMessage?.classList.contains('is-protected')) {
    return 'web-a: target .Message.is-protected';
  }

  // Scope overlay check strictly to this media element's own wrapper (not nested/sibling elements)
  if (el.querySelector(':scope > .protector, :scope > .video-wrapper > .protector')) {
    return 'web-a: target media .protector overlay';
  }

  return null;
}

export function inspectTargetProtection(target: VideoTarget): TargetProtectionStatus {
  if (!target.keyElement.isConnected) {
    return { state: 'stale', reason: 'target element disconnected' };
  }

  const isViewer = target.variant === 'viewer';
  if (isViewer) {
    if (target.platform === 'web-k' && !target.keyElement.classList.contains('active')) {
      return { state: 'stale', reason: 'web-k viewer closed' };
    }
    if (target.platform === 'web-a' && !target.keyElement.querySelector('.MediaViewerSlide--active')) {
      return { state: 'stale', reason: 'web-a viewer has no active slide' };
    }
  }

  const reason =
    target.platform === 'web-k'
      ? getProtectionReasonWebK(target.keyElement, isViewer)
      : getProtectionReasonWebA(target.keyElement, isViewer);

  return reason ? { state: 'protected', reason } : { state: 'allowed', reason: null };
}

export function getProtectionReason(target: VideoTarget): string | null {
  const status = inspectTargetProtection(target);
  return status.state === 'protected' ? status.reason : null;
}

function isProtectedWebK(el: HTMLElement, isViewer: boolean): boolean {
  return getProtectionReasonWebK(el, isViewer) !== null;
}

function isProtectedWebA(el: HTMLElement, isViewer: boolean): boolean {
  return getProtectionReasonWebA(el, isViewer) !== null;
}

export function isTargetProtected(target: VideoTarget): boolean {
  return inspectTargetProtection(target).state === 'protected';
}

function findActiveViewerVideoWebK(viewer: HTMLElement): HTMLVideoElement | null {
  const moversRoot = viewer.querySelector<HTMLElement>('.media-viewer-movers');
  if (moversRoot) {
    // Prefer the settled active slide wrapper, avoiding outgoing slides still marked .moving
    for (const slide of Array.from(moversRoot.querySelectorAll<HTMLElement>('.media-viewer-mover-wrapper.is-open'))) {
      if (!slide.querySelector('.media-viewer-mover.moving')) {
        const video = slide.querySelector<HTMLVideoElement>('video');
        if (video) return video;
      }
    }
    const staticMoverVideo = moversRoot.querySelector<HTMLVideoElement>('.media-viewer-mover:not(.moving) video');
    if (staticMoverVideo) return staticMoverVideo;
  }

  const movers = Array.from(viewer.querySelectorAll<HTMLElement>('.media-viewer-mover'));
  // Non-ready neighbor slides use visibility: hidden in Web K
  const visibleMovers = movers.filter((mover) => mover.style.visibility !== 'hidden');
  for (let i = visibleMovers.length - 1; i >= 0; i -= 1) {
    const video = visibleMovers[i].querySelector<HTMLVideoElement>('video');
    if (video) return video;
  }
  return viewer.querySelector<HTMLVideoElement>('.media-viewer-aspecter video, video');
}

function findVideoTargetsWebK(): VideoTarget[] {
  const targets: VideoTarget[] = [];
  const seen = new Set<HTMLElement>();

  const pushTarget = (target: VideoTarget) => {
    if (seen.has(target.keyElement)) return;
    seen.add(target.keyElement);
    targets.push(target);
  };

  // 1. Regular video bubbles (.bubble.video:not(.is-album) .attachment, plus fallback for bubbles containing video.media-video / non-GIF .video-time)
  const videoAttachments = document.querySelectorAll<HTMLElement>(
    '.bubble.video:not(.is-album) .attachment, .bubble:not(.is-album) .attachment',
  );
  for (const el of videoAttachments) {
    if (el.closest('.avatar, .webpage-preview, .media-sticker-wrapper, .is-paid')) continue;
    if (el.querySelector('.media-round')) continue;
    const isVideoBubble = el.closest('.bubble.video') !== null;
    const hasVideoTag = el.querySelector('video') !== null;
    const timeText = el.querySelector('.video-time')?.textContent?.trim();
    const hasVideoBadge = Boolean(timeText) && timeText!.toUpperCase() !== 'GIF';
    if (!isVideoBubble && !hasVideoTag && !hasVideoBadge) continue;
    if (isGifContainerWebK(el)) continue;
    if (hasVisibleSpoiler(el)) continue;

    pushTarget({
      keyElement: el,
      mountParent: el,
      variant: 'video',
      platform: 'web-k',
      protected: isProtectedWebK(el, false),
    });
  }

  // 2. Album video items
  const albumItems = document.querySelectorAll<HTMLElement>('.bubble.is-album .album-item');
  for (const el of albumItems) {
    if (el.closest('.avatar, .is-paid')) continue;
    const hasVideoTag = el.querySelector('video') !== null;
    const timeText = el.querySelector('.video-time')?.textContent?.trim();
    const isVideoItem = hasVideoTag || (Boolean(timeText) && timeText!.toUpperCase() !== 'GIF');
    if (!isVideoItem) continue;
    if (isGifContainerWebK(el)) continue;
    if (hasVisibleSpoiler(el)) continue;

    pushTarget({
      keyElement: el,
      mountParent: el,
      variant: 'video',
      platform: 'web-k',
      protected: isProtectedWebK(el, false),
    });
  }

  // 3. Round video messages (video notes / telescopes)
  const roundVideos = document.querySelectorAll<HTMLElement>('.media-round');
  for (const el of roundVideos) {
    if (el.closest('.avatar, .is-paid')) continue;
    if (hasVisibleSpoiler(el)) continue;

    // Mount outside the circular overflow-hidden mask so the button isn't clipped
    const mountParent = el.closest<HTMLElement>('.attachment, .bubble-content') ?? el.parentElement ?? el;
    pushTarget({
      keyElement: el,
      mountParent,
      variant: 'round',
      platform: 'web-k',
      protected: isProtectedWebK(el, false),
    });
  }

  // 4. Fullscreen Media Viewer
  const viewer = document.querySelector<HTMLElement>('.media-viewer-whole.active');
  if (viewer) {
    const activeVideo = findActiveViewerVideoWebK(viewer);
    if (activeVideo && !activeVideo.closest('.media-gif-wrapper')) {
      pushTarget({
        keyElement: viewer,
        mountParent: viewer,
        variant: 'viewer',
        platform: 'web-k',
        protected: isProtectedWebK(viewer, true),
      });
    }
  }

  return targets;
}

function findVideoTargetsWebA(): VideoTarget[] {
  const targets: VideoTarget[] = [];
  const seen = new Set<HTMLElement>();

  const pushTarget = (target: VideoTarget) => {
    if (seen.has(target.keyElement)) return;
    seen.add(target.keyElement);
    targets.push(target);
  };

  // 1. Standard video messages & album videos (supports both current data-testid and fallback .media-inner markup)
  const messageVideos = document.querySelectorAll<HTMLElement>(
    '[data-testid="message-video"], .Message .media-inner, .message-list-item .media-inner',
  );
  for (const el of messageVideos) {
    if (el.classList.contains('RoundVideo') || el.closest('.RoundVideo')) continue;
    if (el.closest('.Avatar, .avatar, .Sticker, .AnimatedSticker, .sponsored-message, .file-preview')) continue;
    const isExplicitVideo = el.getAttribute('data-testid') === 'message-video';
    if (!isExplicitVideo) {
      const hasVideoTag = el.querySelector('video') !== null;
      const durationText = el.querySelector('.message-media-duration')?.textContent?.trim();
      const hasDurationBadge = Boolean(durationText) && durationText!.toUpperCase() !== 'GIF';
      if (!hasVideoTag && !hasDurationBadge) continue;
    }
    if (isGifContainerWebA(el)) continue;
    if (hasVisibleSpoiler(el)) continue;

    pushTarget({
      keyElement: el,
      mountParent: el,
      variant: 'video',
      platform: 'web-a',
      protected: isProtectedWebA(el, false),
    });
  }

  // 2. Round video messages (video notes)
  const roundVideos = document.querySelectorAll<HTMLElement>('.RoundVideo.media-inner, .RoundVideo');
  for (const el of roundVideos) {
    if (el.closest('.Avatar, .avatar')) continue;
    if (hasVisibleSpoiler(el)) continue;

    const mountParent = el.parentElement ?? el;
    pushTarget({
      keyElement: el,
      mountParent,
      variant: 'round',
      platform: 'web-a',
      protected: isProtectedWebA(el, false),
    });
  }

  // 3. Fullscreen Media Viewer
  const viewer = document.querySelector<HTMLElement>('#MediaViewer');
  if (viewer) {
    const activeSlide = viewer.querySelector<HTMLElement>('.MediaViewerSlide--active');
    const activePlayer = activeSlide?.querySelector<HTMLElement>('.VideoPlayer');
    if (activePlayer?.querySelector('video')) {
      pushTarget({
        keyElement: viewer,
        mountParent: viewer,
        variant: 'viewer',
        platform: 'web-a',
        protected: isProtectedWebA(viewer, true),
      });
    }
  }

  return targets;
}

export function findVideoTargets(platform: Platform): VideoTarget[] {
  return platform === 'web-k' ? findVideoTargetsWebK() : findVideoTargetsWebA();
}

function getBestVideoUrl(video: HTMLVideoElement): string | null {
  const candidates: string[] = [];

  if (video.currentSrc) candidates.push(video.currentSrc);
  const directSrc = video.getAttribute('src');
  if (directSrc) candidates.push(video.src || directSrc);

  for (const source of Array.from(video.querySelectorAll('source'))) {
    const attrSrc = source.getAttribute('src');
    if (attrSrc) candidates.push(source.src || attrSrc);
  }

  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (isLikelyNonVideoUrl(trimmed)) continue;
    return trimmed;
  }

  return null;
}

export function isTargetLoadingMedia(target: VideoTarget): boolean {
  const el = target.keyElement;
  if (!el.isConnected) return false;
  const loader = el.querySelector<HTMLElement>('.preloader-container, .media-loading, .message-transfer-progress');
  if (loader && isElementVisible(loader)) return true;
  const videoEl =
    target.variant === 'viewer'
      ? target.platform === 'web-k'
        ? findActiveViewerVideoWebK(el)
        : el.querySelector<HTMLVideoElement>('.MediaViewerSlide--active .VideoPlayer video')
      : el.querySelector<HTMLVideoElement>('video');
  return Boolean(videoEl && videoEl.readyState < 1 && getBestVideoUrl(videoEl));
}

export function getVideoDiagnostics(target: VideoTarget): {
  hasVideoElement: boolean;
  readyState: number | null;
  hasLoadingIndicator: boolean;
} {
  const el = target.keyElement;
  const videoEl =
    target.variant === 'viewer'
      ? target.platform === 'web-k'
        ? findActiveViewerVideoWebK(el)
        : el.querySelector<HTMLVideoElement>('.MediaViewerSlide--active .VideoPlayer video')
      : el.querySelector<HTMLVideoElement>('video');
  const loader = el.querySelector<HTMLElement>('.preloader-container, .media-loading, .message-transfer-progress');
  return {
    hasVideoElement: Boolean(videoEl),
    readyState: videoEl ? videoEl.readyState : null,
    hasLoadingIndicator: Boolean(loader && isElementVisible(loader)),
  };
}

/**
 * Briefly waits for a video element/source to populate when Telegram is already loading playback
 * (or up to timeoutMs when waitEvenIfIdle is true in Force Download mode).
 * Never alters Telegram's UI or clicks anything on the user's behalf.
 */
export function waitForVideoSource(
  target: VideoTarget,
  timeoutMs = 6000,
  waitEvenIfIdle = false,
): Promise<ResolvedVideoSource | null> {
  const immediate = resolveVideoSource(target);
  if (immediate) return Promise.resolve(immediate);
  if (!target.keyElement.isConnected) {
    return Promise.resolve(null);
  }
  if (!waitEvenIfIdle && !isTargetLoadingMedia(target)) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let done = false;
    const finish = (source: ResolvedVideoSource | null) => {
      if (done) return;
      done = true;
      observer.disconnect();
      window.clearTimeout(timer);
      resolve(source);
    };

    const observer = new MutationObserver(() => {
      if (!target.keyElement.isConnected) {
        finish(null);
        return;
      }
      if (inspectTargetProtection(target).state === 'protected') {
        finish(null);
        return;
      }
      const next = resolveVideoSource(target);
      if (next) finish(next);
    });

    observer.observe(target.keyElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });

    const timer = window.setTimeout(() => finish(resolveVideoSource(target)), timeoutMs);
  });
}

function extractFilenameHintFromDom(el: HTMLElement): string | undefined {
  const container = el.closest('.bubble, .message-content, .Message');
  if (!container) return undefined;
  const nameEl = container.querySelector<HTMLElement>('.document-name, .file-title');
  if (!nameEl) return undefined;

  // Web K MiddleEllipsisElement and Web A File store the full untruncated name in `title`
  const titleEl = nameEl.querySelector<HTMLElement>('[title]') ?? nameEl;
  const title = titleEl.getAttribute('title');
  if (title && title.trim()) {
    return title;
  }

  const text = nameEl.textContent?.trim();
  return text || undefined;
}

function extractMetadataFromUrl(url: string): {
  filenameHint?: string;
  mimeHint?: string;
  sizeHint?: number;
} {
  // Web K stream/, document/, hls/, and hls_stream/ URLs embed JSON metadata after the segment
  const match = /\/(?:stream|document|hls|hls_stream)\/([^?#]+)/.exec(url);
  if (match) {
    try {
      const parsed = JSON.parse(decodeURIComponent(match[1])) as {
        fileName?: unknown;
        mimeType?: unknown;
        size?: unknown;
      };
      return {
        filenameHint: typeof parsed.fileName === 'string' && parsed.fileName ? parsed.fileName : undefined,
        mimeHint: typeof parsed.mimeType === 'string' && parsed.mimeType ? parsed.mimeType : undefined,
        sizeHint: typeof parsed.size === 'number' && Number.isFinite(parsed.size) && parsed.size > 0
          ? parsed.size
          : undefined,
      };
    } catch {
      // Ignore malformed JSON segments
    }
  }

  // Web A progressive URLs may include fileSize and mimeType query parameters
  try {
    const parsedUrl = new URL(url, window.location.href);
    const fileSizeParam = parsedUrl.searchParams.get('fileSize');
    const mimeTypeParam = parsedUrl.searchParams.get('mimeType');
    const sizeNum = fileSizeParam ? Number(fileSizeParam) : NaN;
    return {
      mimeHint: mimeTypeParam || undefined,
      sizeHint: Number.isFinite(sizeNum) && sizeNum > 0 ? sizeNum : undefined,
    };
  } catch {
    return {};
  }
}

export function resolveVideoSource(target: VideoTarget): ResolvedVideoSource | null {
  let videoEl: HTMLVideoElement | null = null;

  if (target.variant === 'viewer') {
    if (target.platform === 'web-k') {
      videoEl = findActiveViewerVideoWebK(target.keyElement);
    } else {
      videoEl =
        target.keyElement.querySelector<HTMLVideoElement>('.MediaViewerSlide--active .VideoPlayer video') ??
        target.keyElement.querySelector<HTMLVideoElement>('.VideoPlayer video');
    }
  } else {
    videoEl = target.keyElement.querySelector<HTMLVideoElement>('video');
  }

  if (!videoEl) return null;

  const url = getBestVideoUrl(videoEl);
  if (!url) return null;

  const urlMeta = extractMetadataFromUrl(url);
  const filenameHint = urlMeta.filenameHint ?? extractFilenameHintFromDom(target.keyElement);

  return {
    url,
    filenameHint,
    mimeHint: urlMeta.mimeHint,
    sizeHint: urlMeta.sizeHint,
    videoElement: videoEl,
  };
}
