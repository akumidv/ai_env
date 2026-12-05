// The image viewer's scale (docs/right-panel.md "Editor and image viewer in the central window"): fit, 100 %, − / +.
// Pure, so tests/file-view.test.mjs can load it. A scale of 1 is the image's own size in logical px.

export const ZOOM_FACTOR = 1.25, ZOOM_MIN = 0.05, ZOOM_MAX = 16;

const clamp = (scale) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));

// The scale that fits `natural` ({width, height}) into `box`: never above 1 (a small image keeps its size); 1 while
// either size is unknown.
export function fitScale(natural, box) {
  if (!natural?.width || !natural?.height || !box?.width || !box?.height) return 1;
  return clamp(Math.min(1, box.width / natural.width, box.height / natural.height));
}

// One step of − (step -1) or + (step 1) from `scale`; a step across 100 % stops there.
export function zoomed(scale, step) {
  const next = step > 0 ? scale * ZOOM_FACTOR : scale / ZOOM_FACTOR;
  if ((scale < 1 && next > 1) || (scale > 1 && next < 1)) return 1;
  return clamp(next);
}

export const percent = (scale) => `${Math.round(scale * 100)} %`;
