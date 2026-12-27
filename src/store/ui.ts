import { create } from 'zustand';
import type { FfmpegStatus, Settings, VideoCodec } from '../api';
import type { Size } from '../lib/view';

export type DialogName = 'settings' | 'shortcuts';

export interface Toast {
  id: number;
  kind: 'info' | 'error';
  message: string;
  detail?: string;
}

export interface UiState {
  /** `linux`, `macos` or `windows`. */
  platform: string;
  version: string;
  settings: Settings;
  /** `null` until the backend has looked for FFmpeg. */
  ffmpeg: FfmpegStatus | null;
  /** The video formats this webview plays, best first. */
  codecs: VideoCodec[];
  /** How many tabs are in the database, for the "Restore" actions. */
  savedTabCount: number;

  dialog: DialogName | null;
  /** Counts open menus, so that shortcuts stay out of their way. */
  openMenus: number;
  /** True while files are dragged over the window. */
  dropping: boolean;
  maximized: boolean;
  fullscreen: boolean;
  /** Size of the area the image is shown in. */
  viewport: Size;
  toasts: Toast[];
}

export const useUi = create<UiState>()(() => ({
  platform: 'linux',
  version: '',
  settings: { saveTabsOnExit: false, gifToVideo: false },
  ffmpeg: null,
  codecs: [],
  savedTabCount: 0,
  dialog: null,
  openMenus: 0,
  dropping: false,
  maximized: false,
  fullscreen: false,
  viewport: { width: 0, height: 0 },
  toasts: [],
}));

const TOAST_LIFETIME = { info: 4000, error: 8000 };
let nextToastId = 1;

export function dismissToast(id: number): void {
  useUi.setState((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
}

function show(kind: Toast['kind'], message: string, detail?: string): number {
  const id = nextToastId++;
  // The newest few are enough; a burst of failures should not bury the window.
  useUi.setState((state) => ({ toasts: [...state.toasts, { id, kind, message, detail }].slice(-4) }));
  setTimeout(() => dismissToast(id), TOAST_LIFETIME[kind]);
  return id;
}

export const toast = {
  info: (message: string, detail?: string) => show('info', message, detail),
  error: (message: string, detail?: string) => show('error', message, detail),
};

export const openDialog = (dialog: DialogName) => useUi.setState({ dialog });
export const closeDialog = () => useUi.setState({ dialog: null });

/** Whether a dialog or menu currently owns the keyboard. */
export const isOverlayOpen = () => {
  const { dialog, openMenus } = useUi.getState();
  return dialog !== null || openMenus > 0;
};
