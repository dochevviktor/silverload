import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { useUi } from './store/ui';
import { installFakeBackend, type FakeBackend } from './test/fakeBackend';

let backend: FakeBackend;
const windowTitles = () => backend.callsTo('plugin:window|set_title').map((call) => call.value);

/** Renders the application and waits until it has started. */
async function start() {
  const view = render(<App />);
  await waitFor(() => expect(useUi.getState().version).toBe('6.0.0'));
  return view;
}

beforeEach(() => {
  backend = installFakeBackend();
  backend.addImage('/pics/a.png');
  backend.addImage('/pics/b.png');
});

describe('App', () => {
  it('starts empty', async () => {
    await start();
    expect(screen.getByRole('heading', { name: 'Drop images here' })).toBeInTheDocument();
    expect(screen.getByRole('tablist')).toBeEmptyDOMElement();
    expect(screen.getByText('No image')).toBeInTheDocument();
    expect(windowTitles()).toEqual(['Silverload']);
  });

  it('shows the files it was started with, and names the window after the one in front', async () => {
    backend.startupFiles = ['/pics/a.png', '/pics/b.png'];
    await start();

    expect(await screen.findByAltText('a.png')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    await waitFor(() => expect(windowTitles().at(-1)).toBe('a.png – Silverload'));

    await userEvent.click(screen.getByRole('tab', { name: /b\.png/ }));
    expect(screen.getByAltText('b.png')).toBeInTheDocument();
    await waitFor(() => expect(windowTitles().at(-1)).toBe('b.png – Silverload'));
  });

  it('brings back the tabs of the last time when they are remembered', async () => {
    backend.settings = { saveTabsOnExit: true, gifToVideo: false };
    backend.savedTabs = [
      { id: 'one', title: 'a.png', path: '/pics/a.png', active: false },
      { id: 'two', title: 'b.png', path: '/pics/b.png', active: true },
    ];
    await start();
    expect(await screen.findByAltText('b.png')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /b\.png/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('responds to keyboard shortcuts', async () => {
    const user = userEvent.setup();
    await start();

    await user.keyboard('{Control>}t{/Control}');
    await user.keyboard('{Control>}t{/Control}');
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    await user.keyboard('{Control>}w{/Control}');
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });

  it('opens and closes the dialogs from the keyboard', async () => {
    const user = userEvent.setup();
    await start();

    await user.keyboard('{Control>},{/Control}');
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    // Shortcuts are out of reach while a dialog is open.
    await user.keyboard('{Control>}t{/Control}');
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.keyboard('?');
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
  });

  it('leaves only the picture in full screen', async () => {
    const user = userEvent.setup();
    backend.startupFiles = ['/pics/a.png'];
    await start();
    await screen.findByAltText('a.png');

    await user.keyboard('f');
    await waitFor(() => expect(screen.queryByRole('tablist')).not.toBeInTheDocument());
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
    expect(screen.getByAltText('a.png')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(await screen.findByRole('tablist')).toBeInTheDocument();
    expect(backend.callsTo('plugin:window|set_fullscreen').map((call) => call.value)).toEqual([true, false]);
  });

  it('keeps the webview from showing its own context menu', async () => {
    await start();
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('shows messages and lets them be dismissed', async () => {
    backend.startupFiles = ['/pics/notes.txt'];
    await start();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open notes.txt');

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says so when it cannot start', async () => {
    backend.failing.add('bootstrap');
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Silverload could not start properly');
  });

  it('stops listening when it goes away', async () => {
    const { unmount } = await start();
    unmount();
    await backend.emit('open-files', ['/pics/a.png']);
    expect(backend.callsTo('open_image')).toEqual([]);
  });
});
