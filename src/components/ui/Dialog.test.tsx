import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';

function setup() {
  const onClose = vi.fn();
  const view = render(
    <Dialog title="Example" onClose={onClose}>
      <button type="button">First</button>
      <button type="button">Last</button>
    </Dialog>
  );
  return { ...view, onClose, user: userEvent.setup() };
}

describe('Dialog', () => {
  it('is a modal dialog named by its title, and takes the focus', () => {
    setup();
    const dialog = screen.getByRole('dialog', { name: 'Example' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveFocus();
  });

  it('closes with its close button', async () => {
    const { user, onClose } = setup();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes when the backdrop is pressed, not when the dialog is', () => {
    const { onClose } = setup();
    fireEvent.pointerDown(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps Tab inside', async () => {
    const { user } = setup();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Last' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Last' })).toHaveFocus();
  });

  it('gives the focus back when it closes', () => {
    const button = document.body.appendChild(document.createElement('button'));
    button.focus();
    const { unmount } = setup();
    expect(button).not.toHaveFocus();
    unmount();
    expect(button).toHaveFocus();
    button.remove();
  });
});
