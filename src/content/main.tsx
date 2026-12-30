import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import buttonStyles from './button.css?inline';
import { detectPlatform, findVideoTargets } from './detect';
import { DownloadButton } from './DownloadButton';
import type { VideoTarget } from './types';

const HOST_ATTR = 'data-tgvd-host';
const SCAN_DEBOUNCE_MS = 120;

type MountedEntry = {
  target: VideoTarget;
  host: HTMLElement;
  root: Root;
  restorePosition?: () => void;
};

const mounted = new Map<HTMLElement, MountedEntry>();
const mountedParents = new Set<HTMLElement>();

function isOwnNode(node: Node | null): boolean {
  if (!node) return false;
  const el = node instanceof Element ? node : node.parentElement;
  return Boolean(el?.closest(`[${HOST_ATTR}]`));
}

function unmountEntry(keyElement: HTMLElement): void {
  const entry = mounted.get(keyElement);
  if (!entry) return;

  mounted.delete(keyElement);
  mountedParents.delete(entry.target.mountParent);
  entry.root.unmount();
  entry.host.remove();
  entry.restorePosition?.();
}

function mountTarget(target: VideoTarget): void {
  if (mounted.has(target.keyElement)) return;
  if (mountedParents.has(target.mountParent)) return;
  if (target.mountParent.querySelector(`:scope > [${HOST_ATTR}]`)) return;

  let restorePosition: (() => void) | undefined;
  if (target.variant !== 'viewer') {
    const computed = window.getComputedStyle(target.mountParent);
    if (computed.position === 'static') {
      const prevInline = target.mountParent.style.position;
      target.mountParent.style.position = 'relative';
      restorePosition = () => {
        if (target.mountParent.isConnected) {
          target.mountParent.style.position = prevInline;
        }
      };
    }
  }

  const host = document.createElement('div');
  host.setAttribute(HOST_ATTR, '1');
  host.setAttribute('data-variant', target.variant);

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = buttonStyles;

  const container = document.createElement('div');
  shadow.append(styleEl, container);

  target.mountParent.appendChild(host);

  const root = createRoot(container);
  root.render(
    <StrictMode>
      <DownloadButton target={target} />
    </StrictMode>,
  );

  mounted.set(target.keyElement, { target, host, root, restorePosition });
  mountedParents.add(target.mountParent);
}

function scan(): void {
  const platform = detectPlatform();
  if (!platform) return;

  const targets = findVideoTargets(platform);
  const targetMap = new Map(targets.map((t) => [t.keyElement, t]));

  for (const [keyEl, entry] of Array.from(mounted.entries())) {
    const latest = targetMap.get(keyEl);
    const protectionChanged = latest !== undefined && Boolean(latest.protected) !== Boolean(entry.target.protected);
    const stale =
      !keyEl.isConnected ||
      !entry.host.isConnected ||
      !latest ||
      protectionChanged;
    if (stale) {
      unmountEntry(keyEl);
    }
  }

  for (const target of targets) {
    mountTarget(target);
  }
}

function start(): void {
  let timer: number | null = null;
  let rafId: number | null = null;

  const scheduleScan = () => {
    if (timer !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        scan();
      });
    }, SCAN_DEBOUNCE_MS);
  };

  scan();

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (!isOwnNode(mutation.target)) {
        scheduleScan();
        return;
      }
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'src'],
  });
}

// Guard against duplicate script execution
const globalFlag = '__tgvdInitialized__';
if (!(window as unknown as Record<string, unknown>)[globalFlag]) {
  (window as unknown as Record<string, unknown>)[globalFlag] = true;
  if (document.body) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
}
