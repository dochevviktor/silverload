import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as actions from '../store/actions';
import { useSession } from '../store/session';
import { useUi } from '../store/ui';
import { comboOf, handleKeydown, shortcutHelp } from './shortcuts';

const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { cancelable: true, ...init });

/** Dispatches a key press on `target` and returns whether a shortcut took it. */
function press(init: KeyboardEventInit, target: EventTarget = document.body): { handled: boolean; event: KeyboardEvent } {
  const event = key({ bubbles: true, ...init });
  let handled = false;
  const listener = (received: Event) => (handled = handleKeydown(received as KeyboardEvent));
  window.addEventListener('keydown', listener);
  target.dispatchEvent(event);
  window.removeEventListener('keydown', listener);
  return { handled, event };
}

describe('comboOf', () => {
  it('names plain keys in lower case', () => {
    expect(comboOf(key({ key: 'F' }), false)).toBe('f');
    expect(comboOf(key({ key: 'ArrowLeft' }), false)).toBe('arrowleft');
    expect(comboOf(key({ key: ' ' }), false)).toBe('space');
  });

  it('calls Control the main modifier on Linux and Windows', () => {
    expect(comboOf(key({ key: 'o', ctrlKey: true }), false)).toBe('mod+o');
    expect(comboOf(key({ key: 'T', ctrlKey: true, shiftKey: true }), false)).toBe('mod+shift+t');
    // The Windows or Super key is not a modifier this application uses.
    expect(comboOf(key({ key: 'o', metaKey: true }), false)).toBe('o');
  });

  it('calls Command the main modifier on macOS and keeps Control apart', () => {
    expect(comboOf(key({ key: 'o', metaKey: true }), true)).toBe('mod+o');
    expect(comboOf(key({ key: 'Tab', ctrlKey: true }), true)).toBe('ctrl+tab');
    expect(comboOf(key({ key: 'Tab', ctrlKey: true, shiftKey: true }), true)).toBe('ctrl+shift+tab');
  });

  it('puts the modifiers in a fixed order', () => {
    expect(comboOf(key({ key: 'x', shiftKey: true, altKey: true, ctrlKey: true }), false)).toBe('mod+alt+shift+x');
  });
});

describe('handleKeydown', () => {
  beforeEach(() => {
    useUi.setState({ platform: 'linux' });
  });

  it('runs the action for a combination and claims the event', () => {
    const { handled, event } = press({ key: 't', ctrlKey: true });
    expect(handled).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(useSession.getState().tabs).toHaveLength(1);
  });

  it('leaves unknown combinations to the webview', () => {
    const { handled, event } = press({ key: 'q', ctrlKey: true });
    expect(handled).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  it('uses Command on macOS', () => {
    useUi.setState({ platform: 'macos' });
    expect(press({ key: 't', ctrlKey: true }).handled).toBe(false);
    expect(press({ key: 't', metaKey: true }).handled).toBe(true);
  });

  it('switches tabs with Control+Tab on every platform', () => {
    const [first, second] = [useSession.getState().addTab(), useSession.getState().addTab()];
    for (const platform of ['linux', 'macos']) {
      useUi.setState({ platform });
      press({ key: 'Tab', ctrlKey: true });
      expect(useSession.getState().activeId).toBe(first.id);
      press({ key: 'Tab', ctrlKey: true, shiftKey: true });
      expect(useSession.getState().activeId).toBe(second.id);
    }
  });

  it('walks the folder by date with left and right, by name with up and down', () => {
    const step = vi.spyOn(actions, 'stepImage').mockResolvedValue();
    press({ key: 'ArrowLeft' });
    press({ key: 'ArrowRight' });
    press({ key: 'ArrowUp' });
    press({ key: 'ArrowDown' });
    expect(step.mock.calls).toEqual([
      ['prev', 'date'],
      ['next', 'date'],
      ['prev', 'name'],
      ['next', 'name'],
    ]);
  });

  it('zooms in with plus however the keyboard produces it', () => {
    useUi.setState({ viewport: { width: 800, height: 600 } });
    const media = { src: 'asset://localhost/a.png', mime: 'image/png' };
    const tab = useSession.getState().addTab({ status: 'ready', media, natural: { width: 4000, height: 2000 } });
    const scale = () => useSession.getState().tabs.find((other) => other.id === tab.id)?.view.scale;

    // Fitted, the picture is shown at 20%. Each press goes one zoom level up from there.
    const levels = [
      press({ key: '+' }),
      press({ key: '=' }),
      press({ key: '+', shiftKey: true }),
      press({ key: '=', ctrlKey: true }),
      press({ key: '+', ctrlKey: true, shiftKey: true }),
    ].map(() => scale());
    expect(levels.at(-1)).toBe(0.75);

    press({ key: '-' });
    expect(scale()).toBe(0.67);
    press({ key: '1' });
    expect(scale()).toBe(1);
    press({ key: '0' });
    expect(useSession.getState().tabs[0]?.view.mode).toBe('fit');
  });

  it('opens the dialogs', () => {
    press({ key: ',', ctrlKey: true });
    expect(useUi.getState().dialog).toBe('settings');
    useUi.setState({ dialog: null });
    press({ key: '?', shiftKey: true });
    expect(useUi.getState().dialog).toBe('shortcuts');
  });

  it('closes a dialog with Escape, and nothing else while it is open', () => {
    useUi.setState({ dialog: 'settings' });
    expect(press({ key: 't', ctrlKey: true }).handled).toBe(false);
    expect(useSession.getState().tabs).toHaveLength(0);

    expect(press({ key: 'Escape' }).handled).toBe(true);
    expect(useUi.getState().dialog).toBeNull();
  });

  it('leaves full screen with Escape', () => {
    const toggle = vi.spyOn(actions, 'toggleFullscreen').mockResolvedValue();
    expect(press({ key: 'Escape' }).handled).toBe(false);
    useUi.setState({ fullscreen: true });
    expect(press({ key: 'Escape' }).handled).toBe(true);
    expect(toggle).toHaveBeenCalledOnce();
  });

  it('stays out of the way of an open menu', () => {
    useUi.setState({ openMenus: 1 });
    expect(press({ key: 't', ctrlKey: true }).handled).toBe(false);
  });

  it('does not steal keys from a field that is being typed in', () => {
    const input = document.body.appendChild(document.createElement('input'));
    expect(press({ key: 'f' }, input).handled).toBe(false);
    expect(press({ key: 'ArrowLeft' }, input).handled).toBe(false);
    input.remove();
  });

  it('lets Space and Enter press the button that has the focus', () => {
    const video = { src: 'asset://localhost/a.mp4', mime: 'video/mp4', codec: 'h264' as const };
    const tab = useSession.getState().addTab({ status: 'ready', video });
    const paused = () => useSession.getState().tabs.find((other) => other.id === tab.id)?.playback.paused;

    const button = document.body.appendChild(document.createElement('button'));
    expect(press({ key: ' ' }, button).handled).toBe(false);
    expect(press({ key: 'Enter' }, button).handled).toBe(false);
    expect(paused()).toBe(false);

    // Anywhere else Space pauses the video, and other shortcuts work from the button too.
    expect(press({ key: ' ' }).handled).toBe(true);
    expect(paused()).toBe(true);
    expect(press({ key: 't', ctrlKey: true }, button).handled).toBe(true);
    button.remove();
  });
});

describe('shortcutHelp', () => {
  const keysFor = (mac: boolean, label: string) =>
    shortcutHelp(mac)
      .flatMap((group) => group.items)
      .find((item) => item.label === label)?.keys;

  it('shows the modifier of the platform', () => {
    expect(keysFor(false, 'Open images')).toEqual(['Ctrl', 'O']);
    expect(keysFor(true, 'Open images')).toEqual(['⌘', 'O']);
    expect(keysFor(true, 'Next tab')).toEqual(['Ctrl', 'Tab']);
  });

  it('has no two entries with the same label, which the dialog uses as keys', () => {
    const labels = shortcutHelp(false).flatMap((group) => group.items.map((item) => item.label));
    expect(new Set(labels).size).toBe(labels.length);
  });
});
