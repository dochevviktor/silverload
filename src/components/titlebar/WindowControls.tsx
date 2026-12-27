import { Copy, Minus, Square, X } from 'lucide-react';
import { closeWindow, minimizeWindow, toggleMaximizeWindow } from '../../api';
import { useUi } from '../../store/ui';
import styles from './WindowControls.module.css';

/** Minimise, maximise and close, for the platforms where the window has no native title bar. */
export function WindowControls() {
  const maximized = useUi((state) => state.maximized);
  return (
    <div className={styles.controls}>
      <button type="button" className={styles.button} aria-label="Minimize" onClick={() => void minimizeWindow()}>
        <Minus />
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label={maximized ? 'Restore' : 'Maximize'}
        onClick={() => void toggleMaximizeWindow()}>
        {maximized ? <Copy className={styles.restore} /> : <Square className={styles.maximize} />}
      </button>
      <button type="button" className={styles.close} aria-label="Close" onClick={() => void closeWindow()}>
        <X />
      </button>
    </div>
  );
}
