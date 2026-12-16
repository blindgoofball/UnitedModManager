// Page zoom for the keyboard and the mouse wheel. The window has no menu, and Electron's zoom shortcuts
// come from its default menu, so they went with it. Ctrl+wheel only asks (the zoom-changed event).

export type ZoomAction = 'in' | 'out' | 'reset';

/** The step Electron's own zoom menu items use, about 10%. */
export const ZOOM_STEP = 0.5;

/** Chromium's limits, 25% and 500%, as zoom levels (each level is a factor of 1.2). */
export const MIN_ZOOM_LEVEL = Math.log(0.25) / Math.log(1.2);
export const MAX_ZOOM_LEVEL = Math.log(5) / Math.log(1.2);

/** The parts of Electron's before-input-event Input that matter here. */
export interface KeyInput {
  type: string;
  key: string;
  control: boolean;
  alt: boolean;
  meta: boolean;
}

/**
 * Ctrl with plus, equals, minus or 0, the same keys as a browser. Goes by the character, which covers the
 * keypad too, and leaves the keypad 0 alone when Num Lock is off, since Ctrl+Insert is Copy.
 */
export function zoomActionForKey(input: KeyInput): ZoomAction | null {
  if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return null;
  if (input.key === '=' || input.key === '+') return 'in';
  if (input.key === '-') return 'out';
  if (input.key === '0') return 'reset';
  return null;
}

export function clampZoomLevel(level: number): number {
  return Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, level));
}

/** Moves to the next step, so zooming back from a limit lands on the usual levels again. */
export function nextZoomLevel(level: number, action: ZoomAction): number {
  if (action === 'reset') return 0;
  const steps = level / ZOOM_STEP;
  const next = action === 'in' ? (Math.floor(steps) + 1) * ZOOM_STEP : (Math.ceil(steps) - 1) * ZOOM_STEP;
  return clampZoomLevel(next);
}
