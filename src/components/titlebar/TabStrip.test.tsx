import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSession } from '../../store/session';
import { TabStrip } from './TabStrip';

const session = () => useSession.getState();
const titles = () => screen.getAllByRole('tab').map((tab) => within(tab).getByText(/\.png$/).textContent);
const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(name) });

/** Opens the context menu of a tab and picks an entry. */
async function choose(user: ReturnType<typeof userEvent.setup>, name: string, entry: string) {
  await user.pointer({ keys: '[MouseRight]', target: tab(name) });
  await user.click(screen.getByRole('menuitem', { name: entry }));
}

beforeEach(() => {
  for (const name of ['a.png', 'b.png', 'c.png']) {
    session().addTab({ title: name, path: `/pics/${name}`, status: 'ready' });
  }
});

describe('TabStrip', () => {
  it('shows a tab per image and marks the active one', () => {
    render(<TabStrip />);
    expect(titles()).toEqual(['a.png', 'b.png', 'c.png']);
    expect(tab('c.png')).toHaveAttribute('aria-selected', 'true');
    expect(tab('a.png')).toHaveAttribute('aria-selected', 'false');
    expect(tab('a.png')).toHaveAttribute('title', '/pics/a.png');
  });

  it('activates a tab when it is pressed', async () => {
    render(<TabStrip />);
    await userEvent.click(tab('a.png'));
    expect(tab('a.png')).toHaveAttribute('aria-selected', 'true');
    expect(session().tabs.map((other) => other.title)).toEqual(['a.png', 'b.png', 'c.png']);
  });

  it('activates the focused tab with the keyboard', async () => {
    render(<TabStrip />);
    tab('b.png').focus();
    await userEvent.keyboard('{Enter}');
    expect(tab('b.png')).toHaveAttribute('aria-selected', 'true');
  });

  it('closes a tab with its button, without activating it first', async () => {
    render(<TabStrip />);
    await userEvent.click(screen.getByRole('button', { name: 'Close a.png' }));
    expect(titles()).toEqual(['b.png', 'c.png']);
    expect(tab('c.png')).toHaveAttribute('aria-selected', 'true');
  });

  it('closes a tab with the middle mouse button', () => {
    render(<TabStrip />);
    fireEvent(tab('b.png'), new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    expect(titles()).toEqual(['a.png', 'c.png']);
  });

  it('shows what a tab is busy with', () => {
    session().patchTab(session().tabs[0]?.id ?? '', { status: 'loading' });
    session().patchTab(session().tabs[1]?.id ?? '', { status: 'error', error: 'Gone' });
    session().patchTab(session().tabs[2]?.id ?? '', { conversion: 40 });
    render(<TabStrip />);

    expect(within(tab('a.png')).getByLabelText('Loading')).toBeInTheDocument();
    expect(within(tab('b.png')).getByLabelText('Could not be opened')).toBeInTheDocument();
    expect(within(tab('c.png')).getByLabelText('Loading')).toBeInTheDocument();
  });

  describe('context menu', () => {
    it('closes the other tabs', async () => {
      const user = userEvent.setup();
      render(<TabStrip />);
      await choose(user, 'b.png', 'Close other tabs');
      expect(titles()).toEqual(['b.png']);
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('closes the tabs to the right', async () => {
      const user = userEvent.setup();
      render(<TabStrip />);
      await choose(user, 'a.png', 'Close tabs to the right');
      expect(titles()).toEqual(['a.png']);
    });

    it('closes the tab it was opened on', async () => {
      const user = userEvent.setup();
      render(<TabStrip />);
      await choose(user, 'a.png', 'Close');
      expect(titles()).toEqual(['b.png', 'c.png']);
    });

    it('duplicates the tab', async () => {
      const user = userEvent.setup();
      render(<TabStrip />);
      await choose(user, 'a.png', 'Duplicate');
      expect(titles()).toEqual(['a.png', 'a.png', 'b.png', 'c.png']);
    });

    it('offers only what makes sense', async () => {
      const user = userEvent.setup();
      render(<TabStrip />);
      await user.pointer({ keys: '[MouseRight]', target: tab('c.png') });
      expect(screen.getByRole('menuitem', { name: 'Close tabs to the right' })).toBeDisabled();
      expect(screen.getByRole('menuitem', { name: 'Reopen closed tab' })).toBeDisabled();
      expect(screen.getByRole('menuitem', { name: 'Close other tabs' })).toBeEnabled();
    });
  });

  describe('dragging', () => {
    /** Lays the tabs out 100 wide and 2 apart, as a browser would. */
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const index = screen.getAllByRole('tab').indexOf(this);
        return { left: 50 + index * 102, width: 100 } as DOMRect;
      });
    });

    it('moves a tab to where it is dropped', () => {
      render(<TabStrip />);
      const dragged = tab('a.png');
      fireEvent.pointerDown(dragged, { button: 0, clientX: 100 });
      fireEvent.pointerMove(dragged, { clientX: 320 });

      // While dragging, the tab follows the pointer and the others make room.
      expect(dragged.style.transform).toBe('translateX(204px)');
      expect(tab('b.png').style.transform).toBe('translateX(-102px)');
      expect(tab('c.png').style.transform).toBe('translateX(-102px)');

      fireEvent.pointerUp(dragged);
      expect(titles()).toEqual(['b.png', 'c.png', 'a.png']);
      expect(tab('a.png')).toHaveAttribute('aria-selected', 'true');
      expect(tab('a.png').style.transform).toBe('');
    });

    it('treats a press that barely moves as a click', () => {
      render(<TabStrip />);
      const pressed = tab('a.png');
      fireEvent.pointerDown(pressed, { button: 0, clientX: 100 });
      fireEvent.pointerMove(pressed, { clientX: 103 });
      fireEvent.pointerUp(pressed);
      expect(titles()).toEqual(['a.png', 'b.png', 'c.png']);
    });

    it('puts the tab back when the drag is interrupted', () => {
      render(<TabStrip />);
      const dragged = tab('a.png');
      fireEvent.pointerDown(dragged, { button: 0, clientX: 100 });
      fireEvent.pointerMove(dragged, { clientX: 320 });
      fireEvent.pointerCancel(dragged);
      expect(titles()).toEqual(['a.png', 'b.png', 'c.png']);
    });

    it('only starts with the main mouse button', () => {
      render(<TabStrip />);
      const pressed = tab('a.png');
      fireEvent.pointerDown(pressed, { button: 2, clientX: 100 });
      fireEvent.pointerMove(pressed, { clientX: 320 });
      fireEvent.pointerUp(pressed);
      expect(titles()).toEqual(['a.png', 'b.png', 'c.png']);
      expect(pressed).toHaveAttribute('aria-selected', 'false');
    });
  });
});
