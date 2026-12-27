import { useEffect, useState } from 'react';
import { fetchBlob } from '../../api';
import type { Video } from '../../store/session';

export interface VideoSource {
  /** What the `<video>` element is given. */
  url: string;
  /** Whether the file was read successfully, which makes its format the suspect if it does not play. */
  fetched: boolean;
}

interface Loaded extends VideoSource {
  src: string;
}

/**
 * Turns a converted video into something a `<video>` element plays in every webview.
 *
 * On Linux, WebKitGTK leaves media to GStreamer, which can only read the scheme local files
 * are served under with a plugin that Tauri installs with packages, and which a binary that
 * is run on its own does not have. So the file is read into memory and played from a blob,
 * which needs no such help. Should reading fail, the element gets the address itself.
 *
 * Returns `undefined` while there is no video, or none that is ready yet.
 */
export function useVideoSource(video: Video | undefined): VideoSource | undefined {
  const [loaded, setLoaded] = useState<Loaded>();
  const src = video?.src;
  const mime = video?.mime;

  useEffect(() => {
    if (!src || !mime) return;
    let cancelled = false;
    let objectUrl: string | undefined;

    fetchBlob(src, mime).then(
      (blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ src, url: objectUrl, fetched: true });
      },
      () => {
        if (!cancelled) setLoaded({ src, url: src, fetched: false });
      }
    );

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src, mime]);

  // What was loaded for an earlier video must not be shown for this one.
  return loaded && loaded.src === src ? loaded : undefined;
}
