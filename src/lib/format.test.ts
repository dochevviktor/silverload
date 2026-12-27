import { describe, expect, it } from 'vitest';
import { basename, formatBytes, formatKind, formatTime, formatZoom } from './format';

describe('formatBytes', () => {
  it('picks a readable unit', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(250 * 1024 * 1024)).toBe('250 MB');
    expect(formatBytes(3.2 * 1024 ** 3)).toBe('3.2 GB');
  });

  it('returns nothing for sizes that make no sense', () => {
    expect(formatBytes(-1)).toBe('');
    expect(formatBytes(Number.NaN)).toBe('');
  });
});

describe('formatZoom', () => {
  it('rounds to whole percent', () => {
    expect(formatZoom(1)).toBe('100%');
    expect(formatZoom(0.333)).toBe('33%');
    expect(formatZoom(64)).toBe('6400%');
  });

  it('keeps a decimal for very small scales', () => {
    expect(formatZoom(0.025)).toBe('2.5%');
    expect(formatZoom(0.05)).toBe('5%');
  });
});

describe('formatTime', () => {
  it('shows minutes, seconds and tenths', () => {
    expect(formatTime(0)).toBe('0:00.0');
    expect(formatTime(3.46)).toBe('0:03.4');
    expect(formatTime(75.9)).toBe('1:15.9');
  });

  it('treats an unknown duration as zero', () => {
    expect(formatTime(Number.NaN)).toBe('0:00.0');
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe('0:00.0');
  });
});

describe('basename', () => {
  it('handles both kinds of separator', () => {
    expect(basename('/home/me/pics/cat.png')).toBe('cat.png');
    expect(basename('C:\\Users\\me\\Pictures\\cat.png')).toBe('cat.png');
    expect(basename('cat.png')).toBe('cat.png');
    expect(basename('/home/me/pics/')).toBe('pics');
  });
});

describe('formatKind', () => {
  it('names the format', () => {
    expect(formatKind('image/png')).toBe('PNG');
    expect(formatKind('image/svg+xml')).toBe('SVG');
    expect(formatKind('image/x-icon')).toBe('ICO');
  });
});
