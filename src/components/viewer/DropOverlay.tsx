import { ImagePlus } from 'lucide-react';
import styles from './DropOverlay.module.css';

/** Shown while files are dragged over the window. */
export function DropOverlay() {
  return (
    <div className={styles.overlay}>
      <div className={styles.frame}>
        <ImagePlus />
        <p>Drop images to open them</p>
      </div>
    </div>
  );
}
