// Controls that appear only when the pointer comes close: the button that hides
// the details, on the edge between the graph and the panel. They fade in over
// the last stretch of the approach rather than popping in.

export const NEAR = 24; // px from the control's edge: fully shown
export const FAR = 72; // px: gone

// 1 on the box or within `near` px of it, 0 from `far` px away, in between on the way.
export function nearness(x, y, r, near = NEAR, far = FAR) {
  const dx = Math.max(r.left - x, 0, x - r.right);
  const dy = Math.max(r.top - y, 0, y - r.bottom);
  const d = Math.hypot(dx, dy);
  if (d <= near) return 1;
  if (d >= far) return 0;
  return Math.round((1 - (d - near) / (far - near)) * 100) / 100;
}

// Keeps --near (0 to 1) on `el` as the pointer moves, at most once a frame, and
// the class `near` while it's above 0. Returns the function that stops it.
export function trackNearness(el, { near = NEAR, far = FAR, target = window } = {}) {
  let frame = 0;
  let at = null;
  let shown = -1;
  const show = (v) => {
    if (v === shown) return;
    shown = v;
    el.style.setProperty('--near', String(v));
    el.classList.toggle('near', v > 0);
  };
  const measure = () => {
    frame = 0;
    if (at) show(nearness(at.x, at.y, el.getBoundingClientRect(), near, far));
  };
  const onMove = (e) => {
    at = { x: e.clientX, y: e.clientY };
    if (!frame) frame = requestAnimationFrame(measure);
  };
  // the pointer left the window
  const onOut = (e) => {
    if (e.relatedTarget) return;
    at = null;
    show(0);
  };
  show(0);
  target.addEventListener('pointermove', onMove, { passive: true });
  target.addEventListener('mouseout', onOut);
  return () => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('mouseout', onOut);
    if (frame) cancelAnimationFrame(frame);
  };
}
