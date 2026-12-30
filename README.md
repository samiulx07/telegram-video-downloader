# Telegram Video Downloader

A minimal Chrome Extension (Manifest V3) built with **TypeScript, React, Vite, and Lucide Icons** that does one thing: adds a clean **Download** button to accessible video messages in Telegram Web.

No popup dashboard, no settings page, no media library, no filters, no tracking, no external servers, and no Telegram API credentials required.

## Supported Telegram Web Versions

| Client | URLs | Support |
| --- | --- | --- |
| **Telegram Web K** | `https://web.telegram.org/k/*`, `https://webk.telegram.org/*` | Regular videos, album videos, round video messages (video notes), and Media Viewer videos |
| **Telegram Web A** | `https://web.telegram.org/a/*`, `https://weba.telegram.org/*` | Regular videos, album videos, round video messages (video notes), and Media Viewer videos |

Both public and private chats/groups/channels you can already access are supported. Dynamically loaded messages and infinite scrolling are handled via a debounced `MutationObserver`.

## Features

- Adds a compact translucent **Download** button (top-right corner of videos and round video notes; below the top bar inside the fullscreen Media Viewer) using a Lucide icon.
- Prevents duplicate buttons when Telegram re-renders or recycles DOM nodes, and cleans up detached buttons automatically as you scroll.
- Preserves original filenames (from Telegram Web K `stream/` metadata, nearby document names, or `Content-Disposition` headers) and highest available stream quality (including selecting the highest-bandwidth variant for Web K HLS playlists).
- Never downloads thumbnails, posters, images, or GIF previews.
- Supports large video files:
  - Files **over 100 MB** stream chunk-by-chunk directly to disk via the File System Access API (`showSaveFilePicker`) when available, keeping memory usage minimal.
  - Smaller files (or browsers/contexts without `showSaveFilePicker`) buffer into a `Blob` and trigger download through the Chrome Downloads API (`chrome.downloads.download`), with an `<a download>` fallback for page-origin `blob:` URLs.
- Shows a minimal loading spinner with percentage progress while downloading, a brief checkmark on completion, and a concise error tooltip if downloading fails.
- Retries transient chunk failures up to 3 times with backoff.
- Respects Telegram's **protected-content / no-forwards** restrictions: no Download button is injected on protected messages or protected Media Viewer items, and clicks re-check protection status before downloading.

## Permissions & Privacy

This extension requests **only one permission**:

- `downloads` — used by the background service worker to trigger Chrome's native download manager.

Content scripts only run on:

- `https://web.telegram.org/*`
- `https://webk.telegram.org/*`
- `https://weba.telegram.org/*`

No data is collected, stored, or transmitted outside your browser. Authenticated media requests stay strictly inside the open Telegram Web tab (`credentials: 'same-origin'`) without reading or exposing Telegram session credentials.

## Build from Source

Requirements: **Node.js 18+** and **npm**.

```bash
npm install
npm run build
```

This runs TypeScript type-checking (`tsc --noEmit`) and builds the unpacked extension into `dist/`:

- `dist/manifest.json`
- `dist/background.js`
- `dist/content.js` (self-contained IIFE bundle with Shadow DOM styles)
- `dist/icons/icon{16,48,128}.png`

## Install in Chrome (Developer Mode)

1. Run `npm install && npm run build` (or use the already-built `dist/` folder).
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** using the toggle in the top-right corner.
4. Click **Load unpacked**.
5. Select the `dist` folder inside this project (`tg-downloader/dist`).
6. Open [Telegram Web K](https://web.telegram.org/k/) or [Telegram Web A](https://web.telegram.org/a/) and refresh the tab if it was already open.

## Known Limitations

- **Original filename on Web A inline videos:** Telegram Web K embeds the exact `fileName` inside its `stream/`, `document/`, and `hls/` URLs, and document rows expose the full filename via DOM `title`. Telegram Web A's `progressive/` inline video URLs and responses do not include `fileName` or `Content-Disposition`, so inline Web A videos fall back to `telegram-video-<documentId>.<ext>` unless the filename appears in the DOM.
- **Videos that have not loaded yet:** If autoplay is disabled in Telegram Web settings, Telegram renders only a thumbnail until you play or open the video. Clicking Download before `<video>` loads shows *"Play or open video first"* instead of downloading the thumbnail.
- **Protected content:** Messages and channels with Telegram's *Restrict Saving Content* / `no-forwards` enabled are intentionally skipped (no bypass is implemented).
- **Adaptive / MediaSource blobs:** If Telegram serves a video solely through a `MediaSource` `blob:` URL (without an accessible `stream/`, `progressive/`, or `hls/` source), browsers do not allow fetching its raw bytes directly; use Telegram's own Download button in the Media Viewer.
- **Large files without Save Picker:** On very large Web A `progressive/` videos where the total file size is only learned after the first chunk response, if Chrome blocks `showSaveFilePicker` after a slow network round-trip, the extension falls back to buffering in memory (capped at 1.5 GB).
- **Round video messages during playback (Web K):** Depending on caching state, Telegram Web K moves active round-video playback to a shared media element; play the video note once if it has not populated its `<video>` source yet.
- **GIFs & stickers:** Animated GIFs, stickers, and video avatars are intentionally excluded so the UI stays focused on video messages.
- **DOM changes:** Telegram Web periodically updates internal class names and URL formats. If selectors break after a Telegram update, update `src/content/detect.ts`.

## Project Structure

```text
├── public/
│   ├── manifest.json          # Chrome Extension Manifest V3
│   └── icons/                 # 16, 48, and 128 px extension icons
├── src/
│   ├── background/
│   │   └── index.ts           # Background service worker (chrome.downloads API)
│   └── content/
│       ├── main.tsx           # MutationObserver, Shadow DOM mounting, dedupe/cleanup
│       ├── detect.ts          # Web K & Web A selectors, video & protection checks
│       ├── download.ts        # Range chunking, HLS resolution, large-file disk streaming
│       ├── DownloadButton.tsx # Minimal React + Lucide button component
│       ├── button.css         # Scoped Shadow DOM styles
│       └── types.ts           # Shared TypeScript types
├── vite.config.ts             # Content script build (single IIFE bundle)
├── vite.bg.config.ts          # Background service worker build (ES module)
├── tsconfig.json
└── package.json
```
