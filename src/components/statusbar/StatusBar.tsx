import { ArrowDownAZ, CalendarClock, ChevronLeft, ChevronRight, Maximize, Minus, Plus, Scan } from 'lucide-react';
import { formatBytes, formatKind, formatZoom } from '../../lib/format';
import { effectiveScale } from '../../lib/view';
import { setOrder, stepImage, toggleFullscreen, toggleZoom, zoomFit, zoomIn, zoomOut } from '../../store/actions';
import { useActiveTab, useSession } from '../../store/session';
import { useUi } from '../../store/ui';
import { IconButton } from '../ui/IconButton';
import styles from './StatusBar.module.css';

/** The bottom of the window: what is shown, where it sits in its folder, and the zoom. */
export function StatusBar() {
  const tab = useActiveTab();
  const order = useSession((state) => state.order);
  const viewport = useUi((state) => state.viewport);

  const info = tab?.status === 'ready' ? tab.info : undefined;
  const natural = tab?.natural;
  const shown = info !== undefined && natural !== undefined;
  const scale = tab && natural ? effectiveScale(tab.view, natural, viewport) : 1;
  const folder = tab?.folder?.order === order ? tab.folder : undefined;
  const byName = order === 'name';

  return (
    <footer className={styles.bar}>
      <div className={styles.details}>
        {info ? (
          <>
            <span className={styles.name} title={info.path}>
              {info.name}
            </span>
            {natural && (
              <span>
                {natural.width} × {natural.height}
              </span>
            )}
            <span>{formatBytes(info.size)}</span>
            <span>{tab?.video ? 'GIF as video' : formatKind(info.mime)}</span>
          </>
        ) : (
          <span className={styles.idle}>No image</span>
        )}
        {tab?.conversion !== undefined && (
          <span className={styles.conversion} role="status">
            <span className={styles.meter}>
              <span style={{ width: `${tab.conversion}%` }} />
            </span>
            Converting to video… {tab.conversion}%
          </span>
        )}
      </div>

      <div className={styles.group}>
        <button
          type="button"
          className={styles.order}
          title={
            byName
              ? 'Browsing the folder by name. Click to browse by date.'
              : 'Browsing the folder by date. Click to browse by name.'
          }
          aria-label={`Folder order: ${byName ? 'name' : 'date'}`}
          onClick={() => setOrder(byName ? 'date' : 'name')}>
          {byName ? <ArrowDownAZ /> : <CalendarClock />}
          {byName ? 'Name' : 'Date'}
        </button>
        <IconButton label="Previous image" disabled={!info} onClick={() => void stepImage('prev')}>
          <ChevronLeft />
        </IconButton>
        <span className={styles.position} aria-label="Position in folder">
          {folder ? `${folder.index === null ? '–' : folder.index + 1} / ${folder.total}` : '– / –'}
        </span>
        <IconButton label="Next image" disabled={!info} onClick={() => void stepImage('next')}>
          <ChevronRight />
        </IconButton>
      </div>

      <div className={styles.group}>
        <IconButton label="Zoom out" disabled={!shown} onClick={zoomOut}>
          <Minus />
        </IconButton>
        <button
          type="button"
          className={styles.zoom}
          title="Switch between fit and actual size"
          aria-label={`Zoom ${formatZoom(scale)}`}
          disabled={!shown}
          onClick={() => toggleZoom()}>
          {shown ? formatZoom(scale) : '–'}
        </button>
        <IconButton label="Zoom in" disabled={!shown} onClick={zoomIn}>
          <Plus />
        </IconButton>
        <IconButton label="Fit to window" disabled={!shown || tab?.view.mode === 'fit'} onClick={zoomFit}>
          <Scan />
        </IconButton>
        <IconButton label="Full screen" onClick={() => void toggleFullscreen()}>
          <Maximize />
        </IconButton>
      </div>
    </footer>
  );
}
