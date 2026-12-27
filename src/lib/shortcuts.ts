import * as actions from '../store/actions';
import { useSession } from '../store/session';
import { closeDialog, isOverlayOpen, openDialog, useUi } from '../store/ui';

/**
 * A key combination such as `mod+shift+t`. `mod` is Command on macOS and Control elsewhere.
 * Modifiers come in the order mod, ctrl, alt, shift.
 */
type Combo = string;

interface Shortcut {
  combos: Combo[];
  run: () => void;
}

const SHORTCUTS: Shortcut[] = [
  { combos: ['mod+o'], run: () => void actions.openFileDialog() },
  { combos: ['mod+t'], run: actions.newTab },
  { combos: ['mod+w'], run: actions.closeActiveTab },
  { combos: ['mod+shift+t'], run: actions.reopenClosedTab },
  { combos: ['mod+s'], run: () => void actions.saveSession() },
  { combos: ['mod+,'], run: () => openDialog('settings') },
  { combos: ['shift+?', '?', 'f1'], run: () => openDialog('shortcuts') },
  // Browsers switch tabs with Control+Tab on every platform, macOS included.
  { combos: ['mod+tab', 'ctrl+tab', 'mod+pagedown'], run: () => useSession.getState().cycle(1) },
  { combos: ['mod+shift+tab', 'ctrl+shift+tab', 'mod+pageup'], run: () => useSession.getState().cycle(-1) },

  // The arrows walk the folder: left and right by date, up and down by name.
  { combos: ['arrowleft'], run: () => void actions.stepImage('prev', 'date') },
  { combos: ['arrowright'], run: () => void actions.stepImage('next', 'date') },
  { combos: ['arrowup'], run: () => void actions.stepImage('prev', 'name') },
  { combos: ['arrowdown'], run: () => void actions.stepImage('next', 'name') },

  { combos: ['+', '=', 'shift++', 'mod+=', 'mod++', 'mod+shift++'], run: actions.zoomIn },
  { combos: ['-', 'mod+-'], run: actions.zoomOut },
  { combos: ['0', 'mod+0'], run: actions.zoomFit },
  { combos: ['1', 'mod+1'], run: actions.zoomActualSize },
  { combos: ['space'], run: actions.togglePlayback },
  { combos: ['f', 'f11'], run: () => void actions.toggleFullscreen() },
];

const BY_COMBO = new Map(SHORTCUTS.flatMap((shortcut) => shortcut.combos.map((combo) => [combo, shortcut.run])));

/** The combination a key event stands for, in the notation used above. */
export function comboOf(event: KeyboardEvent, mac: boolean): Combo {
  const mod = mac ? event.metaKey : event.ctrlKey;
  const parts = [];
  if (mod) parts.push('mod');
  // On macOS Control is a modifier of its own; elsewhere it already counted as `mod`.
  if (mac && event.ctrlKey) parts.push('ctrl');
  if (event.altKey) parts.push('alt');
  if (event.shiftKey) parts.push('shift');
  parts.push(event.key === ' ' ? 'space' : event.key.toLowerCase());
  return parts.join('+');
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

function activatesFocusedControl(event: KeyboardEvent): boolean {
  const onControl = event.target instanceof HTMLElement && event.target.closest('button, a, [role="tab"]') !== null;
  return onControl && (event.key === ' ' || event.key === 'Enter');
}

/** Runs the shortcut for a key event, if there is one. Returns whether it did. */
export function handleKeydown(event: KeyboardEvent): boolean {
  const { platform, fullscreen, dialog } = useUi.getState();
  const mac = platform === 'macos';

  if (event.key === 'Escape') {
    if (dialog) closeDialog();
    else if (fullscreen) void actions.toggleFullscreen();
    else return false;
    event.preventDefault();
    return true;
  }
  if (isOverlayOpen() || isTyping(event.target) || activatesFocusedControl(event)) return false;

  const run = BY_COMBO.get(comboOf(event, mac));
  if (!run) return false;

  event.preventDefault();
  run();
  return true;
}

export interface ShortcutHelp {
  keys: string[];
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutHelp[];
}

/** The shortcuts as shown to the user. `Mod` stands for the platform's main modifier. */
export function shortcutHelp(mac: boolean): ShortcutGroup[] {
  const mod = mac ? '⌘' : 'Ctrl';
  return [
    {
      title: 'Files and tabs',
      items: [
        { keys: [mod, 'O'], label: 'Open images' },
        { keys: [mod, 'T'], label: 'New tab' },
        { keys: [mod, 'W'], label: 'Close tab' },
        { keys: [mod, 'Shift', 'T'], label: 'Reopen closed tab' },
        { keys: ['Ctrl', 'Tab'], label: 'Next tab' },
        { keys: ['Ctrl', 'Shift', 'Tab'], label: 'Previous tab' },
        { keys: [mod, 'S'], label: 'Save tabs' },
      ],
    },
    {
      title: 'Folder',
      items: [
        { keys: ['←', '→'], label: 'Previous / next image by date' },
        { keys: ['↑', '↓'], label: 'Previous / next image by name' },
      ],
    },
    {
      title: 'View',
      items: [
        { keys: ['Scroll'], label: 'Zoom at the pointer' },
        { keys: ['+', '−'], label: 'Zoom in / out' },
        { keys: ['0', 'Middle click'], label: 'Fit to window' },
        { keys: ['1'], label: 'Actual size' },
        { keys: ['Double click'], label: 'Switch between fit and actual size' },
        { keys: ['Space'], label: 'Play / pause video' },
        { keys: ['F'], label: 'Full screen' },
      ],
    },
    {
      title: 'Application',
      items: [
        { keys: [mod, ','], label: 'Settings' },
        { keys: ['?'], label: 'Keyboard shortcuts' },
      ],
    },
  ];
}
