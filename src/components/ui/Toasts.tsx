import { CircleAlert, Info, X } from 'lucide-react';
import { dismissToast, useUi } from '../../store/ui';
import styles from './Toasts.module.css';

/** Short messages that appear in a corner and go away by themselves. */
export function Toasts() {
  const toasts = useUi((state) => state.toasts);
  return (
    <div className={styles.stack}>
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={styles.toast}
          data-kind={toast.kind}
          role={toast.kind === 'error' ? 'alert' : 'status'}>
          <span className={styles.icon}>{toast.kind === 'error' ? <CircleAlert /> : <Info />}</span>
          <div className={styles.text}>
            <p className={styles.message}>{toast.message}</p>
            {toast.detail && <p className={styles.detail}>{toast.detail}</p>}
          </div>
          <button type="button" className={styles.dismiss} aria-label="Dismiss" onClick={() => dismissToast(toast.id)}>
            <X />
          </button>
        </div>
      ))}
    </div>
  );
}
