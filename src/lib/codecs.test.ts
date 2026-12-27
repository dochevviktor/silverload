import { describe, expect, it, vi } from 'vitest';
import { detectCodecs, playableCodecs } from './codecs';

describe('playableCodecs', () => {
  it('lists what the webview does not rule out, best first', () => {
    expect(playableCodecs(() => 'probably')).toEqual(['h264', 'vp9', 'vp8']);
    expect(playableCodecs(() => 'maybe')).toEqual(['h264', 'vp9', 'vp8']);
  });

  it('leaves out what cannot be played', () => {
    // A Linux system without an H.264 decoder.
    expect(playableCodecs((type) => (type.startsWith('video/webm') ? 'probably' : ''))).toEqual(['vp9', 'vp8']);
    expect(playableCodecs(() => '')).toEqual([]);
  });

  it('asks about the container together with the codec', () => {
    const asked: string[] = [];
    playableCodecs((type) => {
      asked.push(type);
      return '';
    });
    expect(asked).toEqual(['video/mp4; codecs="avc1.42E01E"', 'video/webm; codecs="vp9"', 'video/webm; codecs="vp8"']);
  });
});

describe('detectCodecs', () => {
  it('asks a video element', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((type) => (type.includes('vp8') ? 'maybe' : ''));
    expect(detectCodecs()).toEqual(['vp8']);
  });
});
