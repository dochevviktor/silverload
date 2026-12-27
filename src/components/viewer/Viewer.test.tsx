import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openPaths } from '../../store/actions';
import { getActiveTab, useSession, type Tab } from '../../store/session';
import { useUi } from '../../store/ui';
import { installFakeBackend, type FakeBackend } from '../../test/fakeBackend';
import { Viewer } from './Viewer';

let backend: FakeBackend;
const session = () => useSession.getState();
const active = () => getActiveTab() as Tab;
// The picture is found by its text, as it stays hidden until its size is known.
const image = () => screen.getByAltText(/\.(png|gif)$/) as HTMLImageElement;

/** Lets the picture "arrive" with the given size, as the webview would. */
function loadImage(width: number, height: number) {
  const element = image();
  Object.defineProperty(element, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(element, 'naturalHeight', { value: height, configurable: true });
  fireEvent.load(element);
}

beforeEach(() => {
  backend = installFakeBackend();
  backend.addImage('/pics/a.png');
  backend.addImage('/pics/c.gif', { animated: true });
  // The area the picture is shown in, which jsdom would report as empty.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});

describe('Viewer without an image', () => {
  it('invites to open one', async () => {
    backend.picked = ['/pics/a.png'];
    render(<Viewer />);
    expect(screen.getByRole('heading', { name: 'Drop images here' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Open images/ }));
    expect(await screen.findByAltText('a.png')).toBeInTheDocument();
  });

  it('shows the same for an empty tab', () => {
    session().addTab();
    render(<Viewer />);
    expect(screen.getByRole('heading', { name: 'Drop images here' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open images/ })).toHaveTextContent('Ctrl+O');
  });

  it('offers the saved tabs, as long as nothing is open', async () => {
    backend.savedTabs = [
      { id: 'one', title: 'a.png', path: '/pics/a.png', active: true },
      { id: 'two', title: 'c.gif', path: '/pics/c.gif', active: false },
    ];
    useUi.setState({ savedTabCount: 2 });
    render(<Viewer />);

    await userEvent.click(screen.getByRole('button', { name: 'Restore 2 saved tabs' }));
    expect(session().tabs.map((tab) => tab.title)).toEqual(['a.png', 'c.gif']);
  });

  it('says what will happen to files that are dragged over it', () => {
    useUi.setState({ dropping: true });
    render(<Viewer />);
    expect(screen.getByText('Drop images to open them')).toBeInTheDocument();
  });
});

describe('Viewer with a tab', () => {
  it('shows a spinner while the file is being opened', () => {
    session().addTab({ title: 'a.png', path: '/pics/a.png', status: 'loading' });
    render(<Viewer />);
    expect(screen.getByLabelText('Loading')).toBeInTheDocument();
  });

  it('explains what went wrong and offers to close the tab', async () => {
    session().addTab({
      title: 'gone.png',
      path: '/pics/gone.png',
      status: 'error',
      error: 'File not found: /pics/gone.png',
    });
    render(<Viewer />);
    expect(screen.getByRole('alert')).toHaveTextContent('File not found: /pics/gone.png');

    await userEvent.click(screen.getByRole('button', { name: 'Close tab' }));
    expect(session().tabs).toEqual([]);
  });

  it('shows the picture and learns its size', async () => {
    await openPaths(['/pics/a.png']);
    render(<Viewer />);
    expect(image()).toHaveAttribute('src', 'asset://localhost/%2Fpics%2Fa.png?v=1700000000000');
    // Not drawn until its size is known, so that it does not jump.
    expect(image()).not.toBeVisible();

    loadImage(1600, 600);
    expect(active().natural).toEqual({ width: 1600, height: 600 });
    expect(useUi.getState().viewport).toEqual({ width: 800, height: 600 });
    expect(image()).toBeVisible();
    // Fitted: at half size it is 800 by 300, which leaves 150 above and below.
    expect(image().style.transform).toBe('translate(0px, 150px) scale(0.5)');
  });

  it('gives pictures without a size of their own a size to work with', async () => {
    await openPaths(['/pics/a.png']);
    render(<Viewer />);
    loadImage(0, 0);
    expect(active().natural).toEqual({ width: 512, height: 512 });
  });

  it('turns into an error when the picture cannot be decoded', async () => {
    await openPaths(['/pics/a.png']);
    render(<Viewer />);
    fireEvent.error(image());
    expect(screen.getByRole('alert')).toHaveTextContent('The image data could not be decoded.');
  });

  describe('with the pointer', () => {
    beforeEach(async () => {
      await openPaths(['/pics/a.png']);
      render(<Viewer />);
      loadImage(1600, 1200);
    });

    const stage = () => image().parentElement as HTMLElement;

    it('zooms with the wheel', () => {
      fireEvent.wheel(stage(), { deltaY: -100, clientX: 400, clientY: 300 });
      expect(active().view.mode).toBe('free');
      expect(active().view.scale).toBeGreaterThan(0.5);

      const zoomedIn = active().view.scale;
      fireEvent.wheel(stage(), { deltaY: 100, clientX: 400, clientY: 300 });
      expect(active().view.scale).toBeLessThan(zoomedIn);
    });

    it('keeps the wheel from scrolling or zooming the page', () => {
      const event = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
      stage().dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });

    it('switches between fit and actual size on a double click', async () => {
      await userEvent.dblClick(stage());
      expect(active().view).toMatchObject({ mode: 'free', scale: 1 });
      expect(stage()).toHaveAttribute('data-pannable');
      await userEvent.dblClick(stage());
      expect(active().view.mode).toBe('fit');
      expect(stage()).not.toHaveAttribute('data-pannable');
    });

    it('moves a picture that is larger than the window when dragged', async () => {
      await userEvent.dblClick(stage());
      fireEvent.pointerDown(stage(), { button: 0, clientX: 400, clientY: 300 });
      expect(stage()).toHaveAttribute('data-dragging');
      fireEvent.pointerMove(stage(), { clientX: 350, clientY: 320 });
      fireEvent.pointerMove(stage(), { clientX: 300, clientY: 340 });
      fireEvent.pointerUp(stage());

      expect(active().view).toMatchObject({ x: -100, y: 40 });
      expect(stage()).not.toHaveAttribute('data-dragging');

      // Moving the pointer without a button held moves nothing.
      fireEvent.pointerMove(stage(), { clientX: 0, clientY: 0 });
      expect(active().view).toMatchObject({ x: -100, y: 40 });
    });

    it('fits the picture on a middle click', async () => {
      await userEvent.dblClick(stage());
      fireEvent(stage(), new MouseEvent('auxclick', { bubbles: true, button: 1 }));
      expect(active().view.mode).toBe('fit');
    });
  });
});

describe('Viewer with a GIF played as video', () => {
  const video = () => document.querySelector('video') as HTMLVideoElement;
  const fetched = vi.fn();

  beforeEach(async () => {
    fetched.mockReset().mockImplementation(() => Promise.resolve(new Response(new Uint8Array([1, 2, 3]))));
    vi.stubGlobal('fetch', fetched);
    useUi.setState({ settings: { saveTabsOnExit: false, gifToVideo: true }, codecs: ['h264', 'vp9'] });
    await openPaths(['/pics/c.gif']);
    await waitFor(() => expect(active().video).toBeDefined());
  });

  it('plays the video from memory, where every webview can read it', async () => {
    render(<Viewer />);
    // Until the video has been read, the GIF stays.
    expect(image()).toHaveAttribute('src', expect.stringContaining('c.gif'));

    await waitFor(() => expect(video()).toBeInTheDocument());
    expect(video()).toHaveAttribute('src', 'blob:test/1');
    expect(fetched).toHaveBeenCalledWith('asset://localhost/%2Fcache%2Fvideo%2Fc.gif.h264.mp4');
    expect(video().loop).toBe(true);
    expect(video().muted).toBe(true);
    expect(screen.queryByAltText('c.gif')).not.toBeInTheDocument();
  });

  it('frees the memory when the tab is left', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const { unmount } = render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    unmount();
    expect(revoke).toHaveBeenCalledWith('blob:test/1');
  });

  it('has controls to pause, scrub and change the speed', async () => {
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    const pause = vi.spyOn(video(), 'pause');

    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(active().playback.paused).toBe(true);
    expect(pause).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Speed 1×' }));
    expect(active().playback.rate).toBe(2);
    expect(video().playbackRate).toBe(2);
    await userEvent.click(screen.getByRole('button', { name: 'Speed 2×' }));
    expect(active().playback.rate).toBe(0.25);

    Object.defineProperty(video(), 'duration', { value: 4, configurable: true });
    const scrubber = screen.getByRole('slider', { name: 'Position' });
    await waitFor(() => expect(scrubber).toHaveAttribute('max', '4'));
    expect(screen.getByText('0:00.0 / 0:04.0')).toBeInTheDocument();

    fireEvent.change(scrubber, { target: { value: '1.5' } });
    expect(video().currentTime).toBe(1.5);
    await waitFor(() => expect(screen.getByText('0:01.5 / 0:04.0')).toBeInTheDocument());
  });

  it('does not zoom or drag the picture when the controls are used', async () => {
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    await userEvent.dblClick(screen.getByRole('button', { name: 'Pause' }));
    expect(active().view.mode).toBe('fit');
  });

  it('follows the video when it pauses by itself', async () => {
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    fireEvent.pause(video());
    expect(active().playback.paused).toBe(true);
    fireEvent.play(video());
    expect(active().playback.paused).toBe(false);
  });

  it('remembers where playback was when the tab is left', async () => {
    const { unmount } = render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    video().currentTime = 2.5;
    unmount();
    expect(active().playback.time).toBe(2.5);
  });

  it('continues where it was when the tab is shown again', async () => {
    session().patchTab(active().id, { playback: { paused: true, rate: 0.5, time: 2.5 } });
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    Object.defineProperty(video(), 'videoWidth', { value: 480 });
    Object.defineProperty(video(), 'videoHeight', { value: 270 });
    fireEvent.loadedMetadata(video());

    expect(video().currentTime).toBe(2.5);
    expect(video().playbackRate).toBe(0.5);
    expect(active().natural).toEqual({ width: 480, height: 270 });
  });

  it('tries the next format when the webview cannot play this one', async () => {
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());

    fireEvent.error(video());
    expect(useUi.getState().codecs).toEqual(['vp9']);

    await waitFor(() => expect(video()).toHaveAttribute('src', 'blob:test/2'));
    expect(active().video).toMatchObject({ codec: 'vp9', mime: 'video/webm' });
    expect(useUi.getState().toasts).toEqual([]);
  });

  it('shows the GIF when no format is left', async () => {
    useUi.setState({ codecs: ['h264'] });
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());

    fireEvent.error(video());
    await waitFor(() => expect(image()).toBeInTheDocument());
    expect(document.querySelector('video')).not.toBeInTheDocument();
    expect(useUi.getState().toasts).toMatchObject([{ message: 'GIFs cannot be played as video here' }]);
  });

  it('hands the address itself to the video when the file cannot be read into memory', async () => {
    fetched.mockRejectedValue(new TypeError('Load failed'));
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    expect(video()).toHaveAttribute('src', 'asset://localhost/%2Fcache%2Fvideo%2Fc.gif.h264.mp4');

    // If that does not play either, the format is not to blame.
    fireEvent.error(video());
    expect(useUi.getState().codecs).toEqual(['h264', 'vp9']);
    expect(active()).toMatchObject({ video: undefined, videoFailed: true });
    await waitFor(() => expect(image()).toBeInTheDocument());
  });

  it('treats a file the backend refuses to serve as unreadable', async () => {
    fetched.mockResolvedValue(new Response('', { status: 403 }));
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    expect(video()).toHaveAttribute('src', expect.stringMatching(/^asset:/));
  });

  it('goes back to the GIF when the setting is switched off', async () => {
    render(<Viewer />);
    await waitFor(() => expect(video()).toBeInTheDocument());
    act(() => session().patchTab(active().id, { video: undefined }));
    expect(image()).toBeInTheDocument();
    expect(document.querySelector('video')).not.toBeInTheDocument();
  });
});
