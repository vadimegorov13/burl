// Movement started from JavaScript. Everything CSS can do is in styles.css
// (--ease-out and the --t-* durations); docs/DESIGN.md, "Motion", has the rules.

export const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)'; // --ease-out
export const SLOW_MS = 200; // --t-slow
export const LEAVE_MS = 150; // --t-base: how long a message takes to fade away

/** The system asks for less movement. Read each time: it can change while Burl runs. */
export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** `behavior` for scrollTo and friends: smooth, unless less movement is wanted. */
export const scrollBehavior = () => (reducedMotion() ? 'auto' : 'smooth');

const running = new WeakMap(); // element -> its slide

/** Draws `el` `dy` px from its new place and slides it there. A slide already under way
 *  carries on from where the element is now, so quick changes never make it jump. */
export function slideFrom(el, dy) {
  if (reducedMotion() || !el.animate) return;
  const now = getComputedStyle(el).transform;
  const at = now && now !== 'none' ? new DOMMatrix(now).m42 : 0;
  running.get(el)?.cancel();
  if (Math.abs(at + dy) < 0.5) return;
  running.set(el, el.animate([{ transform: `translateY(${at + dy}px)` }, { transform: 'none' }], { duration: SLOW_MS, easing: EASE_OUT }));
}
