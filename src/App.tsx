import { useEffect } from 'react';
import { errorMessage, setWindowTitle } from './api';
import { SettingsDialog } from './components/dialogs/SettingsDialog';
import { ShortcutsDialog } from './components/dialogs/ShortcutsDialog';
import { StatusBar } from './components/statusbar/StatusBar';
import { TitleBar } from './components/titlebar/TitleBar';
import { Toasts } from './components/ui/Toasts';
import { Viewer } from './components/viewer/Viewer';
import { handleKeydown } from './lib/shortcuts';
import { startApp } from './store/actions';
import { useActiveTab } from './store/session';
import { toast, useUi } from './store/ui';

export function App() {
  const dialog = useUi((state) => state.dialog);
  const fullscreen = useUi((state) => state.fullscreen);
  const title = useActiveTab()?.title;

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    startApp().then(
      (stopApp) => {
        if (cancelled) stopApp();
        else stop = stopApp;
      },
      (error) => toast.error('Silverload could not start properly', errorMessage(error))
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  useEffect(() => {
    const onKeydown = (event: KeyboardEvent) => void handleKeydown(event);
    // The webview's own menu offers "Reload" and "Back", which make no sense here.
    const onContextMenu = (event: MouseEvent) => event.preventDefault();
    window.addEventListener('keydown', onKeydown);
    window.addEventListener('contextmenu', onContextMenu);
    return () => {
      window.removeEventListener('keydown', onKeydown);
      window.removeEventListener('contextmenu', onContextMenu);
    };
  }, []);

  // What the task bar and window switcher show.
  useEffect(() => {
    void setWindowTitle(title ? `${title} – Silverload` : 'Silverload').catch(() => undefined);
  }, [title]);

  return (
    <>
      {/* Full screen is for the picture alone. */}
      {!fullscreen && <TitleBar />}
      <Viewer />
      {!fullscreen && <StatusBar />}
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'shortcuts' && <ShortcutsDialog />}
      <Toasts />
    </>
  );
}
