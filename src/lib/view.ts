/**
 * The maths of looking at an image: fitting it to the window, zooming around a point and
 * panning. Everything here is a pure function of its arguments.
 */

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * How an image is shown.
 *
 * In `fit` mode the image is scaled to fit the viewport and `scale`, `x` and `y` are unused.
 * In `free` mode `scale` is absolute (1 means one image pixel per screen pixel) and `x`/`y` move
 * the centre of the image away from the centre of the viewport, in screen pixels.
 */
export interface View {
  mode: 'fit' | 'free';
  scale: number;
  x: number;
  y: number;
}

export const FIT: View = { mode: 'fit', scale: 1, x: 0, y: 0 };

export const MIN_SCALE = 0.02;
export const MAX_SCALE = 64;

/** The zoom levels the buttons and keys step through. */
export const ZOOM_STEPS = [0.02, 0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 32, 64];

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** The scale at which the whole image is visible. Small images are not blown up. */
export function fitScale(natural: Size, viewport: Size): number {
  if (natural.width <= 0 || natural.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return 1;
  return Math.min(viewport.width / natural.width, viewport.height / natural.height, 1);
}

/** The scale the image is actually drawn at. */
export function effectiveScale(view: View, natural: Size, viewport: Size): number {
  return view.mode === 'fit' ? fitScale(natural, viewport) : view.scale;
}

/**
 * Keeps the image on screen. Along an axis where it is smaller than the viewport it stays
 * centred; where it is larger it can move until its edge meets the edge of the viewport.
 */
export function clampOffset(offset: Point, scale: number, natural: Size, viewport: Size): Point {
  const within = (value: number, imageSize: number, viewportSize: number) => {
    const limit = (imageSize * scale - viewportSize) / 2;
    return limit > 0 ? clamp(value, -limit, limit) : 0;
  };
  return { x: within(offset.x, natural.width, viewport.width), y: within(offset.y, natural.height, viewport.height) };
}

/** Where the image is drawn: its scale and the offset of its centre. */
export function placement(view: View, natural: Size, viewport: Size): { scale: number } & Point {
  const scale = effectiveScale(view, natural, viewport);
  const offset = view.mode === 'fit' ? { x: 0, y: 0 } : clampOffset(view, scale, natural, viewport);
  return { scale, ...offset };
}

/**
 * Zooms to `scale`, keeping the image point under `anchor` where it is. `anchor` is measured
 * from the centre of the viewport, and defaults to that centre.
 */
export function zoomTo(view: View, natural: Size, viewport: Size, scale: number, anchor: Point = { x: 0, y: 0 }): View {
  const current = placement(view, natural, viewport);
  const next = clamp(scale, MIN_SCALE, MAX_SCALE);
  const ratio = next / current.scale;
  const offset = {
    x: anchor.x - (anchor.x - current.x) * ratio,
    y: anchor.y - (anchor.y - current.y) * ratio,
  };
  return { mode: 'free', scale: next, ...clampOffset(offset, next, natural, viewport) };
}

/** Zooms by a factor, as the mouse wheel does. */
export function zoomBy(view: View, natural: Size, viewport: Size, factor: number, anchor?: Point): View {
  return zoomTo(view, natural, viewport, effectiveScale(view, natural, viewport) * factor, anchor);
}

/** The next zoom level above or below the current scale. */
export function nextZoomStep(scale: number, direction: 'in' | 'out'): number {
  // Tolerance, so that a scale a rounding error away from a step does not count as a step.
  const epsilon = scale * 1e-3;
  if (direction === 'in') {
    return ZOOM_STEPS.find((step) => step > scale + epsilon) ?? MAX_SCALE;
  }
  return [...ZOOM_STEPS].reverse().find((step) => step < scale - epsilon) ?? MIN_SCALE;
}

/** Zooms to the next level, as the zoom buttons and the plus and minus keys do. */
export function zoomStep(view: View, natural: Size, viewport: Size, direction: 'in' | 'out'): View {
  return zoomTo(view, natural, viewport, nextZoomStep(effectiveScale(view, natural, viewport), direction));
}

/** Moves the image by a number of screen pixels. Does nothing while the image fits. */
export function panBy(view: View, natural: Size, viewport: Size, dx: number, dy: number): View {
  if (view.mode === 'fit') return view;
  return { ...view, ...clampOffset({ x: view.x + dx, y: view.y + dy }, view.scale, natural, viewport) };
}

/** Whether there is anything to pan: the image is larger than the viewport in some direction. */
export function canPan(view: View, natural: Size, viewport: Size): boolean {
  const scale = effectiveScale(view, natural, viewport);
  return natural.width * scale > viewport.width + 0.5 || natural.height * scale > viewport.height + 0.5;
}

/** Switches between fitting the window and actual size, as a double click does. */
export function toggleActualSize(view: View, natural: Size, viewport: Size, anchor?: Point): View {
  const showsActualSize = Math.abs(effectiveScale(view, natural, viewport) - 1) < 1e-3;
  // An image that fits at actual size has nothing to switch to, so it goes back to `fit`.
  if (view.mode === 'free' || showsActualSize) return FIT;
  return zoomTo(view, natural, viewport, 1, anchor);
}

/**
 * Turns a wheel event into a zoom factor. Pinch gestures arrive as wheel events with the
 * control key held and much smaller deltas, so they get a stronger response.
 */
export function wheelZoomFactor(deltaY: number, deltaMode: number, pinch: boolean): number {
  const LINE_HEIGHT = 16;
  const pixels = deltaMode === 1 ? deltaY * LINE_HEIGHT : deltaY;
  const factor = Math.exp(-pixels * (pinch ? 0.01 : 0.0015));
  return clamp(factor, 0.5, 2);
}
