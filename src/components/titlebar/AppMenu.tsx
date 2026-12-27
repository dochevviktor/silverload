import {
  BookmarkCheck,
  BookmarkX,
  FolderOpen,
  History,
  Keyboard,
  Maximize,
  Menu as MenuIcon,
  Plus,
  Save,
  Settings,
} from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import * as actions from '../../store/actions';
import { useSession } from '../../store/session';
import { openDialog, useUi } from '../../store/ui';
import { IconButton } from '../ui/IconButton';
import { Menu, type MenuEntry } from '../ui/Menu';

/** The application menu at the left end of the title bar. */
export function AppMenu() {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const close = useCallback(() => setPosition(null), []);

  const mac = useUi((state) => state.platform === 'macos');
  const savedTabCount = useUi((state) => state.savedTabCount);
  const hasClosedTabs = useSession((state) => state.closed.length > 0);
  const hasFiles = useSession((state) => state.tabs.some((tab) => tab.path !== null));

  const mod = mac ? '⌘' : 'Ctrl+';
  const shift = mac ? '⇧' : 'Shift+';
  const entries: MenuEntry[] = [
    { label: 'Open images…', icon: <FolderOpen />, shortcut: `${mod}O`, onSelect: () => void actions.openFileDialog() },
    { label: 'New tab', icon: <Plus />, shortcut: `${mod}T`, onSelect: actions.newTab },
    {
      label: 'Reopen closed tab',
      icon: <History />,
      shortcut: `${mod}${shift}T`,
      disabled: !hasClosedTabs,
      onSelect: actions.reopenClosedTab,
    },
    'separator',
    {
      label: 'Save tabs',
      icon: <Save />,
      shortcut: `${mod}S`,
      disabled: !hasFiles,
      onSelect: () => void actions.saveSession(),
    },
    {
      label: savedTabCount > 0 ? `Restore saved tabs (${savedTabCount})` : 'Restore saved tabs',
      icon: <BookmarkCheck />,
      disabled: savedTabCount === 0,
      onSelect: () => void actions.restoreSession(),
    },
    {
      label: 'Clear saved tabs',
      icon: <BookmarkX />,
      disabled: savedTabCount === 0,
      onSelect: () => void actions.clearSession(),
    },
    'separator',
    { label: 'Full screen', icon: <Maximize />, shortcut: 'F', onSelect: () => void actions.toggleFullscreen() },
    { label: 'Keyboard shortcuts', icon: <Keyboard />, shortcut: '?', onSelect: () => openDialog('shortcuts') },
    { label: 'Settings', icon: <Settings />, shortcut: `${mod},`, onSelect: () => openDialog('settings') },
  ];

  const toggle = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    setPosition(position || !rect ? null : { x: rect.left, y: rect.bottom + 4 });
  };

  return (
    <>
      <IconButton
        ref={buttonRef}
        label="Menu"
        // The tooltip would sit on top of the open menu.
        title={position ? '' : undefined}
        aria-haspopup="menu"
        aria-expanded={position !== null}
        onClick={toggle}>
        <MenuIcon />
      </IconButton>
      {position && <Menu label="Menu" entries={entries} position={position} anchor={buttonRef} onClose={close} />}
    </>
  );
}
