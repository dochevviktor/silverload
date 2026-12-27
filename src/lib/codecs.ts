import type { VideoCodec } from '../api';

/** How each format is named when asking a webview about it, in the order they are preferred. */
const PROBES: readonly { codec: VideoCodec; type: string }[] = [
  { codec: 'h264', type: 'video/mp4; codecs="avc1.42E01E"' },
  { codec: 'vp9', type: 'video/webm; codecs="vp9"' },
  { codec: 'vp8', type: 'video/webm; codecs="vp8"' },
];

/**
 * The formats that `canPlay` does not rule out. It is `HTMLMediaElement.canPlayType`, which
 * answers with an empty string, `maybe` or `probably`.
 */
export function playableCodecs(canPlay: (type: string) => string): VideoCodec[] {
  return PROBES.filter((probe) => canPlay(probe.type) !== '').map((probe) => probe.codec);
}

/** The video formats this webview says it plays, best first. */
export function detectCodecs(): VideoCodec[] {
  const video = document.createElement('video');
  return playableCodecs((type) => video.canPlayType(type));
}
