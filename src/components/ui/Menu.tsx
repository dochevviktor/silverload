import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useUi } from '../../store/ui';
import styles from './Menu.module.css';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  /** Shown on the right, for example `Ctrl+O`. */
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}

export type MenuEntry = MenuItem | 'separator';

interface MenuProps {
  /** Names the menu for assistive technology. */
  label: string;
  entries: MenuEntry[];
  /** Where the top left corner goes, in window coordinates. The menu moves to stay on screen. */
  position: { x: number; y: number };
  /** The button that opens the menu. Clicking it is left to the button, which closes the menu. */
  anchor?: RefObject<HTMLElement | null>;
  onClose: () => void;
}

const MARGIN = 6;

/** A popup menu, used for the application menu and for context menus. */
export function Menu({ label, entries, position, anchor, onClose }: MenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState(position);

  // Keep the whole menu inside the window.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const { width, height } = menu.getBoundingClientRect();
    setPlaced({
      x: Math.max(MARGIN, Math.min(position.x, window.innerWidth - width - MARGIN)),
      y: Math.max(MARGIN, Math.min(position.y, window.innerHeight - height - MARGIN)),
    });
  }, [position.x, position.y]);

  // Take the keyboard while open, and give it back afterwards.
  useEffect(() => {
    const previous = document.activeElement;
    menuRef.current?.focus();
    useUi.setState((state) => ({ openMenus: state.openMenus + 1 }));
    return () => {
      useUi.setState((state) => ({ openMenus: state.openMenus - 1 }));
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    const closeIfOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !anchor?.current?.contains(target)) onClose();
    };
    document.addEventListener('pointerdown', closeIfOutside, true);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', closeIfOutside, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);

  const focusItem = (pick: (items: HTMLElement[], current: number) => number) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
    const next = items[pick(items, items.indexOf(document.activeElement as HTMLElement))];
    next?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Keys pressed in a menu belong to the menu, not to the shortcuts behind it.
    event.stopPropagation();
    switch (event.key) {
      case 'ArrowDown':
        focusItem((items, current) => (current + 1) % items.length);
        break;
      case 'ArrowUp':
        focusItem((items, current) => (current <= 0 ? items.length - 1 : current - 1));
        break;
      case 'Home':
        focusItem(() => 0);
        break;
      case 'End':
        focusItem((items) => items.length - 1);
        break;
      case 'Escape':
      case 'Tab':
        onClose();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return createPortal(
    <div
      ref={menuRef}
      className={styles.menu}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: placed.x, top: placed.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}>
      {entries.map((entry, index) =>
        entry === 'separator' ? (
          <div key={index} className={styles.separator} role="separator" />
        ) : (
          <button
            key={index}
            type="button"
            role="menuitem"
            className={styles.item}
            disabled={entry.disabled}
            onClick={() => {
              onClose();
              entry.onSelect();
            }}>
            <span className={styles.icon}>{entry.icon}</span>
            <span className={styles.label}>{entry.label}</span>
            {entry.shortcut && <span className={styles.shortcut}>{entry.shortcut}</span>}
          </button>
        )
      )}
    </div>,
    document.body
  );
}
