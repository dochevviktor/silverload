import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { useUi } from '../../store/ui';
import { Menu, type MenuEntry } from './Menu';

function setup(extra: Partial<Parameters<typeof Menu>[0]> = {}) {
  const onClose = vi.fn();
  const open = vi.fn();
  const save = vi.fn();
  const remove = vi.fn();
  const entries: MenuEntry[] = [
    { label: 'Open', shortcut: 'Ctrl+O', onSelect: open },
    { label: 'Save', disabled: true, onSelect: save },
    'separator',
    { label: 'Remove', onSelect: remove },
  ];
  const view = render(<Menu label="Test menu" entries={entries} position={{ x: 10, y: 20 }} onClose={onClose} {...extra} />);
  return { ...view, onClose, open, save, remove, user: userEvent.setup() };
}

describe('Menu', () => {
  it('lists its entries, with shortcuts and separators', () => {
    setup();
    expect(screen.getByRole('menu', { name: 'Test menu' })).toBeInTheDocument();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['OpenCtrl+O', 'Save', 'Remove']);
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('runs the chosen entry and closes', async () => {
    const { user, open, onClose } = setup();
    await user.click(screen.getByRole('menuitem', { name: /Open/ }));
    expect(open).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not run disabled entries', async () => {
    const { user, save, onClose } = setup();
    expect(screen.getByRole('menuitem', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('menuitem', { name: 'Save' }));
    expect(save).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('takes the focus and walks the enabled entries with the arrow keys', async () => {
    const { user } = setup();
    expect(screen.getByRole('menu')).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /Open/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /Open/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: /Open/ })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveFocus();
  });

  it('starts at the last entry when going up', async () => {
    const { user } = setup();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveFocus();
  });

  it('runs the focused entry with Enter', async () => {
    const { user, remove } = setup();
    await user.keyboard('{End}{Enter}');
    expect(remove).toHaveBeenCalledOnce();
  });

  it('closes on Escape and keeps the key to itself', async () => {
    const { user, onClose } = setup();
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    await user.keyboard('{Escape}');
    window.removeEventListener('keydown', outside);

    expect(onClose).toHaveBeenCalledOnce();
    expect(outside).not.toHaveBeenCalled();
  });

  it('closes when something else is pressed', async () => {
    const { user, onClose } = setup();
    await user.click(screen.getByRole('menu'));
    expect(onClose).not.toHaveBeenCalled();
    await user.click(document.body);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('leaves presses on its own button to that button', async () => {
    const button = document.body.appendChild(document.createElement('button'));
    const { user, onClose } = setup({ anchor: { current: button } });
    await user.click(button);
    expect(onClose).not.toHaveBeenCalled();
    button.remove();
  });

  it('closes when the window loses the focus or changes size', () => {
    const { onClose } = setup();
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('resize'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('tells the shortcuts that it is open, and gives the focus back', () => {
    const button = document.body.appendChild(document.createElement('button'));
    button.focus();
    const { unmount } = setup();
    expect(useUi.getState().openMenus).toBe(1);

    unmount();
    expect(useUi.getState().openMenus).toBe(0);
    expect(button).toHaveFocus();
    button.remove();
  });

  it('stays inside the window', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 300 } as DOMRect);
    setup({ position: { x: window.innerWidth - 20, y: window.innerHeight - 20 } });
    expect(screen.getByRole('menu')).toHaveStyle({
      left: `${window.innerWidth - 206}px`,
      top: `${window.innerHeight - 306}px`,
    });
  });
});
