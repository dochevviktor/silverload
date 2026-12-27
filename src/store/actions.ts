/**
 * Everything the user can do. Components and keyboard shortcuts call these; they talk to the
 * backend and update the stores.
 */
import * as api from '../api';
import type { Direction, ImageInfo, SavedTab, Settings, SortOrder } from '../api';
import { detectCodecs } from '../lib/codecs';
import { basename } from '../lib/format';
import { FIT, panBy, toggleActualSize, zoomBy, zoomStep, zoomTo, type Point, type Size, type View } from '../lib/view';
import { getActiveTab, getTab, useSession, type FolderPlace, type Tab } from './session';
import { toast, useUi } from './ui';

const session = () => useSession.getState();
const patch = (id: string, changes: Partial<Tab>) => session().patchTab(id, changes);

// ---------------------------------------------------------------------------------------------
// Loading images
// ---------------------------------------------------------------------------------------------

let lastToken = 0;

/** Marks the start of a new load for a tab. Results of older loads are dropped. */
function newToken(tabId: string): number {
  const token = ++lastToken;
  patch(tabId, { loadToken: token });
  return token;
}

const isCurrent = (tabId: string, token: number) => getTab(tabId)?.loadToken === token;

const imageMedia = (info: ImageInfo) => ({ src: api.assetUrl(info.path, info.modified), mime: info.mime });

/** Puts an image the backend has already checked into a tab. */
function showImage(tabId: string, info: ImageInfo, folder?: FolderPlace): void {
  newToken(tabId);
  patch(tabId, {
    status: 'ready',
    title: info.name,
    path: info.path,
    info,
    media: imageMedia(info),
    video: undefined,
    view: FIT,
    playback: { paused: false, rate: 1, time: 0 },
    folder,
    error: undefined,
    conversion: undefined,
    videoFailed: false,
  });
  if (session().activeId === tabId) prepareActiveTab();
}

/** Opens `path` in an existing tab. */
export async function loadTab(tabId: string, path: string): Promise<void> {
  const token = newToken(tabId);
  patch(tabId, { status: 'loading', path, title: basename(path), error: undefined });
  try {
    const info = await api.openImage(path);
    if (isCurrent(tabId, token)) showImage(tabId, info);
  } catch (error) {
    if (isCurrent(tabId, token)) {
      patch(tabId, {
        status: 'error',
        error: api.errorMessage(error),
        media: undefined,
        video: undefined,
        info: undefined,
      });
    }
  }
}

/**
 * Opens files in new tabs and shows the first one. An empty tab that is being looked at is
 * filled instead of left behind. Files that are not images are reported, not opened.
 */
export async function openPaths(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const results = await Promise.allSettled(paths.map((path) => api.openImage(path)));

  const images: ImageInfo[] = [];
  const failures: { path: string; reason: unknown }[] = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') images.push(result.value);
    else failures.push({ path: paths[index] ?? '', reason: result.reason });
  });

  images.forEach((info, index) => {
    const active = getActiveTab();
    const reuse = index === 0 && active?.status === 'empty';
    const tab = reuse ? active : session().addTab({}, { activate: index === 0 });
    showImage(tab.id, info);
  });

  const [first] = failures;
  if (first) {
    const message =
      failures.length === 1 ? `Could not open ${basename(first.path)}` : `${failures.length} files could not be opened`;
    toast.error(message, api.errorMessage(first.reason));
  }
}

/** Shows the file picker and opens what was chosen. */
export async function openFileDialog(): Promise<void> {
  try {
    await openPaths(await api.pickImages());
  } catch (error) {
    toast.error('Could not open the file picker', api.errorMessage(error));
  }
}

export function newTab(): void {
  session().addTab();
}

// ---------------------------------------------------------------------------------------------
// The active tab: lazy loading, GIF conversion, place in the folder
// ---------------------------------------------------------------------------------------------

/**
 * Brings the active tab up to date. Tabs are only worked on once they are looked at: restored
 * tabs are opened, animated GIFs are converted and the place in the folder is looked up.
 */
export function prepareActiveTab(): void {
  const tab = getActiveTab();
  if (!tab) return;

  if (tab.status === 'idle' && tab.path) {
    void loadTab(tab.id, tab.path);
    return;
  }
  if (tab.status !== 'ready' || !tab.info) return;

  const wantsVideo = tab.info.animated && useUi.getState().settings.gifToVideo;
  if (wantsVideo && !tab.video && tab.conversion === undefined && !tab.videoFailed) {
    void convertToVideo(tab.id, tab.loadToken, tab.info);
  }
  if (tab.folder?.order !== session().order) {
    void refreshFolderPlace(tab.id, tab.loadToken, tab.info.path);
  }
}

/** Reasons for GIFs staying GIFs that hold for every GIF. Each is only worth saying once. */
const VIDEO_PROBLEMS = {
  ffmpegUnavailable: { message: 'FFmpeg was not found', detail: 'Animated GIFs are shown as plain images.' },
  noVideoFormat: {
    message: 'GIFs cannot be played as video here',
    detail: 'FFmpeg and this system have no video format in common. Animated GIFs are shown as plain images.',
  },
};

const reported = new Set<keyof typeof VIDEO_PROBLEMS>();

function reportOnce(problem: keyof typeof VIDEO_PROBLEMS): void {
  if (reported.has(problem)) return;
  reported.add(problem);
  const { message, detail } = VIDEO_PROBLEMS[problem];
  toast.info(message, detail);
}

async function convertToVideo(tabId: string, token: number, info: ImageInfo): Promise<void> {
  const { codecs } = useUi.getState();
  if (codecs.length === 0) {
    patch(tabId, { videoFailed: true });
    reportOnce('noVideoFormat');
    return;
  }

  patch(tabId, { conversion: 0 });
  try {
    const video = await api.convertGif(info.path, codecs, (percent) => {
      if (isCurrent(tabId, token)) patch(tabId, { conversion: percent });
    });
    if (!isCurrent(tabId, token)) return;
    patch(tabId, { conversion: undefined });
    // The setting may have been switched off, or the format found unplayable, in the meantime.
    const ui = useUi.getState();
    if (!ui.settings.gifToVideo) return;
    if (!ui.codecs.includes(video.codec)) {
      prepareActiveTab();
      return;
    }
    patch(tabId, { video: { src: api.assetUrl(video.path), mime: video.mime, codec: video.codec } });
  } catch (error) {
    if (!isCurrent(tabId, token)) return;
    patch(tabId, { conversion: undefined, videoFailed: true });
    const kind = api.errorKind(error);
    if (kind === 'ffmpegUnavailable' || kind === 'noVideoFormat') reportOnce(kind);
    else toast.error(`Could not convert ${info.name} to video`, api.errorMessage(error));
  }
}

/**
 * Called when the webview could not play a converted video.
 *
 * With `undecodable` the video file was fine and its format is the problem. What a webview
 * says it can play and what it does play are two things, on Linux above all, so that format
 * is given up on and the next one is tried. Without it only this one video is given up on.
 */
export function videoPlaybackFailed(tabId: string, undecodable: boolean): void {
  const failed = getTab(tabId)?.video;
  if (!failed) return;

  if (!undecodable) {
    patch(tabId, { video: undefined, videoFailed: true });
    toast.error('The converted video could not be loaded', 'Showing the GIF instead.');
    return;
  }

  useUi.setState((state) => ({ codecs: state.codecs.filter((codec) => codec !== failed.codec) }));
  for (const tab of session().tabs) {
    if (tab.video?.codec === failed.codec) patch(tab.id, { video: undefined });
  }
  prepareActiveTab();
}

async function refreshFolderPlace(tabId: string, token: number, path: string): Promise<void> {
  const order = session().order;
  try {
    const place = await api.folderPosition(path, order);
    if (isCurrent(tabId, token)) patch(tabId, { folder: { ...place, order } });
  } catch {
    // The counter in the status bar is a nicety; without it everything else still works.
  }
}

/** Changes the order the folder is walked in. */
export function setOrder(order: SortOrder): void {
  if (session().order === order) return;
  session().setOrder(order);
  prepareActiveTab();
}

/**
 * Shows the next or previous image of the folder in the active tab. Passing `order` also makes
 * it the current order, which is how the arrow keys pick between name and date.
 */
export async function stepImage(direction: Direction, order?: SortOrder): Promise<void> {
  const tab = getActiveTab();
  if (!tab?.path || tab.stepping || tab.status === 'loading' || tab.status === 'idle') return;
  if (order && order !== session().order) session().setOrder(order);
  const usedOrder = session().order;

  const token = newToken(tab.id);
  patch(tab.id, { stepping: true });
  try {
    const entry = await api.siblingImage(tab.path, direction, usedOrder);
    if (!isCurrent(tab.id, token)) return;
    showImage(tab.id, entry.image, { index: entry.index, total: entry.total, order: usedOrder });
  } catch (error) {
    if (isCurrent(tab.id, token)) toast.error('Could not move through the folder', api.errorMessage(error));
  } finally {
    patch(tab.id, { stepping: false });
  }
}

// ---------------------------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------------------------

export function duplicateTab(id: string): void {
  const { tabs } = session();
  const index = tabs.findIndex((tab) => tab.id === id);
  const source = tabs[index];
  if (!source) return;
  const { title, path, status, error, info, media, video, natural, view, playback, folder, videoFailed } = source;
  const copy = { title, path, status, error, info, media, video, natural, view, playback, folder, videoFailed };
  const tab = session().addTab(copy, { index: index + 1 });
  // A copy made while the original was still loading has to load for itself.
  if (tab.status === 'loading' && tab.path) void loadTab(tab.id, tab.path);
  else prepareActiveTab();
}

/** Reopens the most recently closed tab next to the active one. */
export function reopenClosedTab(): void {
  const path = session().takeClosed();
  if (!path) return;
  const { tabs, activeId } = session();
  const index = tabs.findIndex((tab) => tab.id === activeId);
  const tab = session().addTab({ path, title: basename(path) }, { index: index + 1 });
  void loadTab(tab.id, path);
}

export function closeActiveTab(): void {
  const { activeId } = session();
  if (activeId) session().closeTab(activeId);
}

// ---------------------------------------------------------------------------------------------
// Looking at the image
// ---------------------------------------------------------------------------------------------

function changeView(change: (view: View, natural: Size, viewport: Size) => View): void {
  const tab = getActiveTab();
  if (!tab?.natural || !tab.media) return;
  patch(tab.id, { view: change(tab.view, tab.natural, useUi.getState().viewport) });
}

export const zoomIn = () => changeView((view, natural, viewport) => zoomStep(view, natural, viewport, 'in'));
export const zoomOut = () => changeView((view, natural, viewport) => zoomStep(view, natural, viewport, 'out'));
export const zoomFit = () => changeView(() => FIT);
export const zoomWheel = (factor: number, anchor: Point) =>
  changeView((view, natural, viewport) => zoomBy(view, natural, viewport, factor, anchor));
export const pan = (dx: number, dy: number) =>
  changeView((view, natural, viewport) => panBy(view, natural, viewport, dx, dy));
export const toggleZoom = (anchor?: Point) =>
  changeView((view, natural, viewport) => toggleActualSize(view, natural, viewport, anchor));

/** Shows the image at one image pixel per screen pixel. */
export const zoomActualSize = () => changeView((view, natural, viewport) => zoomTo(view, natural, viewport, 1));

export function togglePlayback(): void {
  const tab = getActiveTab();
  if (!tab?.video) return;
  patch(tab.id, { playback: { ...tab.playback, paused: !tab.playback.paused } });
}

export async function toggleFullscreen(): Promise<void> {
  const fullscreen = !useUi.getState().fullscreen;
  try {
    await api.setWindowFullscreen(fullscreen);
    useUi.setState({ fullscreen });
  } catch (error) {
    toast.error('Could not change full screen mode', api.errorMessage(error));
  }
}

// ---------------------------------------------------------------------------------------------
// Saved tabs
// ---------------------------------------------------------------------------------------------

/** What is written to the database for the open tabs. Empty tabs are not worth keeping. */
export function snapshot(): SavedTab[] {
  const { tabs, activeId } = session();
  return tabs
    .filter((tab) => tab.path !== null)
    .map((tab) => ({ id: tab.id, title: tab.title, path: tab.path, active: tab.id === activeId }));
}

async function writeSnapshot(tabs: SavedTab[]): Promise<void> {
  await api.saveTabs(tabs);
  useUi.setState({ savedTabCount: tabs.length });
}

/** "Save tabs" in the menu. */
export async function saveSession(): Promise<void> {
  const tabs = snapshot();
  if (tabs.length === 0) {
    toast.info('There are no tabs to save');
    return;
  }
  try {
    await writeSnapshot(tabs);
    toast.info(tabs.length === 1 ? 'Saved 1 tab' : `Saved ${tabs.length} tabs`);
  } catch (error) {
    toast.error('Could not save the tabs', api.errorMessage(error));
  }
}

/** Adds saved tabs that are not open yet. They load when they are first looked at. */
export function restoreTabs(saved: SavedTab[]): number {
  const open = new Set(session().tabs.map((tab) => tab.id));
  const missing = saved.filter((tab) => tab.path !== null && !open.has(tab.id));
  if (missing.length === 0) return 0;

  // A lone empty tab was only a placeholder for what is restored now.
  const { tabs } = session();
  if (tabs.length === 1 && tabs[0]?.status === 'empty') session().closeTab(tabs[0].id);

  const hadActive = getActiveTab() !== undefined;
  for (const tab of missing) {
    session().addTab({ id: tab.id, title: tab.title, path: tab.path }, { activate: false });
  }
  if (!hadActive) {
    session().activate((missing.find((tab) => tab.active) ?? missing[0])?.id ?? '');
  }
  return missing.length;
}

/** "Restore saved tabs" in the menu. */
export async function restoreSession(): Promise<void> {
  try {
    const saved = await api.loadTabs();
    useUi.setState({ savedTabCount: saved.length });
    const restored = restoreTabs(saved);
    if (saved.length === 0) toast.info('There are no saved tabs');
    else if (restored === 0) toast.info('All saved tabs are already open');
  } catch (error) {
    toast.error('Could not load the saved tabs', api.errorMessage(error));
  }
}

/** "Clear saved tabs" in the menu. */
export async function clearSession(): Promise<void> {
  try {
    await api.clearTabs();
    useUi.setState({ savedTabCount: 0 });
    toast.info('Saved tabs cleared');
  } catch (error) {
    toast.error('Could not clear the saved tabs', api.errorMessage(error));
  }
}

const AUTOSAVE_DELAY = 500;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastSaved = '';

/** Writes the open tabs now if they changed since the last write. Never throws. */
export async function flushAutosave(): Promise<void> {
  clearTimeout(autosaveTimer);
  autosaveTimer = undefined;
  if (!useUi.getState().settings.saveTabsOnExit) return;

  const tabs = snapshot();
  const serialized = JSON.stringify(tabs);
  if (serialized === lastSaved) return;
  try {
    await writeSnapshot(tabs);
    lastSaved = serialized;
  } catch {
    // Tried again on the next change. A toast on every failed background write would be noise.
  }
}

function scheduleAutosave(): void {
  if (!useUi.getState().settings.saveTabsOnExit) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => void flushAutosave(), AUTOSAVE_DELAY);
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

export async function updateSettings(changes: Partial<Settings>): Promise<void> {
  const previous = useUi.getState().settings;
  const settings = { ...previous, ...changes };
  useUi.setState({ settings });
  try {
    await api.saveSettings(settings);
  } catch (error) {
    useUi.setState({ settings: previous });
    toast.error('Could not save the settings', api.errorMessage(error));
    return;
  }

  if (settings.gifToVideo !== previous.gifToVideo) applyGifSetting(settings.gifToVideo);
  if (settings.saveTabsOnExit && !previous.saveTabsOnExit) void flushAutosave();
}

/** Makes the GIF setting take effect on the tabs that are already open. */
function applyGifSetting(enabled: boolean): void {
  if (enabled) {
    for (const tab of session().tabs) patch(tab.id, { videoFailed: false });
    prepareActiveTab();
    return;
  }
  for (const tab of session().tabs) {
    if (tab.video) patch(tab.id, { video: undefined });
  }
}

// ---------------------------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------------------------

/**
 * Loads settings and saved tabs, opens the files the application was started with and starts
 * reacting to the outside world. Returns a function that undoes the subscriptions.
 */
export async function startApp(): Promise<() => void> {
  const boot = await api.bootstrap();
  useUi.setState({
    platform: boot.platform,
    version: boot.version,
    settings: boot.settings,
    savedTabCount: boot.savedTabs.length,
    codecs: detectCodecs(),
  });

  if (boot.settings.saveTabsOnExit) {
    restoreTabs(boot.savedTabs);
    lastSaved = JSON.stringify(snapshot());
  }

  let previousActive = session().activeId;
  const stopWatching = useSession.subscribe((state) => {
    if (state.activeId !== previousActive) {
      previousActive = state.activeId;
      prepareActiveTab();
    }
    scheduleAutosave();
  });

  const stopListening = await Promise.all([
    api.onOpenFiles((paths) => void openPaths(paths)),
    api.onFileDrop((event) => {
      if (event.type === 'enter') useUi.setState({ dropping: event.paths.length > 0 });
      if (event.type === 'leave') useUi.setState({ dropping: false });
      if (event.type === 'drop') {
        useUi.setState({ dropping: false });
        void openPaths(event.paths);
      }
    }),
    api.onWindowResized(() => void api.isWindowMaximized().then((maximized) => useUi.setState({ maximized }))),
    api.onWindowCloseRequested(flushAutosave),
  ]);

  // Files named on the command line go on top of whatever was restored.
  await openPaths(boot.files);
  prepareActiveTab();

  void api.isWindowMaximized().then((maximized) => useUi.setState({ maximized }));
  void api.ffmpegStatus().then((ffmpeg) => useUi.setState({ ffmpeg }));

  return () => {
    stopWatching();
    stopListening.forEach((stop) => stop());
    clearTimeout(autosaveTimer);
  };
}

/** For tests: forgets what happened in earlier ones. */
export function resetActionState(): void {
  clearTimeout(autosaveTimer);
  autosaveTimer = undefined;
  lastSaved = '';
  lastToken = 0;
  reported.clear();
}
