import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSession } from '../../store/session';
import { useUi } from '../../store/ui';
import { installFakeBackend, type FakeBackend } from '../../test/fakeBackend';
import { TitleBar } from './TitleBar';

let backend: FakeBackend;
const session = () => useSession.getState();

beforeEach(() => {
  backend = installFakeBackend();
  backend.addImage('/pics/a.png');
  backend.addImage('/pics/b.png');
});

/** Opens the application menu and picks an entry. */
async function choose(entry: string | RegExp) {
  await userEvent.click(screen.getByRole('button', { name: 'Menu' }));
  await userEvent.click(screen.getByRole('menuitem', { name: entry }));
}

describe('TitleBar', () => {
  it('adds a tab with the plus button', async () => {
    render(<TitleBar />);
    await userEvent.click(screen.getByRole('button', { name: 'New tab' }));
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByRole('tab')).toHaveTextContent('New tab');
  });

  it('lets its empty areas move the window', () => {
    const { container } = render(<TitleBar />);
    expect(container.querySelectorAll('[data-tauri-drag-region]').length).toBeGreaterThanOrEqual(2);
    // Buttons must stay buttons: a drag region on them would swallow their clicks.
    for (const button of screen.getAllByRole('button')) {
      expect(button).not.toHaveAttribute('data-tauri-drag-region');
    }
  });

  describe('window buttons', () => {
    it('minimise, maximise and close the window', async () => {
      render(<TitleBar />);
      await userEvent.click(screen.getByRole('button', { name: 'Minimize' }));
      await userEvent.click(screen.getByRole('button', { name: 'Maximize' }));
      await userEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(backend.calls.map((call) => call.command)).toEqual([
        'plugin:window|minimize',
        'plugin:window|toggle_maximize',
        'plugin:window|close',
      ]);
    });

    it('offer to restore a maximised window', () => {
      useUi.setState({ maximized: true });
      render(<TitleBar />);
      expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    });

    it('are left to the system on macOS', () => {
      useUi.setState({ platform: 'macos' });
      render(<TitleBar />);
      expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Menu' })).toBeInTheDocument();
    });
  });

  describe('menu', () => {
    it('opens and closes with its button', async () => {
      render(<TitleBar />);
      const button = screen.getByRole('button', { name: 'Menu' });
      expect(button).toHaveAttribute('aria-expanded', 'false');

      expect(button).toHaveAttribute('title', 'Menu');

      await userEvent.click(button);
      expect(screen.getByRole('menu', { name: 'Menu' })).toBeInTheDocument();
      expect(button).toHaveAttribute('aria-expanded', 'true');
      // No tooltip on top of the open menu.
      expect(button).toHaveAttribute('title', '');

      await userEvent.click(button);
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('opens the file picker', async () => {
      backend.picked = ['/pics/a.png'];
      render(<TitleBar />);
      await choose(/Open images/);
      expect(await screen.findByRole('tab', { name: /a\.png/ })).toBeInTheDocument();
    });

    it('shows the shortcuts of the platform', async () => {
      render(<TitleBar />);
      await userEvent.click(screen.getByRole('button', { name: 'Menu' }));
      expect(screen.getByRole('menuitem', { name: /Open images/ })).toHaveTextContent('Ctrl+O');
      expect(screen.getByRole('menuitem', { name: /Reopen closed tab/ })).toHaveTextContent('Ctrl+Shift+T');
    });

    it('shows Command shortcuts on macOS', async () => {
      useUi.setState({ platform: 'macos' });
      render(<TitleBar />);
      await userEvent.click(screen.getByRole('button', { name: 'Menu' }));
      expect(screen.getByRole('menuitem', { name: /Open images/ })).toHaveTextContent('⌘O');
      expect(screen.getByRole('menuitem', { name: /Reopen closed tab/ })).toHaveTextContent('⌘⇧T');
    });

    it('only offers what can be done', async () => {
      render(<TitleBar />);
      await userEvent.click(screen.getByRole('button', { name: 'Menu' }));
      expect(screen.getByRole('menuitem', { name: /Save tabs/ })).toBeDisabled();
      expect(screen.getByRole('menuitem', { name: 'Restore saved tabs' })).toBeDisabled();
      expect(screen.getByRole('menuitem', { name: 'Clear saved tabs' })).toBeDisabled();
      expect(screen.getByRole('menuitem', { name: /Reopen closed tab/ })).toBeDisabled();
    });

    it('saves, restores and clears the tabs', async () => {
      session().addTab({ title: 'a.png', path: '/pics/a.png', status: 'ready' });
      render(<TitleBar />);

      await choose(/Save tabs/);
      expect(backend.savedTabs).toMatchObject([{ path: '/pics/a.png' }]);

      await userEvent.click(screen.getByRole('button', { name: 'Close a.png' }));
      await choose('Restore saved tabs (1)');
      expect(await screen.findByRole('tab', { name: /a\.png/ })).toBeInTheDocument();

      await choose('Clear saved tabs');
      expect(backend.savedTabs).toEqual([]);
    });

    it('reopens a closed tab', async () => {
      session().addTab({ title: 'a.png', path: '/pics/a.png', status: 'ready' });
      render(<TitleBar />);
      await userEvent.click(screen.getByRole('button', { name: 'Close a.png' }));
      await choose(/Reopen closed tab/);
      expect(await screen.findByRole('tab', { name: /a\.png/ })).toBeInTheDocument();
    });

    it('opens the dialogs and full screen', async () => {
      render(<TitleBar />);
      await choose(/Settings/);
      expect(useUi.getState().dialog).toBe('settings');
      await choose(/Keyboard shortcuts/);
      expect(useUi.getState().dialog).toBe('shortcuts');
      await choose(/Full screen/);
      expect(backend.callsTo('plugin:window|set_fullscreen')).toMatchObject([{ value: true }]);
    });
  });
});
