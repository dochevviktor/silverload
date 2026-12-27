import { CircleAlert, LoaderCircle } from 'lucide-react';
import { useSession, useActiveTab } from '../../store/session';
import { useUi } from '../../store/ui';
import { DropOverlay } from './DropOverlay';
import { EmptyState } from './EmptyState';
import { MediaStage } from './MediaStage';
import styles from './Viewer.module.css';

/** The area below the title bar: the image of the active tab, or what stands in for it. */
export function Viewer() {
  const tab = useActiveTab();
  const dropping = useUi((state) => state.dropping);

  let content;
  if (!tab || tab.status === 'empty') {
    content = <EmptyState />;
  } else if (tab.status === 'error') {
    content = (
      <div className={styles.message} role="alert">
        <CircleAlert className={styles.errorIcon} />
        <h2>This file could not be opened</h2>
        <p className={styles.detail}>{tab.error}</p>
        <button type="button" className={styles.button} onClick={() => useSession.getState().closeTab(tab.id)}>
          Close tab
        </button>
      </div>
    );
  } else if (!tab.media) {
    content = (
      <div className={styles.message}>
        <LoaderCircle className={styles.spinner} aria-label="Loading" />
      </div>
    );
  } else {
    // A fresh stage per tab, so nothing of one tab's pointer or video state leaks into the next.
    content = <MediaStage key={tab.id} tab={tab} />;
  }

  return (
    <main className={styles.viewer}>
      {content}
      {dropping && <DropOverlay />}
    </main>
  );
}
