import { Pause, Play } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type RefObject } from 'react';
import { formatTime } from '../../lib/format';
import { togglePlayback } from '../../store/actions';
import { useSession, type Tab } from '../../store/session';
import styles from './VideoControls.module.css';

const RATES = [0.25, 0.5, 1, 2];

interface VideoControlsProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  tab: Tab;
}

/** Play, pause, scrub and change speed: the reason GIFs are converted to video at all. */
export function VideoControls({ videoRef, tab }: VideoControlsProps) {
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const { paused, rate } = tab.playback;

  // A GIF is a few seconds long, so the usual quarter-second `timeupdate` is far too coarse.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let frame = requestAnimationFrame(function tick() {
      setTime(video.currentTime);
      setDuration(Number.isFinite(video.duration) ? video.duration : 0);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [videoRef]);

  const nextRate = () => {
    const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length] ?? 1;
    useSession.getState().patchTab(tab.id, { playback: { ...tab.playback, rate: next } });
  };

  return (
    // Presses on the controls must not start dragging or zooming the picture behind them.
    <div
      className={styles.controls}
      role="group"
      aria-label="Video controls"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}>
      <button type="button" className={styles.button} aria-label={paused ? 'Play' : 'Pause'} onClick={togglePlayback}>
        {paused ? <Play /> : <Pause />}
      </button>
      <input
        type="range"
        className={styles.scrubber}
        aria-label="Position"
        min={0}
        max={duration || 1}
        step={0.01}
        value={Math.min(time, duration || 1)}
        style={{ '--progress': `${duration ? (time / duration) * 100 : 0}%` } as CSSProperties}
        onChange={(event) => {
          const video = videoRef.current;
          if (!video) return;
          video.currentTime = Number(event.currentTarget.value);
          setTime(video.currentTime);
        }}
      />
      <span className={styles.time}>
        {formatTime(time)} / {formatTime(duration)}
      </span>
      <button type="button" className={styles.rate} aria-label={`Speed ${rate}×`} title="Playback speed" onClick={nextRate}>
        {rate}×
      </button>
    </div>
  );
}
