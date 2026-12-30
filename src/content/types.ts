export type Platform = 'web-k' | 'web-a';

export type VideoVariant = 'video' | 'round' | 'viewer';

export type VideoTarget = {
  /** Logical element representing the video message or viewer (used for dedupe & protection checks). */
  keyElement: HTMLElement;
  /** Element into which the Shadow DOM host is appended. */
  mountParent: HTMLElement;
  variant: VideoVariant;
  platform: Platform;
};

export type ResolvedVideoSource = {
  url: string;
  filenameHint?: string;
  mimeHint?: string;
  sizeHint?: number;
  videoElement: HTMLVideoElement;
};

export type DownloadProgress = {
  loaded: number;
  total?: number;
};

export type DownloadOutcome = 'downloaded' | 'cancelled';
