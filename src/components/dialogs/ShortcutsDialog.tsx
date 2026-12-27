import { shortcutHelp } from '../../lib/shortcuts';
import { closeDialog, useUi } from '../../store/ui';
import { Dialog } from '../ui/Dialog';
import styles from './ShortcutsDialog.module.css';

/** Lists every keyboard and mouse shortcut. */
export function ShortcutsDialog() {
  const mac = useUi((state) => state.platform === 'macos');
  return (
    <Dialog title="Keyboard shortcuts" onClose={closeDialog}>
      {shortcutHelp(mac).map((group) => (
        <section key={group.title} className={styles.group}>
          <h3>{group.title}</h3>
          <dl>
            {group.items.map((item) => (
              <div key={item.label} className={styles.item}>
                <dt>{item.label}</dt>
                <dd>
                  {item.keys.map((key) => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Dialog>
  );
}
