import { describe, expect, it } from 'vitest';
import {
  FIT,
  MAX_SCALE,
  MIN_SCALE,
  canPan,
  clampOffset,
  effectiveScale,
  fitScale,
  nextZoomStep,
  panBy,
  placement,
  toggleActualSize,
  wheelZoomFactor,
  zoomBy,
  zoomStep,
  zoomTo,
  type View,
} from './view';

const viewport = { width: 800, height: 600 };
const large = { width: 4000, height: 2000 };
const small = { width: 100, height: 50 };

describe('fitScale', () => {
  it('shrinks a large image until all of it is visible', () => {
    expect(fitScale(large, viewport)).toBe(0.2);
    expect(fitScale({ width: 1000, height: 3000 }, viewport)).toBe(0.2);
  });

  it('does not enlarge a small image', () => {
    expect(fitScale(small, viewport)).toBe(1);
  });

  it('survives sizes that are not known yet', () => {
    expect(fitScale({ width: 0, height: 0 }, viewport)).toBe(1);
    expect(fitScale(large, { width: 0, height: 0 })).toBe(1);
  });
});

describe('placement', () => {
  it('centres a fitted image whatever offset the view carries', () => {
    expect(placement({ mode: 'fit', scale: 3, x: 50, y: 50 }, large, viewport)).toEqual({ scale: 0.2, x: 0, y: 0 });
  });

  it('uses the scale and offset of a free view', () => {
    expect(placement({ mode: 'free', scale: 1, x: -100, y: 40 }, large, viewport)).toEqual({ scale: 1, x: -100, y: 40 });
  });

  it('pulls an image back when the window grew around it', () => {
    const view: View = { mode: 'free', scale: 1, x: -1600, y: -700 };
    expect(placement(view, large, viewport)).toEqual({ scale: 1, x: -1600, y: -700 });
    expect(placement(view, large, { width: 3000, height: 1800 })).toEqual({ scale: 1, x: -500, y: -100 });
  });
});

describe('clampOffset', () => {
  it('keeps an image that is smaller than the viewport in the middle', () => {
    expect(clampOffset({ x: 300, y: -300 }, 1, small, viewport)).toEqual({ x: 0, y: 0 });
  });

  it('stops where the edge of the image meets the edge of the viewport', () => {
    // 4000x2000 in 800x600 leaves 1600 and 700 pixels to move in each direction.
    expect(clampOffset({ x: 5000, y: 5000 }, 1, large, viewport)).toEqual({ x: 1600, y: 700 });
    expect(clampOffset({ x: -5000, y: -5000 }, 1, large, viewport)).toEqual({ x: -1600, y: -700 });
    expect(clampOffset({ x: 12, y: -34 }, 1, large, viewport)).toEqual({ x: 12, y: -34 });
  });

  it('treats each axis on its own', () => {
    const wide = { width: 2000, height: 100 };
    expect(clampOffset({ x: 400, y: 400 }, 1, wide, viewport)).toEqual({ x: 400, y: 0 });
  });
});

describe('zoomTo', () => {
  /** The image pixel that is under a point of the viewport. */
  const imagePointAt = (view: View, anchor: { x: number; y: number }) => {
    const placed = placement(view, large, viewport);
    return { x: (anchor.x - placed.x) / placed.scale, y: (anchor.y - placed.y) / placed.scale };
  };

  it('keeps the point under the pointer where it is', () => {
    const anchor = { x: 120, y: -80 };
    const before = imagePointAt(FIT, anchor);
    const zoomed = zoomTo(FIT, large, viewport, 1, anchor);
    const after = imagePointAt(zoomed, anchor);

    expect(zoomed.mode).toBe('free');
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('zooms around the centre by default', () => {
    expect(zoomTo(FIT, large, viewport, 2)).toEqual({ mode: 'free', scale: 2, x: 0, y: 0 });
  });

  it('stays within the zoom limits', () => {
    expect(zoomTo(FIT, large, viewport, 1000).scale).toBe(MAX_SCALE);
    expect(zoomTo(FIT, large, viewport, 0).scale).toBe(MIN_SCALE);
  });

  it('re-centres when zooming out makes the image fit again', () => {
    const corner: View = { mode: 'free', scale: 1, x: 1600, y: 700 };
    expect(zoomTo(corner, large, viewport, 0.1, { x: 300, y: 200 })).toEqual({ mode: 'free', scale: 0.1, x: 0, y: 0 });
  });
});

describe('zoomBy', () => {
  it('multiplies the scale that is on screen, also from a fitted view', () => {
    expect(zoomBy(FIT, large, viewport, 2).scale).toBeCloseTo(0.4);
    expect(zoomBy({ mode: 'free', scale: 2, x: 0, y: 0 }, large, viewport, 0.5).scale).toBe(1);
  });
});

describe('zoom steps', () => {
  it('moves to the next level above or below', () => {
    expect(nextZoomStep(1, 'in')).toBe(1.25);
    expect(nextZoomStep(1, 'out')).toBe(0.75);
    expect(nextZoomStep(0.2, 'in')).toBe(0.25);
    expect(nextZoomStep(0.2, 'out')).toBe(0.1);
  });

  it('is not fooled by rounding errors', () => {
    expect(nextZoomStep(0.1 + 0.2 - 0.05, 'in')).toBe(0.33);
    expect(nextZoomStep(0.25000001, 'out')).toBe(0.1);
  });

  it('stops at the limits', () => {
    expect(nextZoomStep(MAX_SCALE, 'in')).toBe(MAX_SCALE);
    expect(nextZoomStep(MIN_SCALE, 'out')).toBe(MIN_SCALE);
  });

  it('steps a fitted view from the scale it is shown at', () => {
    expect(zoomStep(FIT, large, viewport, 'in')).toMatchObject({ mode: 'free', scale: 0.25 });
    expect(zoomStep(FIT, large, viewport, 'out')).toMatchObject({ mode: 'free', scale: 0.1 });
  });
});

describe('panBy', () => {
  it('moves a zoomed image and stops at its edge', () => {
    const view: View = { mode: 'free', scale: 1, x: 0, y: 0 };
    expect(panBy(view, large, viewport, 30, -20)).toMatchObject({ x: 30, y: -20 });
    expect(panBy(view, large, viewport, 99999, 0)).toMatchObject({ x: 1600, y: 0 });
  });

  it('leaves a fitted image alone', () => {
    expect(panBy(FIT, large, viewport, 30, -20)).toBe(FIT);
  });
});

describe('canPan', () => {
  it('is true only when the image is larger than the viewport', () => {
    expect(canPan(FIT, large, viewport)).toBe(false);
    expect(canPan({ mode: 'free', scale: 1, x: 0, y: 0 }, large, viewport)).toBe(true);
    expect(canPan({ mode: 'free', scale: 4, x: 0, y: 0 }, small, viewport)).toBe(false);
    expect(canPan({ mode: 'free', scale: 16, x: 0, y: 0 }, small, viewport)).toBe(true);
  });
});

describe('toggleActualSize', () => {
  it('goes from fit to actual size and back', () => {
    const actual = toggleActualSize(FIT, large, viewport);
    expect(actual).toMatchObject({ mode: 'free', scale: 1 });
    expect(toggleActualSize(actual, large, viewport)).toBe(FIT);
  });

  it('goes back to fit from any other zoom', () => {
    expect(toggleActualSize({ mode: 'free', scale: 3, x: 10, y: 10 }, large, viewport)).toBe(FIT);
  });

  it('has nothing to switch to when the image already fits at actual size', () => {
    expect(effectiveScale(FIT, small, viewport)).toBe(1);
    expect(toggleActualSize(FIT, small, viewport)).toBe(FIT);
  });
});

describe('wheelZoomFactor', () => {
  it('zooms in when scrolling up and out when scrolling down', () => {
    expect(wheelZoomFactor(-100, 0, false)).toBeGreaterThan(1);
    expect(wheelZoomFactor(100, 0, false)).toBeLessThan(1);
    expect(wheelZoomFactor(0, 0, false)).toBe(1);
  });

  it('undoes itself: up then down returns to the start', () => {
    expect(wheelZoomFactor(-120, 0, false) * wheelZoomFactor(120, 0, false)).toBeCloseTo(1);
  });

  it('reacts more strongly to pinch gestures and to line based wheels', () => {
    expect(wheelZoomFactor(-10, 0, true)).toBeGreaterThan(wheelZoomFactor(-10, 0, false));
    expect(wheelZoomFactor(-3, 1, false)).toBeCloseTo(wheelZoomFactor(-48, 0, false));
  });

  it('never jumps by more than a factor of two', () => {
    expect(wheelZoomFactor(-100000, 0, false)).toBe(2);
    expect(wheelZoomFactor(100000, 0, false)).toBe(0.5);
  });
});
