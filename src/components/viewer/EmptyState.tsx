import { FolderOpen } from 'lucide-react';
import { openFileDialog, restoreSession } from '../../store/actions';
import { useSession } from '../../store/session';
import { useUi } from '../../store/ui';
import { Logo } from '../ui/Logo';
import styles from './EmptyState.module.css';

/** What a tab without an image shows: how to get one. */
export function EmptyState() {
  const mac = useUi((state) => state.platform === 'macos');
  const savedTabCount = useUi((state) => state.savedTabCount);
  const hasFiles = useSession((state) => state.tabs.some((tab) => tab.path !== null));

  return (
    <div className={styles.empty}>
      <Logo variant="mark" className={styles.logo} />
      <h1 className={styles.title}>Drop images here</h1>
      <p className={styles.hint}>or pick them from your files</p>

      <div className={styles.actions}>
        <button type="button" className={styles.primary} onClick={() => void openFileDialog()}>
          <FolderOpen />
          Open images
          <kbd>{mac ? '⌘O' : 'Ctrl+O'}</kbd>
        </button>
        {savedTabCount > 0 && !hasFiles && (
          <button type="button" className={styles.secondary} onClick={() => void restoreSession()}>
            {savedTabCount === 1 ? 'Restore 1 saved tab' : `Restore ${savedTabCount} saved tabs`}
          </button>
        )}
      </div>

      <p className={styles.keys}>
        <span>
          <kbd>←</kbd> <kbd>→</kbd> browse the folder by date
        </span>
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> by name
        </span>
        <span>
          <kbd>?</kbd> all shortcuts
        </span>
      </p>
    </div>
  );
}
