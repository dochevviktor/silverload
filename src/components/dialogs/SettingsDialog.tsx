import { useId } from 'react';
import type { FfmpegStatus, VideoCodec } from '../../api';
import { updateSettings } from '../../store/actions';
import { closeDialog, useUi } from '../../store/ui';
import { Dialog } from '../ui/Dialog';
import { Logo } from '../ui/Logo';
import { Switch } from '../ui/Switch';
import styles from './SettingsDialog.module.css';

const SOURCES = {
  bundled: 'bundled with Silverload',
  system: 'installed on this system',
  custom: 'set by SILVERLOAD_FFMPEG',
};

/** Says where FFmpeg comes from, or why GIFs will stay GIFs. */
function describeFfmpeg(ffmpeg: FfmpegStatus | null, playable: VideoCodec[]): string {
  if (!ffmpeg) return 'Looking for FFmpeg…';
  if (!ffmpeg.available) return 'FFmpeg was not found, so GIFs are shown as plain images.';
  const version = ffmpeg.version ? ` ${ffmpeg.version}` : '';
  const source = ffmpeg.source ? `, ${SOURCES[ffmpeg.source]}` : '';
  if (!ffmpeg.codecs.some((codec) => playable.includes(codec))) {
    return `FFmpeg${version}${source}, has no video format this system can play, so GIFs are shown as plain images.`;
  }
  return `Uses FFmpeg${version}${source}.`;
}

interface SettingRowProps {
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

function SettingRow({ title, description, checked, disabled, onChange }: SettingRowProps) {
  const titleId = useId();
  const descriptionId = useId();
  return (
    <div className={styles.row}>
      <div className={styles.text}>
        <p id={titleId} className={styles.title}>
          {title}
        </p>
        <p id={descriptionId} className={styles.description}>
          {description}
        </p>
      </div>
      <Switch checked={checked} disabled={disabled} labelledBy={titleId} describedBy={descriptionId} onChange={onChange} />
    </div>
  );
}

/** The settings. Each switch takes effect, and is saved, the moment it is flipped. */
export function SettingsDialog() {
  const settings = useUi((state) => state.settings);
  const ffmpeg = useUi((state) => state.ffmpeg);
  const codecs = useUi((state) => state.codecs);
  const version = useUi((state) => state.version);

  return (
    <Dialog title="Settings" onClose={closeDialog}>
      <SettingRow
        title="Remember tabs"
        description="Saves the open tabs when you quit and brings them back the next time you start."
        checked={settings.saveTabsOnExit}
        onChange={(saveTabsOnExit) => void updateSettings({ saveTabsOnExit })}
      />
      <SettingRow
        title="Play GIFs as video"
        description={`Converts animated GIFs so that they can be paused, scrubbed and slowed down. ${describeFfmpeg(ffmpeg, codecs)}`}
        checked={settings.gifToVideo}
        disabled={ffmpeg?.available === false && !settings.gifToVideo}
        onChange={(gifToVideo) => void updateSettings({ gifToVideo })}
      />

      <footer className={styles.about}>
        <Logo className={styles.logo} />
        <div>
          <p className={styles.title}>Silverload {version}</p>
          <p className={styles.description}>A thin and lite image browser, by Viktor Dochev.</p>
        </div>
      </footer>
    </Dialog>
  );
}
