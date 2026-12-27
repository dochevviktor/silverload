/**
 * A stand-in for the Rust backend. It answers the same commands with the same shapes, from a
 * small in-memory "disk", so that tests exercise the real API layer.
 */
import type { Channel } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { mockConvertFileSrc, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { FfmpegStatus, ImageInfo, SavedTab, Settings, VideoCodec } from '../api';

interface Call {
  command: string;
  args: Record<string, unknown>;
}

export interface FakeBackend {
  platform: string;
  settings: Settings;
  savedTabs: SavedTab[];
  /** Files the application is "started with". */
  startupFiles: string[];
  ffmpeg: FfmpegStatus;
  /** What the file picker returns; `null` means it was cancelled. */
  picked: string[] | null;
  /** How GIF conversions end. */
  conversion: 'succeed' | 'fail' | 'unavailable';
  /** Commands listed here are rejected with an `io` error. */
  failing: Set<string>;
  /** Everything that was invoked, in order. */
  calls: Call[];

  addImage: (path: string, extra?: Partial<ImageInfo>) => ImageInfo;
  removeImage: (path: string) => void;
  callsTo: (command: string) => Record<string, unknown>[];
  /** Makes conversions wait until the returned function is called. */
  holdConversions: () => () => void;
  /** Makes opening `path` wait until the returned function is called. */
  holdImage: (path: string) => () => void;
  /** Delivers an event as the real backend would. */
  emit: (event: string, payload?: unknown) => Promise<void>;
}

const dirname = (path: string) => path.slice(0, path.lastIndexOf('/'));
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};

const fail = (kind: string, message: string) => Promise.reject({ kind, message });

export function installFakeBackend(): FakeBackend {
  const disk = new Map<string, ImageInfo>();
  const imageGates = new Map<string, Promise<void>>();
  let conversionGate: Promise<void> = Promise.resolve();

  const siblings = (path: string, order: unknown) => {
    const files = [...disk.values()].filter((file) => dirname(file.path) === dirname(path));
    return order === 'date'
      ? files.sort((a, b) => (a.modified ?? 0) - (b.modified ?? 0) || a.name.localeCompare(b.name))
      : files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  };

  const backend: FakeBackend = {
    platform: 'linux',
    settings: { saveTabsOnExit: false, gifToVideo: false },
    savedTabs: [],
    startupFiles: [],
    ffmpeg: { available: true, source: 'bundled', version: '6.1.1', codecs: ['h264', 'vp9', 'vp8'] },
    picked: null,
    conversion: 'succeed',
    failing: new Set(),
    calls: [],

    addImage(path, extra = {}) {
      const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
      const info: ImageInfo = {
        path,
        name: basename(path),
        mime: MIME_BY_EXTENSION[extension] ?? 'image/png',
        size: 2048,
        modified: 1_700_000_000_000 + disk.size * 1000,
        animated: false,
        ...extra,
      };
      disk.set(path, info);
      return info;
    },
    removeImage: (path) => void disk.delete(path),
    callsTo: (command) => backend.calls.filter((call) => call.command === command).map((call) => call.args),
    holdConversions() {
      let release = () => {};
      conversionGate = new Promise((resolve) => (release = resolve));
      return release;
    },
    holdImage(path) {
      let release = () => {};
      imageGates.set(path, new Promise((resolve) => (release = resolve)));
      return release;
    },
    emit: (event, payload) => emit(event, payload),
  };

  const commands: Record<string, (args: Record<string, unknown>) => unknown> = {
    'bootstrap': () => ({
      platform: backend.platform,
      version: '6.0.0',
      settings: backend.settings,
      savedTabs: backend.savedTabs,
      files: backend.startupFiles.splice(0),
    }),

    async 'open_image'({ path }) {
      await imageGates.get(path as string);
      const info = disk.get(path as string);
      if (info) return info;
      return String(path).endsWith('.txt')
        ? fail('unsupported', `Not a supported image: ${path}`)
        : fail('notFound', `File not found: ${path}`);
    },

    'sibling_image'({ path, direction, order }) {
      const files = siblings(path as string, order);
      if (files.length === 0) return fail('emptyFolder', `No images found in ${dirname(path as string)}`);
      const current = files.findIndex((file) => file.path === path);
      const step = direction === 'next' ? 1 : -1;
      const start = current < 0 && direction === 'next' ? -1 : current < 0 ? files.length : current;
      const index = (start + step + files.length) % files.length;
      return { image: files[index], index, total: files.length };
    },

    'folder_position'({ path, order }) {
      const files = siblings(path as string, order);
      const index = files.findIndex((file) => file.path === path);
      return { index: index < 0 ? null : index, total: files.length };
    },

    async 'convert_gif'({ path, codecs, onProgress }) {
      const report = (onProgress as Channel<number>).onmessage;
      if (backend.conversion === 'unavailable') return fail('ffmpegUnavailable', 'FFmpeg is not available');
      const codec = (codecs as VideoCodec[]).find((accepted) => backend.ffmpeg.codecs.includes(accepted));
      if (!codec) return fail('noVideoFormat', 'FFmpeg cannot produce a video format that can be played here');
      report(40);
      await conversionGate;
      if (backend.conversion === 'fail') return fail('ffmpeg', 'FFmpeg failed: Invalid data found');
      report(100);
      const extension = codec === 'h264' ? 'mp4' : 'webm';
      return {
        path: `/cache/video/${basename(path as string)}.${codec}.${extension}`,
        codec,
        mime: `video/${extension}`,
        cached: false,
      };
    },

    'ffmpeg_status': () => backend.ffmpeg,
    'save_settings': ({ settings }) => void (backend.settings = settings as Settings),
    'load_tabs': () => backend.savedTabs,
    'save_tabs': ({ tabs }) => void (backend.savedTabs = tabs as SavedTab[]),
    'clear_tabs': () => void (backend.savedTabs = []),

    'plugin:dialog|open': () => backend.picked,
    'plugin:window|is_maximized': () => false,
  };

  mockWindows('main');
  mockConvertFileSrc('linux');
  mockIPC(
    (command, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      backend.calls.push({ command, args: payload });
      if (backend.failing.has(command)) return fail('io', `${command} failed`);
      // Window commands such as `set_title` only need to not fail.
      return commands[command]?.(payload);
    },
    { shouldMockEvents: true }
  );

  return backend;
}

/** Lets promises that are already resolved run their continuations. */
export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
