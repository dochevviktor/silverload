/** The shapes that cross the boundary to the Rust backend. They mirror the structs in `src-tauri/src`. */

export type SortOrder = 'name' | 'date';
export type Direction = 'next' | 'prev';

export interface ImageInfo {
  path: string;
  name: string;
  mime: string;
  /** In bytes. */
  size: number;
  /** Milliseconds since the Unix epoch. */
  modified: number | null;
  /** Only ever true for GIFs with more than one frame. */
  animated: boolean;
}

export interface FolderEntry {
  image: ImageInfo;
  index: number;
  total: number;
}

export interface FolderPosition {
  /** `null` when the file is no longer in its folder. */
  index: number | null;
  total: number;
}

/** The video formats GIFs can be converted to. */
export type VideoCodec = 'h264' | 'vp9' | 'vp8';

export interface VideoInfo {
  path: string;
  codec: VideoCodec;
  mime: string;
  cached: boolean;
}

export interface Settings {
  saveTabsOnExit: boolean;
  gifToVideo: boolean;
}

export interface SavedTab {
  id: string;
  title: string;
  path: string | null;
  active: boolean;
}

export interface FfmpegStatus {
  available: boolean;
  source: 'custom' | 'bundled' | 'system' | null;
  version: string | null;
  /** The formats it can produce, best first. */
  codecs: VideoCodec[];
}

export interface Bootstrap {
  /** `linux`, `macos` or `windows`. */
  platform: string;
  version: string;
  settings: Settings;
  savedTabs: SavedTab[];
  /** Files the application was started with. */
  files: string[];
}

export type ErrorKind =
  | 'notFound'
  | 'unsupported'
  | 'emptyFolder'
  | 'ffmpegUnavailable'
  | 'noVideoFormat'
  | 'ffmpeg'
  | 'io'
  | 'database'
  | 'other';

/** What a failed command rejects with. */
export interface BackendError {
  kind: ErrorKind;
  message: string;
}

export type DropEvent =
  { type: 'enter'; paths: string[] } | { type: 'over' } | { type: 'drop'; paths: string[] } | { type: 'leave' };
