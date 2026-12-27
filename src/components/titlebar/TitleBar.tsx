import { Plus } from 'lucide-react';
import { newTab } from '../../store/actions';
import { useUi } from '../../store/ui';
import { IconButton } from '../ui/IconButton';
import { AppMenu } from './AppMenu';
import { TabStrip } from './TabStrip';
import styles from './TitleBar.module.css';
import { WindowControls } from './WindowControls';

/**
 * The top of the window: menu, tabs and window buttons in one row. Its empty areas move the
 * window when dragged.
 */
export function TitleBar() {
  const mac = useUi((state) => state.platform === 'macos');
  return (
    <header className={styles.bar} data-mac={mac || undefined} data-tauri-drag-region>
      <AppMenu />
      <TabStrip />
      <IconButton label="New tab" className={styles.add} onClick={newTab}>
        <Plus />
      </IconButton>
      <div className={styles.spacer} data-tauri-drag-region />
      {/* macOS draws its own window buttons, on the left. */}
      {!mac && <WindowControls />}
    </header>
  );
}
