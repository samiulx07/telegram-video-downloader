import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Download, Loader2, Lock } from 'lucide-react';
import { isTargetProtected, resolveVideoSource } from './detect';
import { DownloadError, downloadVideo } from './download';
import type { DownloadProgress, VideoTarget } from './types';

type ButtonState = 'idle' | 'loading' | 'done' | 'error';

type Props = {
  target: VideoTarget;
};

const DONE_RESET_MS = 2000;
const ERROR_RESET_MS = 4000;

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
  const [progress, setProgress] = useState<DownloadProgress>({ loaded: 0 });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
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
      }
    }, delayMs);
  };

  const handleClick = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    if (busyRef.current) return;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (target.protected || isTargetProtected(target)) {
      if (mountedRef.current) {
        setState('error');
        setErrorMsg("Protected by Telegram — saving is disabled in this chat");
        scheduleReset(ERROR_RESET_MS);
      }
      return;
    }

    const source = resolveVideoSource(target);
    if (!source) {
      if (mountedRef.current) {
        setState('error');
        setErrorMsg('Play or open video first');
        scheduleReset(ERROR_RESET_MS);
      }
      return;
    }

    busyRef.current = true;
    if (mountedRef.current) {
      setState('loading');
      setProgress({ loaded: 0, total: source.sizeHint });
      setErrorMsg(null);
    }

    try {
      const outcome = await downloadVideo(source, ({ loaded, total }) => {
        if (!mountedRef.current) return;
        setProgress({ loaded, total });
      });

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
      if (!mountedRef.current) return;
      const message = err instanceof DownloadError ? err.message : 'Download failed';
      setState('error');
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

  const loadingLabel =
    percent !== null ? `${percent}%` : formatSize(progress.loaded);

  const isProtected = Boolean(target.protected);

  const title =
    state === 'loading'
      ? hasTotal && progress.loaded > 0
        ? `Downloading ${percent}% (${formatSize(progress.loaded)} / ${formatSize(progress.total!)})`
        : hasTotal
          ? `Downloading 0% (${formatSize(progress.total!)})`
          : progress.loaded > 0
            ? `Downloading (${formatSize(progress.loaded)})`
            : 'Downloading 0%'
      : state === 'done'
        ? 'Download saved'
        : state === 'error'
          ? errorMsg ?? 'Download failed'
          : isProtected
            ? "Protected by Telegram — saving is disabled in this chat"
            : 'Download video';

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
      <button
        type="button"
        className="tgvd-btn"
        data-state={state}
        data-protected={isProtected ? 'true' : undefined}
        aria-label={title}
        aria-busy={state === 'loading'}
        title={title}
        onClick={handleClick}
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
      {state === 'error' && errorMsg && (
        <div className="tgvd-tooltip" role="alert">
          {errorMsg}
        </div>
      )}
    </div>
  );
}
