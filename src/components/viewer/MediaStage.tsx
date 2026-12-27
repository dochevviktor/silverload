import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import { capturePointer } from '../../lib/pointer';
import { canPan, placement, wheelZoomFactor, type Point } from '../../lib/view';
import { pan, toggleZoom, videoPlaybackFailed, zoomFit, zoomWheel } from '../../store/actions';
import { getTab, useSession, type Tab } from '../../store/session';
import { useUi } from '../../store/ui';
import styles from './MediaStage.module.css';
import { useVideoSource } from './useVideoSource';
import { VideoControls } from './VideoControls';

/** Used for pictures that have no size of their own, as some SVGs do. */
const FALLBACK_SIZE = 512;
/** Above this scale single pixels are drawn sharp instead of smoothed. */
const PIXELATED_FROM = 4;
/** How long after the last wheel event zooming still counts as one gesture. */
const WHEEL_GESTURE_MS = 160;

const patch = (id: string, changes: Partial<Tab>) => useSession.getState().patchTab(id, changes);

/** Shows the picture or video of a tab, and lets the pointer zoom and move it. */
export function MediaStage({ tab }: { tab: Tab }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewport = useUi((state) => state.viewport);

  // While the pointer is zooming or dragging, the image follows it without easing.
  const [gesture, setGesture] = useState(false);
  const [dragging, setDragging] = useState(false);
  const lastPointer = useRef<Point | null>(null);
  const gestureTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const { media, natural, view, playback } = tab;
  const tabId = tab.id;
  // Until the video is ready to be shown, the GIF it was made from stays on screen.
  const video = useVideoSource(tab.video);

  // Track the size of the stage: fitting and panning both depend on it.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => useUi.setState({ viewport: { width: stage.clientWidth, height: stage.clientHeight } });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // The wheel zooms around the pointer. React listens passively, which could not stop the
  // webview from also zooming the whole page on a pinch, so this one is attached by hand.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      setGesture(true);
      clearTimeout(gestureTimer.current);
      gestureTimer.current = setTimeout(() => setGesture(false), WHEEL_GESTURE_MS);
      zoomWheel(wheelZoomFactor(event.deltaY, event.deltaMode, event.ctrlKey), {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
      });
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', onWheel);
      clearTimeout(gestureTimer.current);
    };
  }, []);

  // Keep the video element in step with the tab. A conversion that finishes swaps the picture
  // for a video without remounting the stage, hence the dependency on the source.
  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    element.playbackRate = playback.rate;
    if (playback.paused) element.pause();
    else void element.play().catch(() => undefined);
  }, [video?.url, playback.paused, playback.rate]);

  // Remember where playback was, for when the tab is shown again.
  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    return () => {
      const current = getTab(tabId);
      if (current) patch(tabId, { playback: { ...current.playback, time: element.currentTime } });
    };
  }, [video?.url, tabId]);

  if (!media) return null;

  const setNatural = (width: number, height: number) => {
    const next = { width: width || FALLBACK_SIZE, height: height || FALLBACK_SIZE };
    if (natural?.width !== next.width || natural.height !== next.height) patch(tabId, { natural: next });
  };

  const setPaused = (paused: boolean) => {
    const current = getTab(tabId);
    if (current && current.playback.paused !== paused) patch(tabId, { playback: { ...current.playback, paused } });
  };

  const anchorOf = (event: MouseEvent): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    lastPointer.current = { x: event.clientX, y: event.clientY };
    capturePointer(event.currentTarget, event.pointerId);
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent) => {
    const last = lastPointer.current;
    if (!last) return;
    pan(event.clientX - last.x, event.clientY - last.y);
    lastPointer.current = { x: event.clientX, y: event.clientY };
  };

  const endDrag = () => {
    lastPointer.current = null;
    setDragging(false);
  };

  // Until the size of the picture is known there is nothing sensible to draw.
  const placed = natural ? placement(view, natural, viewport) : null;
  const style: CSSProperties =
    placed && natural
      ? {
          width: natural.width,
          height: natural.height,
          // Whole pixels, so that an image shown at actual size is not blurred by half a pixel.
          transform: `translate(${Math.round(viewport.width / 2 + placed.x - (natural.width * placed.scale) / 2)}px, ${Math.round(
            viewport.height / 2 + placed.y - (natural.height * placed.scale) / 2
          )}px) scale(${placed.scale})`,
          imageRendering: placed.scale >= PIXELATED_FROM ? 'pixelated' : undefined,
        }
      : { visibility: 'hidden' };

  const pannable = natural ? canPan(view, natural, viewport) : false;

  return (
    <div
      ref={stageRef}
      className={styles.stage}
      data-pannable={pannable || undefined}
      data-dragging={dragging || undefined}
      data-instant={gesture || dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={(event) => toggleZoom(anchorOf(event))}
      onMouseDown={(event) => {
        // Stops the middle button from starting auto-scroll or pasting.
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button === 1) zoomFit();
      }}>
      {video ? (
        <video
          ref={videoRef}
          className={styles.media}
          style={style}
          src={video.url}
          autoPlay={!playback.paused}
          loop
          muted
          playsInline
          onLoadedMetadata={(event) => {
            const element = event.currentTarget;
            setNatural(element.videoWidth, element.videoHeight);
            if (playback.time > 0) element.currentTime = playback.time;
          }}
          onPlay={() => setPaused(false)}
          onPause={() => setPaused(true)}
          onError={() => videoPlaybackFailed(tabId, video.fetched)}
        />
      ) : (
        <img
          className={styles.media}
          style={style}
          src={media.src}
          alt={tab.title}
          draggable={false}
          onLoad={(event) => setNatural(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
          onError={() => patch(tabId, { status: 'error', error: 'The image data could not be decoded.' })}
        />
      )}
      {video && <VideoControls videoRef={videoRef} tab={tab} />}
    </div>
  );
}
