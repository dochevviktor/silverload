/**
 * The only module that talks to Tauri. Everything the frontend needs from the backend or the
 * window is a plain async function here.
 */
import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  BackendError,
  Bootstrap,
  Direction,
  DropEvent,
  ErrorKind,
  FfmpegStatus,
  FolderEntry,
  FolderPosition,
  ImageInfo,
  SavedTab,
  Settings,
  SortOrder,
  VideoCodec,
  VideoInfo,
} from './types';

export type * from './types';

export type Unlisten = () => void;

/** Offered by the file picker. The backend decides by content, not by name. */
export const IMAGE_EXTENSIONS = ['apng', 'avif', 'bmp', 'gif', 'ico', 'jfif', 'jpeg', 'jpg', 'png', 'svg', 'webp'];

export const bootstrap = () => invoke<Bootstrap>('bootstrap');

/** Checks that `path` is an image and makes it loadable through {@link assetUrl}. */
export const openImage = (path: string) => invoke<ImageInfo>('open_image', { path });

export const siblingImage = (path: string, direction: Direction, order: SortOrder) =>
  invoke<FolderEntry>('sibling_image', { path, direction, order });

export const folderPosition = (path: string, order: SortOrder) => invoke<FolderPosition>('folder_position', { path, order });

/**
 * Converts a GIF to video, in the first of `codecs` that FFmpeg can produce. `onProgress`
 * receives whole percentages from 0 to 100.
 */
export function convertGif(path: string, codecs: VideoCodec[], onProgress: (percent: number) => void): Promise<VideoInfo> {
  const channel = new Channel<number>();
  channel.onmessage = onProgress;
  return invoke<VideoInfo>('convert_gif', { path, codecs, onProgress: channel });
}

export const ffmpegStatus = () => invoke<FfmpegStatus>('ffmpeg_status');

export const saveSettings = (settings: Settings) => invoke<void>('save_settings', { settings });

export const loadTabs = () => invoke<SavedTab[]>('load_tabs');
export const saveTabs = (tabs: SavedTab[]) => invoke<void>('save_tabs', { tabs });
export const clearTabs = () => invoke<void>('clear_tabs');

/** Shows the native file picker. Resolves to an empty list when it is cancelled. */
export async function pickImages(): Promise<string[]> {
  const picked = await open({
    title: 'Open images',
    multiple: true,
    filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }],
  });
  if (picked === null) return [];
  return Array.isArray(picked) ? picked : [picked];
}

/**
 * The URL the webview loads a file from. `version` changes the URL when the file changes, so a
 * picture that was edited on disk is not served from the webview's cache.
 */
export function assetUrl(path: string, version?: number | null): string {
  const url = convertFileSrc(path);
  return version ? `${url}?v=${version}` : url;
}

/** Reads everything behind `url` into memory. */
export async function fetchBlob(url: string, type: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Loading ${url} failed with status ${response.status}`);
  return new Blob([await response.arrayBuffer()], { type });
}

/** Files handed to the application while it is running, for example by a second launch. */
export const onOpenFiles = (handler: (paths: string[]) => void): Promise<Unlisten> =>
  listen<string[]>('open-files', (event) => handler(event.payload));

/** Files dragged over or dropped on the window. */
export const onFileDrop = (handler: (event: DropEvent) => void): Promise<Unlisten> =>
  getCurrentWebview().onDragDropEvent((event) => handler(event.payload));

export const minimizeWindow = () => getCurrentWindow().minimize();
export const toggleMaximizeWindow = () => getCurrentWindow().toggleMaximize();
export const closeWindow = () => getCurrentWindow().close();
export const isWindowMaximized = () => getCurrentWindow().isMaximized();
export const setWindowFullscreen = (fullscreen: boolean) => getCurrentWindow().setFullscreen(fullscreen);
export const setWindowTitle = (title: string) => getCurrentWindow().setTitle(title);
export const onWindowResized = (handler: () => void): Promise<Unlisten> => getCurrentWindow().onResized(handler);

/** Runs `handler` before the window closes, and waits for it. */
export const onWindowCloseRequested = (handler: () => Promise<void>): Promise<Unlisten> =>
  getCurrentWindow().onCloseRequested(handler);

function isBackendError(error: unknown): error is BackendError {
  return typeof error === 'object' && error !== null && 'kind' in error && 'message' in error;
}

export function errorKind(error: unknown): ErrorKind {
  return isBackendError(error) ? error.kind : 'other';
}

export function errorMessage(error: unknown): string {
  if (isBackendError(error)) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
