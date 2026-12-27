import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeBackend, type FakeBackend } from '../test/fakeBackend';
import * as actions from './actions';
import { getActiveTab, getTab, useSession, type Tab } from './session';
import { useUi } from './ui';

let backend: FakeBackend;

beforeEach(() => {
  backend = installFakeBackend();
  backend.addImage('/pics/a.png');
  backend.addImage('/pics/b.jpg');
  backend.addImage('/pics/c.gif', { animated: true });
  backend.addImage('/pics/d.gif');
});

const session = () => useSession.getState();
const ui = () => useUi.getState();
const titles = () => session().tabs.map((tab) => tab.title);
const active = () => getActiveTab() as Tab;
const toasts = () => ui().toasts.map((toast) => toast.message);

/** Opens files and waits until they are shown. */
async function open(...paths: string[]): Promise<void> {
  await actions.openPaths(paths);
}

/** Waits for work that was started without being awaited. */
const settled = (check: () => void) => vi.waitFor(check, { timeout: 1000, interval: 5 });

describe('opening files', () => {
  it('shows the first file and puts the rest in background tabs', async () => {
    await open('/pics/a.png', '/pics/b.jpg');

    expect(titles()).toEqual(['a.png', 'b.jpg']);
    expect(active()).toMatchObject({
      status: 'ready',
      path: '/pics/a.png',
      media: { src: 'asset://localhost/%2Fpics%2Fa.png?v=1700000000000', mime: 'image/png' },
    });
    expect(session().tabs[1]).toMatchObject({ status: 'ready', path: '/pics/b.jpg' });
  });

  it('fills the empty tab that is being looked at', async () => {
    actions.newTab();
    await open('/pics/a.png');
    expect(titles()).toEqual(['a.png']);
  });

  it('keeps tabs that already show something', async () => {
    await open('/pics/a.png');
    await open('/pics/b.jpg');
    expect(titles()).toEqual(['a.png', 'b.jpg']);
    expect(active().title).toBe('b.jpg');
  });

  it('reports a file that is not an image and opens the others', async () => {
    await open('/pics/notes.txt', '/pics/a.png');
    expect(titles()).toEqual(['a.png']);
    expect(ui().toasts).toMatchObject([
      { kind: 'error', message: 'Could not open notes.txt', detail: 'Not a supported image: /pics/notes.txt' },
    ]);
  });

  it('sums up several failures in one message', async () => {
    await open('/pics/notes.txt', '/pics/gone.png', '/pics/also-gone.png');
    expect(session().tabs).toEqual([]);
    expect(toasts()).toEqual(['3 files could not be opened']);
  });

  it('does nothing without files', async () => {
    await open();
    expect(backend.calls).toEqual([]);
  });

  it('opens what the file picker returns', async () => {
    backend.picked = ['/pics/a.png', '/pics/b.jpg'];
    await actions.openFileDialog();
    expect(titles()).toEqual(['a.png', 'b.jpg']);
    expect(backend.callsTo('plugin:dialog|open')[0]).toMatchObject({ options: { multiple: true } });
  });

  it('opens nothing when the file picker is cancelled', async () => {
    backend.picked = null;
    await actions.openFileDialog();
    expect(session().tabs).toEqual([]);
    expect(toasts()).toEqual([]);
  });

  it('says so when the file picker itself fails', async () => {
    backend.failing.add('plugin:dialog|open');
    await actions.openFileDialog();
    expect(toasts()).toEqual(['Could not open the file picker']);
  });
});

describe('loading a tab', () => {
  it('shows the image', async () => {
    const tab = session().addTab({ path: '/pics/a.png', title: 'a.png' });
    const loading = actions.loadTab(tab.id, '/pics/a.png');
    expect(getTab(tab.id)?.status).toBe('loading');
    await loading;
    expect(getTab(tab.id)).toMatchObject({ status: 'ready', info: { name: 'a.png' } });
  });

  it('turns into an error tab when the file cannot be opened', async () => {
    const tab = session().addTab({ path: '/pics/gone.png', title: 'gone.png' });
    await actions.loadTab(tab.id, '/pics/gone.png');
    expect(getTab(tab.id)).toMatchObject({
      status: 'error',
      title: 'gone.png',
      error: 'File not found: /pics/gone.png',
      media: undefined,
    });
  });

  it('drops the answer to a load that was overtaken', async () => {
    const tab = session().addTab();
    const releaseFirst = backend.holdImage('/pics/a.png');
    const first = actions.loadTab(tab.id, '/pics/a.png');
    await actions.loadTab(tab.id, '/pics/b.jpg');

    // The slow answer for the first file arrives after the second file is on screen.
    releaseFirst();
    await first;
    expect(getTab(tab.id)).toMatchObject({ title: 'b.jpg', path: '/pics/b.jpg', info: { name: 'b.jpg' } });
  });

  it('drops the failure of a load that was overtaken', async () => {
    const tab = session().addTab();
    const releaseFirst = backend.holdImage('/pics/gone.png');
    const first = actions.loadTab(tab.id, '/pics/gone.png');
    await actions.loadTab(tab.id, '/pics/b.jpg');

    releaseFirst();
    await first;
    expect(getTab(tab.id)).toMatchObject({ status: 'ready', title: 'b.jpg' });
  });

  it('does not bring a closed tab back', async () => {
    const tab = session().addTab();
    const loading = actions.loadTab(tab.id, '/pics/a.png');
    session().closeTab(tab.id);
    await loading;
    expect(session().tabs).toEqual([]);
  });
});

describe('walking the folder', () => {
  beforeEach(async () => {
    await open('/pics/b.jpg');
  });

  it('moves to the neighbours by name and wraps around', async () => {
    await actions.stepImage('next');
    expect(active()).toMatchObject({ title: 'c.gif', folder: { index: 2, total: 4, order: 'name' } });
    await actions.stepImage('next');
    await actions.stepImage('next');
    expect(active().title).toBe('a.png');
    await actions.stepImage('prev');
    expect(active().title).toBe('d.gif');
  });

  it('switches to the order that an arrow key asks for', async () => {
    // By date the files are in the order they were added: a, b, c, d. By name it is the same,
    // so make it differ.
    backend.addImage('/pics/0-newest.png', { modified: 1_800_000_000_000 });

    await actions.stepImage('prev', 'date');
    expect(session().order).toBe('date');
    expect(active()).toMatchObject({ title: 'a.png', folder: { index: 0, total: 5, order: 'date' } });

    await actions.stepImage('prev', 'name');
    expect(session().order).toBe('name');
    expect(active().title).toBe('0-newest.png');
  });

  it('starts every image fitted, playing and unconverted', async () => {
    session().patchTab(active().id, {
      view: { mode: 'free', scale: 3, x: 5, y: 5 },
      playback: { paused: true, rate: 0.5, time: 2 },
      videoFailed: true,
    });
    await actions.stepImage('next');
    expect(active()).toMatchObject({
      view: { mode: 'fit' },
      playback: { paused: false, rate: 1, time: 0 },
      videoFailed: false,
      stepping: false,
    });
  });

  it('keeps the image and says so when the folder cannot be read', async () => {
    backend.failing.add('sibling_image');
    await actions.stepImage('next');
    expect(active()).toMatchObject({ title: 'b.jpg', stepping: false });
    expect(toasts()).toEqual(['Could not move through the folder']);
  });

  it('has nowhere to go from a tab without a file', async () => {
    actions.newTab();
    await actions.stepImage('next');
    expect(backend.callsTo('sibling_image')).toEqual([]);
  });

  it('drops the neighbour that arrives after another file was opened in the tab', async () => {
    const tab = active();
    const stepping = actions.stepImage('next');
    await actions.loadTab(tab.id, '/pics/a.png');
    await stepping;
    expect(getTab(tab.id)).toMatchObject({ title: 'a.png', stepping: false });
  });

  it('takes one step at a time', async () => {
    const first = actions.stepImage('next');
    const second = actions.stepImage('next');
    await Promise.all([first, second]);
    expect(backend.callsTo('sibling_image')).toHaveLength(1);
    expect(active().title).toBe('c.gif');
  });

  it('looks up the place in the folder for the tab that is shown', async () => {
    await settled(() => expect(active().folder).toEqual({ index: 1, total: 4, order: 'name' }));
  });

  it('looks the place up again when the order changes', async () => {
    backend.addImage('/pics/0-newest.png', { modified: 1_800_000_000_000 });
    actions.setOrder('date');
    await settled(() => expect(active().folder).toEqual({ index: 1, total: 5, order: 'date' }));

    actions.setOrder('date');
    expect(backend.callsTo('folder_position').filter((call) => call.order === 'date')).toHaveLength(1);
  });

  it('knows when the file has left its folder', async () => {
    backend.removeImage('/pics/b.jpg');
    actions.setOrder('date');
    await settled(() => expect(active().folder).toEqual({ index: null, total: 3, order: 'date' }));
  });
});

describe('playing GIFs as video', () => {
  const enable = () => useUi.setState({ settings: { saveTabsOnExit: false, gifToVideo: true }, codecs: ['h264', 'vp9'] });

  it('leaves GIFs alone unless asked to', async () => {
    useUi.setState({ codecs: ['h264'] });
    await open('/pics/c.gif');
    expect(backend.callsTo('convert_gif')).toEqual([]);
    expect(active().video).toBeUndefined();
  });

  it('converts an animated GIF and reports the progress', async () => {
    enable();
    const release = backend.holdConversions();
    await open('/pics/c.gif');

    await settled(() => expect(active().conversion).toBe(40));
    // Until the video is there, the GIF itself is on screen.
    expect(active()).toMatchObject({ media: { mime: 'image/gif' }, video: undefined });

    release();
    await settled(() => expect(active().video).toBeDefined());
    expect(active()).toMatchObject({
      conversion: undefined,
      media: { mime: 'image/gif' },
      video: { src: 'asset://localhost/%2Fcache%2Fvideo%2Fc.gif.h264.mp4', mime: 'video/mp4', codec: 'h264' },
    });
    expect(backend.callsTo('convert_gif')[0]).toMatchObject({ path: '/pics/c.gif', codecs: ['h264', 'vp9'] });
  });

  it('does not convert a GIF that does not move', async () => {
    enable();
    await open('/pics/d.gif');
    expect(backend.callsTo('convert_gif')).toEqual([]);
  });

  it('only converts what is being looked at', async () => {
    enable();
    backend.addImage('/pics/e.gif', { animated: true });
    await open('/pics/a.png', '/pics/c.gif', '/pics/e.gif');
    expect(backend.callsTo('convert_gif')).toEqual([]);

    const stop = await actions.startApp();
    enable();
    session().activate(session().tabs[1]?.id ?? '');
    await settled(() => expect(active().video).toBeDefined());
    expect(backend.callsTo('convert_gif').map((call) => call.path)).toEqual(['/pics/c.gif']);
    stop();
  });

  it('converts when stepping onto a GIF', async () => {
    enable();
    await open('/pics/b.jpg');
    await actions.stepImage('next');
    await settled(() => expect(active().video?.codec).toBe('h264'));
  });

  it('drops a video that arrives after the tab has moved on', async () => {
    enable();
    const release = backend.holdConversions();
    await open('/pics/c.gif');
    await settled(() => expect(active().conversion).toBe(40));

    await actions.stepImage('prev');
    release();
    await settled(() => expect(backend.calls.at(-1)?.command).not.toBe('convert_gif'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(active()).toMatchObject({ title: 'b.jpg', video: undefined, conversion: undefined });
  });

  it('takes effect on open tabs when it is switched on, and off', async () => {
    await open('/pics/c.gif');
    useUi.setState({ codecs: ['h264'] });

    await actions.updateSettings({ gifToVideo: true });
    await settled(() => expect(active().video).toBeDefined());

    await actions.updateSettings({ gifToVideo: false });
    expect(active()).toMatchObject({ video: undefined, media: { mime: 'image/gif' } });
  });

  it('does not show a video that finishes after the setting was switched off', async () => {
    enable();
    const release = backend.holdConversions();
    await open('/pics/c.gif');
    await settled(() => expect(active().conversion).toBe(40));

    await actions.updateSettings({ gifToVideo: false });
    release();
    await settled(() => expect(active().conversion).toBeUndefined());
    expect(active().video).toBeUndefined();
  });

  it('says once that FFmpeg is missing', async () => {
    enable();
    backend.conversion = 'unavailable';
    backend.addImage('/pics/e.gif', { animated: true });
    await open('/pics/c.gif');
    await settled(() => expect(active().videoFailed).toBe(true));
    await open('/pics/e.gif');
    await settled(() => expect(active().videoFailed).toBe(true));

    expect(ui().toasts).toMatchObject([{ kind: 'info', message: 'FFmpeg was not found' }]);
    // A GIF that failed is not tried again each time it is looked at.
    actions.prepareActiveTab();
    expect(backend.callsTo('convert_gif')).toHaveLength(2);
  });

  it('reports a conversion that fails', async () => {
    enable();
    backend.conversion = 'fail';
    await open('/pics/c.gif');
    await settled(() => expect(active().videoFailed).toBe(true));
    expect(active()).toMatchObject({ conversion: undefined, video: undefined });
    expect(ui().toasts).toMatchObject([
      { kind: 'error', message: 'Could not convert c.gif to video', detail: 'FFmpeg failed: Invalid data found' },
    ]);
  });

  it('does not bother FFmpeg when the webview plays no video format at all', async () => {
    enable();
    useUi.setState({ codecs: [] });
    await open('/pics/c.gif');
    expect(backend.callsTo('convert_gif')).toEqual([]);
    expect(active().videoFailed).toBe(true);
    expect(toasts()).toEqual(['GIFs cannot be played as video here']);
  });

  it('says so when FFmpeg cannot produce any format the webview plays', async () => {
    enable();
    backend.ffmpeg.codecs = ['vp8'];
    await open('/pics/c.gif');
    await settled(() => expect(active().videoFailed).toBe(true));
    expect(toasts()).toEqual(['GIFs cannot be played as video here']);
  });

  describe('when a video does not play', () => {
    beforeEach(async () => {
      enable();
      backend.addImage('/pics/e.gif', { animated: true });
      await open('/pics/c.gif');
      await settled(() => expect(active().video?.codec).toBe('h264'));
    });

    it('moves on to the next format the webview claims to play', async () => {
      actions.videoPlaybackFailed(active().id, true);
      expect(ui().codecs).toEqual(['vp9']);

      await settled(() => expect(active().video?.codec).toBe('vp9'));
      expect(active().video).toMatchObject({ mime: 'video/webm' });
      expect(backend.callsTo('convert_gif').map((call) => call.codecs)).toEqual([['h264', 'vp9'], ['vp9']]);
      expect(toasts()).toEqual([]);
    });

    it('takes the format away from the other tabs as well', async () => {
      await open('/pics/e.gif');
      await settled(() => expect(active().video?.codec).toBe('h264'));
      const [first, second] = session().tabs;

      actions.videoPlaybackFailed(second?.id ?? '', true);
      expect(getTab(first?.id ?? '')?.video).toBeUndefined();

      // The tab in the background is converted again once it is looked at.
      await settled(() => expect(active().video?.codec).toBe('vp9'));
      expect(backend.callsTo('convert_gif')).toHaveLength(3);
    });

    it('falls back to the GIF once every format has failed', async () => {
      actions.videoPlaybackFailed(active().id, true);
      await settled(() => expect(active().video?.codec).toBe('vp9'));
      actions.videoPlaybackFailed(active().id, true);

      expect(ui().codecs).toEqual([]);
      expect(active()).toMatchObject({ video: undefined, videoFailed: true, media: { mime: 'image/gif' } });
      expect(toasts()).toEqual(['GIFs cannot be played as video here']);
    });

    it('gives up on this one video when its file could not be loaded', async () => {
      actions.videoPlaybackFailed(active().id, false);
      expect(ui().codecs).toEqual(['h264', 'vp9']);
      expect(active()).toMatchObject({ video: undefined, videoFailed: true });
      expect(ui().toasts).toMatchObject([{ kind: 'error', message: 'The converted video could not be loaded' }]);
    });

    it('ignores failures of videos that are no longer shown', () => {
      actions.videoPlaybackFailed('closed-long-ago', true);
      expect(ui().codecs).toEqual(['h264', 'vp9']);
    });
  });

  it('pauses and resumes', async () => {
    enable();
    await open('/pics/c.gif');
    await settled(() => expect(active().video).toBeDefined());

    actions.togglePlayback();
    expect(active().playback.paused).toBe(true);
    actions.togglePlayback();
    expect(active().playback.paused).toBe(false);
  });

  it('has nothing to pause on a picture', async () => {
    await open('/pics/a.png');
    actions.togglePlayback();
    expect(active().playback.paused).toBe(false);
  });
});

describe('tabs', () => {
  it('duplicates a tab next to the original, with its zoom', async () => {
    await open('/pics/a.png', '/pics/b.jpg');
    const original = active();
    session().patchTab(original.id, { view: { mode: 'free', scale: 2, x: 10, y: 0 } });

    actions.duplicateTab(original.id);
    expect(titles()).toEqual(['a.png', 'a.png', 'b.jpg']);
    expect(active().id).not.toBe(original.id);
    expect(active()).toMatchObject({ path: '/pics/a.png', status: 'ready', view: { scale: 2 } });
  });

  it('lets the copy of a tab that is still loading load for itself', async () => {
    const tab = session().addTab({ path: '/pics/a.png', title: 'a.png' });
    const loading = actions.loadTab(tab.id, '/pics/a.png');
    actions.duplicateTab(tab.id);
    await loading;
    await settled(() => expect(session().tabs.map((other) => other.status)).toEqual(['ready', 'ready']));
  });

  it('reopens the tab that was closed last, next to the active one', async () => {
    await open('/pics/a.png', '/pics/b.jpg', '/pics/c.gif');
    session().closeTab(session().tabs[1]?.id ?? '');

    actions.reopenClosedTab();
    expect(titles()).toEqual(['a.png', 'b.jpg', 'c.gif']);
    await settled(() => expect(active()).toMatchObject({ title: 'b.jpg', status: 'ready' }));

    actions.reopenClosedTab();
    expect(session().tabs).toHaveLength(3);
  });

  it('closes the active tab', async () => {
    await open('/pics/a.png', '/pics/b.jpg');
    actions.closeActiveTab();
    expect(titles()).toEqual(['b.jpg']);
    actions.closeActiveTab();
    actions.closeActiveTab();
    expect(session().tabs).toEqual([]);
  });
});

describe('zooming', () => {
  beforeEach(async () => {
    await open('/pics/a.png');
    useUi.setState({ viewport: { width: 800, height: 600 } });
    session().patchTab(active().id, { natural: { width: 4000, height: 2000 } });
  });

  it('steps through the zoom levels', () => {
    // Fitted, the picture is shown at 20%.
    actions.zoomIn();
    expect(active().view).toMatchObject({ mode: 'free', scale: 0.25 });
    actions.zoomOut();
    expect(active().view.scale).toBe(0.1);
    actions.zoomOut();
    expect(active().view.scale).toBe(0.05);
  });

  it('switches between fit and actual size', () => {
    actions.toggleZoom();
    expect(active().view).toMatchObject({ mode: 'free', scale: 1 });
    actions.toggleZoom();
    expect(active().view.mode).toBe('fit');
    actions.zoomActualSize();
    expect(active().view.scale).toBe(1);
    actions.zoomFit();
    expect(active().view.mode).toBe('fit');
  });

  it('zooms at the pointer and moves the picture', () => {
    actions.zoomWheel(2, { x: 100, y: 50 });
    // The point under the pointer stays put, so the picture moves away from it.
    expect(active().view).toMatchObject({ mode: 'free', scale: 0.4, x: -100, y: -50 });

    actions.zoomFit();
    actions.zoomActualSize();
    actions.pan(-30, 20);
    expect(active().view).toMatchObject({ scale: 1, x: -30, y: 20 });
  });

  it('waits until the size of the picture is known', () => {
    session().patchTab(active().id, { natural: undefined });
    actions.zoomIn();
    expect(active().view.mode).toBe('fit');
  });
});

describe('full screen', () => {
  it('asks the window and remembers the answer', async () => {
    await actions.toggleFullscreen();
    expect(ui().fullscreen).toBe(true);
    await actions.toggleFullscreen();
    expect(ui().fullscreen).toBe(false);
    expect(backend.callsTo('plugin:window|set_fullscreen').map((call) => call.value)).toEqual([true, false]);
  });

  it('stays as it is when the window refuses', async () => {
    backend.failing.add('plugin:window|set_fullscreen');
    await actions.toggleFullscreen();
    expect(ui().fullscreen).toBe(false);
    expect(toasts()).toEqual(['Could not change full screen mode']);
  });
});

describe('saved tabs', () => {
  it('saves the tabs that have a file', async () => {
    await open('/pics/a.png', '/pics/b.jpg');
    actions.newTab();
    session().activate(session().tabs[1]?.id ?? '');

    await actions.saveSession();
    expect(backend.savedTabs).toMatchObject([
      { title: 'a.png', path: '/pics/a.png', active: false },
      { title: 'b.jpg', path: '/pics/b.jpg', active: true },
    ]);
    expect(ui().savedTabCount).toBe(2);
    expect(toasts()).toEqual(['Saved 2 tabs']);
  });

  it('does not overwrite what was saved with nothing', async () => {
    backend.savedTabs = [{ id: 'x', title: 'a.png', path: '/pics/a.png', active: true }];
    actions.newTab();
    await actions.saveSession();
    expect(backend.savedTabs).toHaveLength(1);
    expect(toasts()).toEqual(['There are no tabs to save']);
  });

  it('reports a failed save', async () => {
    await open('/pics/a.png');
    backend.failing.add('save_tabs');
    await actions.saveSession();
    expect(ui().toasts).toMatchObject([{ kind: 'error', message: 'Could not save the tabs' }]);
    expect(ui().savedTabCount).toBe(0);
  });

  it('restores saved tabs without opening them all', async () => {
    backend.savedTabs = [
      { id: 'one', title: 'a.png', path: '/pics/a.png', active: false },
      { id: 'two', title: 'b.jpg', path: '/pics/b.jpg', active: true },
    ];
    actions.newTab();

    await actions.restoreSession();
    // The empty tab made room, and the tab that was active is active again.
    expect(session().tabs).toMatchObject([
      { id: 'one', title: 'a.png', status: 'idle' },
      { id: 'two', title: 'b.jpg' },
    ]);
    expect(session().activeId).toBe('two');
    expect(ui().savedTabCount).toBe(2);
  });

  it('adds to the tabs that are open, and only what is not open yet', async () => {
    await open('/pics/c.gif');
    backend.savedTabs = [{ id: 'one', title: 'a.png', path: '/pics/a.png', active: true }];

    await actions.restoreSession();
    expect(titles()).toEqual(['c.gif', 'a.png']);
    expect(active().title).toBe('c.gif');

    await actions.restoreSession();
    expect(titles()).toEqual(['c.gif', 'a.png']);
    expect(toasts()).toEqual(['All saved tabs are already open']);
  });

  it('says when there is nothing to restore', async () => {
    await actions.restoreSession();
    expect(toasts()).toEqual(['There are no saved tabs']);
  });

  it('clears what was saved', async () => {
    backend.savedTabs = [{ id: 'one', title: 'a.png', path: '/pics/a.png', active: true }];
    useUi.setState({ savedTabCount: 1 });
    await actions.clearSession();
    expect(backend.savedTabs).toEqual([]);
    expect(ui().savedTabCount).toBe(0);
    expect(toasts()).toEqual(['Saved tabs cleared']);
  });
});

describe('settings', () => {
  it('are saved the moment they change', async () => {
    await actions.updateSettings({ gifToVideo: true });
    expect(ui().settings).toEqual({ saveTabsOnExit: false, gifToVideo: true });
    expect(backend.settings).toEqual({ saveTabsOnExit: false, gifToVideo: true });
  });

  it('go back to what they were when saving fails', async () => {
    backend.failing.add('save_settings');
    await actions.updateSettings({ gifToVideo: true });
    expect(ui().settings.gifToVideo).toBe(false);
    expect(ui().toasts).toMatchObject([{ kind: 'error', message: 'Could not save the settings' }]);
  });

  it('save the open tabs as soon as remembering them is switched on', async () => {
    await open('/pics/a.png');
    await actions.updateSettings({ saveTabsOnExit: true });
    await settled(() => expect(backend.savedTabs).toMatchObject([{ path: '/pics/a.png', active: true }]));
  });
});

describe('starting up', () => {
  it('takes over what the backend knows', async () => {
    backend.platform = 'macos';
    backend.settings = { saveTabsOnExit: false, gifToVideo: true };
    backend.savedTabs = [{ id: 'one', title: 'a.png', path: '/pics/a.png', active: true }];
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type) =>
      type.startsWith('video/webm') ? 'maybe' : ''
    );

    const stop = await actions.startApp();
    expect(ui()).toMatchObject({
      platform: 'macos',
      version: '6.0.0',
      settings: { gifToVideo: true },
      savedTabCount: 1,
      codecs: ['vp9', 'vp8'],
    });
    await settled(() => expect(ui().ffmpeg).toMatchObject({ available: true, source: 'bundled' }));
    // Saved tabs only come back by themselves when tabs are remembered.
    expect(session().tabs).toEqual([]);
    stop();
  });

  it('opens the files the application was started with', async () => {
    backend.startupFiles = ['/pics/b.jpg', '/pics/notes.txt'];
    const stop = await actions.startApp();
    expect(titles()).toEqual(['b.jpg']);
    expect(toasts()).toEqual(['Could not open notes.txt']);
    await settled(() => expect(active().folder).toMatchObject({ index: 1, total: 4 }));
    stop();
  });

  it('opens files that arrive later, from a second launch', async () => {
    const stop = await actions.startApp();
    await backend.emit('open-files', ['/pics/a.png']);
    await settled(() => expect(titles()).toEqual(['a.png']));

    stop();
    await backend.emit('open-files', ['/pics/b.jpg']);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(titles()).toEqual(['a.png']);
  });

  it('opens files dropped on the window', async () => {
    const stop = await actions.startApp();
    const position = { x: 10, y: 10 };

    await backend.emit('tauri://drag-enter', { paths: ['/pics/a.png'], position });
    expect(ui().dropping).toBe(true);
    await backend.emit('tauri://drag-leave', {});
    expect(ui().dropping).toBe(false);

    await backend.emit('tauri://drag-enter', { paths: ['/pics/a.png'], position });
    await backend.emit('tauri://drag-drop', { paths: ['/pics/a.png', '/pics/b.jpg'], position });
    expect(ui().dropping).toBe(false);
    await settled(() => expect(titles()).toEqual(['a.png', 'b.jpg']));
    stop();
  });

  it('ignores things dragged over the window that are not files', async () => {
    const stop = await actions.startApp();
    await backend.emit('tauri://drag-enter', { paths: [], position: { x: 0, y: 0 } });
    expect(ui().dropping).toBe(false);
    stop();
  });

  it('opens restored tabs only when they are looked at', async () => {
    backend.settings = { saveTabsOnExit: true, gifToVideo: false };
    backend.savedTabs = [
      { id: 'one', title: 'a.png', path: '/pics/a.png', active: false },
      { id: 'two', title: 'b.jpg', path: '/pics/b.jpg', active: true },
      { id: 'three', title: 'gone.png', path: '/pics/gone.png', active: false },
    ];

    const stop = await actions.startApp();
    await settled(() => expect(getTab('two')?.status).toBe('ready'));
    expect(session().activeId).toBe('two');
    expect(getTab('one')?.status).toBe('idle');
    expect(backend.callsTo('open_image').map((call) => call.path)).toEqual(['/pics/b.jpg']);

    session().activate('one');
    await settled(() => expect(getTab('one')?.status).toBe('ready'));

    // A file that has gone missing since shows up as an error once its tab is opened.
    session().activate('three');
    await settled(() => expect(getTab('three')?.status).toBe('error'));
    stop();
  });

  it('shows the files it was started with on top of the restored tabs', async () => {
    backend.settings = { saveTabsOnExit: true, gifToVideo: false };
    backend.savedTabs = [{ id: 'one', title: 'a.png', path: '/pics/a.png', active: true }];
    backend.startupFiles = ['/pics/b.jpg'];

    const stop = await actions.startApp();
    expect(titles()).toEqual(['a.png', 'b.jpg']);
    expect(active().title).toBe('b.jpg');
    stop();
  });
});

describe('remembering tabs', () => {
  const remember = async () => {
    backend.settings = { saveTabsOnExit: true, gifToVideo: false };
    return actions.startApp();
  };

  it('writes the tabs a moment after they change', async () => {
    vi.useFakeTimers();
    const stop = await remember();
    await open('/pics/a.png');
    await open('/pics/b.jpg');
    expect(backend.callsTo('save_tabs')).toEqual([]);

    await vi.advanceTimersByTimeAsync(600);
    expect(backend.callsTo('save_tabs')).toHaveLength(1);
    expect(backend.savedTabs).toMatchObject([{ path: '/pics/a.png' }, { path: '/pics/b.jpg', active: true }]);
    stop();
  });

  it('does not write again when only the view changed', async () => {
    vi.useFakeTimers();
    const stop = await remember();
    await open('/pics/a.png');
    await vi.advanceTimersByTimeAsync(600);

    session().patchTab(active().id, { view: { mode: 'free', scale: 2, x: 0, y: 0 } });
    await vi.advanceTimersByTimeAsync(600);
    expect(backend.callsTo('save_tabs')).toHaveLength(1);
    stop();
  });

  it('forgets the tabs when the last one is closed', async () => {
    vi.useFakeTimers();
    const stop = await remember();
    await open('/pics/a.png');
    await vi.advanceTimersByTimeAsync(600);

    actions.closeActiveTab();
    await vi.advanceTimersByTimeAsync(600);
    expect(backend.savedTabs).toEqual([]);
    stop();
  });

  it('writes before the window closes, then lets it close', async () => {
    const stop = await remember();
    await open('/pics/a.png');

    await backend.emit('tauri://close-requested');
    await settled(() => expect(backend.callsTo('plugin:window|destroy')).toHaveLength(1));
    expect(backend.savedTabs).toMatchObject([{ path: '/pics/a.png' }]);
    stop();
  });

  it('still closes the window when saving fails', async () => {
    const stop = await remember();
    await open('/pics/a.png');
    backend.failing.add('save_tabs');

    await backend.emit('tauri://close-requested');
    await settled(() => expect(backend.callsTo('plugin:window|destroy')).toHaveLength(1));
    stop();
  });

  it('writes nothing when tabs are not remembered', async () => {
    vi.useFakeTimers();
    const stop = await actions.startApp();
    await open('/pics/a.png');
    await vi.advanceTimersByTimeAsync(600);
    await actions.flushAutosave();
    expect(backend.callsTo('save_tabs')).toEqual([]);
    stop();
  });

  it('retries after a failed write', async () => {
    vi.useFakeTimers();
    const stop = await remember();
    backend.failing.add('save_tabs');
    await open('/pics/a.png');
    await vi.advanceTimersByTimeAsync(600);
    expect(backend.savedTabs).toEqual([]);

    backend.failing.clear();
    await actions.flushAutosave();
    expect(backend.savedTabs).toMatchObject([{ path: '/pics/a.png' }]);
    stop();
  });
});
