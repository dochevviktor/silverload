import { create } from 'zustand';
import type { ImageInfo, SortOrder, VideoCodec } from '../api';
import { FIT, type Size, type View } from '../lib/view';

/**
 * - `empty`: a new tab without a file
 * - `idle`: has a file that was not opened yet, as restored tabs do until they are looked at
 * - `loading`, `ready`, `error`: the file is being opened, is shown, or could not be opened
 */
export type TabStatus = 'empty' | 'idle' | 'loading' | 'ready' | 'error';

export interface Media {
  src: string;
  mime: string;
}

/** A GIF after its conversion. */
export interface Video extends Media {
  codec: VideoCodec;
}

export interface Playback {
  paused: boolean;
  rate: number;
  /** Where playback was when the tab was last left, in seconds. */
  time: number;
}

export interface FolderPlace {
  /** `null` when the file is no longer in its folder. */
  index: number | null;
  total: number;
  order: SortOrder;
}

export interface Tab {
  id: string;
  title: string;
  path: string | null;
  status: TabStatus;
  error?: string;
  info?: ImageInfo;
  /** The picture itself. */
  media?: Media;
  /** The video that is played in place of an animated GIF. */
  video?: Video;
  /** Size of the picture in its own pixels, known once it is on screen. */
  natural?: Size;
  view: View;
  playback: Playback;
  folder?: FolderPlace;
  /** Percent done while a GIF is being converted to video. */
  conversion?: number;
  /** Set once this GIF could not be turned into a video, so that it is not tried over and over. */
  videoFailed?: boolean;
  /** True while the next or previous image is being looked up. */
  stepping?: boolean;
  /** Identifies the latest load, so that answers to older ones can be dropped. */
  loadToken: number;
}

export const NEW_TAB_TITLE = 'New tab';
const MAX_CLOSED = 25;
const DEFAULT_PLAYBACK: Playback = { paused: false, rate: 1, time: 0 };

export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // `randomUUID` only exists in secure contexts, which a webview's custom scheme may not be.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createTab(init: Partial<Tab> = {}): Tab {
  return {
    id: newId(),
    title: NEW_TAB_TITLE,
    path: null,
    status: init.path ? 'idle' : 'empty',
    view: FIT,
    playback: DEFAULT_PLAYBACK,
    loadToken: 0,
    ...init,
  };
}

/** Moves the element at `from` to `to`. Out of range positions leave the list alone. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const result = [...items];
  if (from === to || from < 0 || to < 0 || from >= result.length || to >= result.length) return result;
  const [item] = result.splice(from, 1);
  result.splice(to, 0, item as T);
  return result;
}

interface AddOptions {
  /** Make the new tab the active one. Defaults to true. */
  activate?: boolean;
  /** Where to insert it. Defaults to the end. */
  index?: number;
}

export interface SessionState {
  tabs: Tab[];
  activeId: string | null;
  /** Paths of closed tabs, most recent last, for "Reopen closed tab". */
  closed: string[];
  /** The order the folder is walked in. */
  order: SortOrder;

  addTab: (init?: Partial<Tab>, options?: AddOptions) => Tab;
  closeTab: (id: string) => void;
  closeOthers: (id: string) => void;
  closeToRight: (id: string) => void;
  moveTab: (from: number, to: number) => void;
  activate: (id: string) => void;
  /** Activates the tab `delta` positions away, wrapping around. */
  cycle: (delta: number) => void;
  patchTab: (id: string, patch: Partial<Tab>) => void;
  setOrder: (order: SortOrder) => void;
  /** Removes and returns the most recently closed path. */
  takeClosed: () => string | undefined;
}

const remember = (closed: string[], tabs: Tab[]) =>
  [...closed, ...tabs.flatMap((tab) => (tab.path ? [tab.path] : []))].slice(-MAX_CLOSED);

export const useSession = create<SessionState>()((set, get) => ({
  tabs: [],
  activeId: null,
  closed: [],
  order: 'name',

  addTab(init, options = {}) {
    const tab = createTab(init);
    set((state) => {
      const tabs = [...state.tabs];
      tabs.splice(options.index ?? tabs.length, 0, tab);
      return { tabs, activeId: options.activate === false ? state.activeId : tab.id };
    });
    return tab;
  },

  closeTab(id) {
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.id === id);
      const closing = state.tabs[index];
      if (!closing) return state;

      const tabs = state.tabs.filter((tab) => tab.id !== id);
      // Closing the active tab moves on to its right neighbour, or the new last tab.
      const next = tabs[Math.min(index, tabs.length - 1)];
      return {
        tabs,
        activeId: state.activeId === id ? (next?.id ?? null) : state.activeId,
        closed: remember(state.closed, [closing]),
      };
    });
  },

  closeOthers(id) {
    set((state) => {
      const keep = state.tabs.find((tab) => tab.id === id);
      if (!keep) return state;
      const others = state.tabs.filter((tab) => tab.id !== id);
      return { tabs: [keep], activeId: id, closed: remember(state.closed, others) };
    });
  },

  closeToRight(id) {
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.id === id);
      if (index < 0) return state;
      const removed = state.tabs.slice(index + 1);
      const activeRemoved = removed.some((tab) => tab.id === state.activeId);
      return {
        tabs: state.tabs.slice(0, index + 1),
        activeId: activeRemoved ? id : state.activeId,
        closed: remember(state.closed, removed),
      };
    });
  },

  moveTab(from, to) {
    set((state) => ({ tabs: moveItem(state.tabs, from, to) }));
  },

  activate(id) {
    if (get().tabs.some((tab) => tab.id === id)) set({ activeId: id });
  },

  cycle(delta) {
    const { tabs, activeId } = get();
    if (tabs.length === 0) return;
    const index = tabs.findIndex((tab) => tab.id === activeId);
    const next = tabs[(((index + delta) % tabs.length) + tabs.length) % tabs.length];
    if (next) set({ activeId: next.id });
  },

  patchTab(id, patch) {
    set((state) => {
      if (!state.tabs.some((tab) => tab.id === id)) return state;
      return { tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)) };
    });
  },

  setOrder(order) {
    set({ order });
  },

  takeClosed() {
    const closed = [...get().closed];
    const path = closed.pop();
    set({ closed });
    return path;
  },
}));

export const getTab = (id: string | null) => useSession.getState().tabs.find((tab) => tab.id === id);
export const getActiveTab = () => getTab(useSession.getState().activeId);

/** The active tab, for components. */
export const useActiveTab = () => useSession((state) => state.tabs.find((tab) => tab.id === state.activeId));
