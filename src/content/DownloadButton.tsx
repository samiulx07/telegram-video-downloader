import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Download, Loader2, Lock, Zap } from 'lucide-react';
import {
  getVideoDiagnostics,
  inspectTargetProtection,
  isTargetLoadingMedia,
  resolveVideoSource,
  waitForVideoSource,
} from './detect';
import { DownloadError, downloadVideo, type DownloadMode } from './download';
import type { DownloadErrorCode, DownloadProgress, VideoTarget } from './types';

type ButtonState = 'idle' | 'loading' | 'done' | 'error';

type Props = {
  target: VideoTarget;
};

const DONE_RESET_MS = 2000;
const ERROR_RESET_MS = 4500;
const PROTECTED_MSG = 'Protected by Telegram — saving is disabled in this chat';
const FORCE_PROTECTED_MSG =
  'This video is protected by Telegram. Force Download cannot override this restriction.';

function stopBubbleEvent(e: React.SyntheticEvent) {
  e.stopPropagation();
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(0.1, bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DownloadButton({ target }: Props) {
  const [state, setState] = useState<ButtonState>('idle');
  const [activeMode, setActiveMode] = useState<DownloadMode>('normal');
  const [progress, setProgress] = useState<DownloadProgress>({ loaded: 0 });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<DownloadErrorCode | null>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const scheduleReset = (delayMs: number) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setState('idle');
        setProgress({ loaded: 0 });
        setErrorMsg(null);
        setErrorCode(null);
      }
    }, delayMs);
  };

  const runDownload = async (mode: DownloadMode, e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    if (busyRef.current) return;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    // Always re-evaluate live DOM protection state on click — never trust the mount-time snapshot
    const liveStatus = inspectTargetProtection(target);
    if (liveStatus.state === 'stale') {
      console.info('[TGVD] Target element is stale or detached:', {
        mode,
        code: 'stale' satisfies DownloadErrorCode,
        platform: target.platform,
        variant: target.variant,
        reason: liveStatus.reason,
      });
      if (mountedRef.current) {
        setState('error');
        setErrorCode('stale');
        setErrorMsg('Video element changed — try again');
        scheduleReset(ERROR_RESET_MS);
      }
      return;
    }

    if (liveStatus.state === 'protected') {
      console.info('[TGVD] Download blocked by Telegram content protection:', {
        mode,
        code: 'protected' satisfies DownloadErrorCode,
        platform: target.platform,
        variant: target.variant,
        reason: liveStatus.reason,
      });
      if (mountedRef.current) {
        setState('error');
        setErrorCode('protected');
        setErrorMsg(mode === 'force' ? FORCE_PROTECTED_MSG : PROTECTED_MSG);
        scheduleReset(ERROR_RESET_MS);
      }
      return;
    }

    let source = resolveVideoSource(target);
    const shouldWait = mode === 'force' || isTargetLoadingMedia(target);
    if (!source && shouldWait) {
      busyRef.current = true;
      if (mountedRef.current) {
        setActiveMode(mode);
        setState('loading');
        setProgress({ loaded: 0 });
        setErrorMsg(null);
        setErrorCode(null);
      }
      source = await waitForVideoSource(target, mode === 'force' ? 8000 : 6000, mode === 'force');
      const postWaitStatus = inspectTargetProtection(target);
      if (postWaitStatus.state !== 'allowed') {
        busyRef.current = false;
        if (mountedRef.current) {
          setState('error');
          setErrorCode(postWaitStatus.state);
          setErrorMsg(
            postWaitStatus.state === 'protected'
              ? mode === 'force'
                ? FORCE_PROTECTED_MSG
                : PROTECTED_MSG
              : 'Video element changed — try again',
          );
          scheduleReset(ERROR_RESET_MS);
        }
        return;
      }
    }

    if (!source) {
      busyRef.current = false;
      console.info('[TGVD] Video source not loaded yet:', {
        mode,
        code: 'source-unavailable' satisfies DownloadErrorCode,
        platform: target.platform,
        variant: target.variant,
        ...getVideoDiagnostics(target),
      });
      if (mountedRef.current) {
        setState('error');
        setErrorCode('source-unavailable');
        setErrorMsg('Video source not loaded yet — play or open video first');
        scheduleReset(ERROR_RESET_MS);
      }
      return;
    }

    const sourceKind = source.url.includes('/hls/')
      ? 'hls'
      : source.url.includes('/hls_quality_file/')
        ? 'hls_quality_file'
        : source.url.includes('/hls_stream/')
          ? 'hls_stream'
          : source.url.includes('/stream/')
            ? 'stream'
            : source.url.includes('/progressive/')
              ? 'progressive'
              : source.url.includes('/document/')
                ? 'document'
                : source.url.startsWith('blob:')
                  ? 'blob'
                  : 'direct';
    console.info('[TGVD] Starting download:', {
      mode,
      platform: target.platform,
      variant: target.variant,
      sourceKind,
      hasFilenameHint: Boolean(source.filenameHint),
      sizeHint: source.sizeHint ?? null,
    });

    busyRef.current = true;
    if (mountedRef.current) {
      setActiveMode(mode);
      setState('loading');
      setProgress({ loaded: 0, total: source.sizeHint });
      setErrorMsg(null);
      setErrorCode(null);
    }

    try {
      const outcome = await downloadVideo(
        source,
        ({ loaded, total }) => {
          if (!mountedRef.current) return;
          setProgress({ loaded, total });
        },
        {
          mode,
          reResolveSource: () =>
            inspectTargetProtection(target).state === 'allowed'
              ? resolveVideoSource(target)
              : null,
        },
      );

      if (!mountedRef.current) return;
      if (outcome === 'cancelled') {
        setState('idle');
        setProgress({ loaded: 0 });
      } else {
        setState('done');
        setProgress({ loaded: 0 });
        scheduleReset(DONE_RESET_MS);
      }
    } catch (err) {
      const code: DownloadErrorCode = err instanceof DownloadError ? err.code : 'network-auth';
      const message = err instanceof DownloadError ? err.message : 'Download failed';
      console.warn('[TGVD] Download failed:', {
        mode,
        code,
        platform: target.platform,
        variant: target.variant,
        message,
      });
      if (!mountedRef.current) return;
      setState('error');
      setErrorCode(code);
      setProgress({ loaded: 0 });
      setErrorMsg(message);
      scheduleReset(ERROR_RESET_MS);
    } finally {
      busyRef.current = false;
    }
  };

  const hasTotal = Boolean(progress.total && progress.total > 0);
  const percent =
    state === 'loading'
      ? hasTotal
        ? Math.min(100, Math.round((progress.loaded / progress.total!) * 100))
        : progress.loaded === 0
          ? 0
          : null
      : null;

  const loadingLabel = percent !== null ? `${percent}%` : formatSize(progress.loaded);
  const isProtected = Boolean(target.protected);
  const modeLabel = activeMode === 'force' ? 'Force downloading' : 'Downloading';

  const primaryTitle =
    state === 'loading'
      ? hasTotal && progress.loaded > 0
        ? `${modeLabel} ${percent}% (${formatSize(progress.loaded)} / ${formatSize(progress.total!)})`
        : hasTotal
          ? `${modeLabel} 0% (${formatSize(progress.total!)})`
          : progress.loaded > 0
            ? `${modeLabel} (${formatSize(progress.loaded)})`
            : `${modeLabel} 0%`
      : state === 'done'
        ? 'Download saved'
        : state === 'error'
          ? errorMsg ?? 'Download failed'
          : isProtected
            ? PROTECTED_MSG
            : 'Download video';

  const forceTitle = isProtected
    ? FORCE_PROTECTED_MSG
    : 'Force Download (extra retries & fallback methods)';

  return (
    <div
      className="tgvd-wrap"
      onPointerDown={stopBubbleEvent}
      onMouseDown={stopBubbleEvent}
      onMouseUp={stopBubbleEvent}
      onTouchStart={stopBubbleEvent}
      onDoubleClick={stopBubbleEvent}
      onContextMenu={stopBubbleEvent}
    >
      <div className="tgvd-actions">
        {state !== 'loading' && (
          <button
            type="button"
            className="tgvd-btn tgvd-btn-force"
            data-state="idle"
            data-protected={isProtected ? 'true' : undefined}
            aria-label={forceTitle}
            title={forceTitle}
            onClick={(e) => void runDownload('force', e)}
          >
            <span className="tgvd-content">
              <Zap size={13} strokeWidth={2.2} />
            </span>
          </button>
        )}
        <button
          type="button"
          className="tgvd-btn"
          data-state={state}
          data-error-code={state === 'error' ? errorCode ?? undefined : undefined}
          data-protected={isProtected ? 'true' : undefined}
          aria-label={primaryTitle}
          aria-busy={state === 'loading'}
          title={primaryTitle}
          onClick={(e) => void runDownload('normal', e)}
        >
          {state === 'loading' && percent !== null && (
            <span className="tgvd-bar" style={{ width: `${percent}%` }} aria-hidden="true" />
          )}
          <span className="tgvd-content">
            {state === 'loading' && (
              <>
                <Loader2 size={14} strokeWidth={2.25} className="tgvd-spin" />
                <span className="tgvd-percent">{loadingLabel}</span>
              </>
            )}
            {state === 'done' && <Check size={15} strokeWidth={2.4} />}
            {state === 'error' && <AlertCircle size={15} strokeWidth={2.2} />}
            {state === 'idle' &&
              (isProtected ? (
                <Lock size={14} strokeWidth={2.2} />
              ) : (
                <Download size={15} strokeWidth={2.2} />
              ))}
          </span>
        </button>
      </div>
      {state === 'error' && errorMsg && (
        <div className="tgvd-tooltip" role="alert">
          {errorMsg}
        </div>
      )}
    </div>
  );
}
