// How wide each card is drawn. The saved widths are what you dragged; in a
// window too small for them the details give way first, then the side bar, so
// the middle keeps room for commit messages. Nothing saved changes, so a wider
// window gets your widths back.

export const SIDE_MIN = 180;
export const SIDE_MAX = 520;
export const DETAIL_MIN = 280;
export const MAIN_MIN = 420;
const GAP = 6; // --gap: at both edges of the window and between cards

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * The widths to draw at, and how far each card can be dragged.
 * `detail` is the saved width of the details, or null when they're hidden or absent.
 */
export function fitCards(windowWidth, side, detail = null) {
  const shown = detail != null;
  const room = windowWidth - GAP * (shown ? 4 : 3) - MAIN_MIN; // for the side bar and the details together
  const wantSide = clamp(side, SIDE_MIN, SIDE_MAX);
  if (!shown) return { side: clamp(wantSide, SIDE_MIN, Math.max(SIDE_MIN, room)), sideMax: clamp(room, SIDE_MIN, SIDE_MAX), detail: null, detailMax: 0 };
  const d = clamp(detail, DETAIL_MIN, Math.max(DETAIL_MIN, room - wantSide));
  const s = clamp(wantSide, SIDE_MIN, Math.max(SIDE_MIN, room - d));
  return {
    side: s,
    sideMax: clamp(room - DETAIL_MIN, SIDE_MIN, SIDE_MAX),
    detail: d,
    detailMax: Math.max(DETAIL_MIN, room - s),
  };
}
