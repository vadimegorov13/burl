// Tooltips for buttons. Components write a plain `title`; this shows it sooner than the
// system would, in Burl's own look, and once one is up the next button's comes at once.
// Rows and other text keep the system's tooltip: theirs are long and rarely wanted.
import { placeTip, splitHint } from './lib/tip.js';

const DELAY = 450;
const STILL_WARM = 350; // moving on to the next button within this needs no wait

export function installTooltips(doc = document) {
  const win = doc.defaultView;
  let on = null; // { el, titles, named, timer }
  let tip = null;
  let hiddenAt = -Infinity;
  let watch = 0;

  // The system would show the button's title too, or its row's once the button has none,
  // so they're taken off while the pointer is there.
  const take = (el) => {
    const titles = [];
    for (let e = el; e; e = e.parentElement) {
      const t = e.getAttribute('title');
      if (t) {
        titles.push([e, t]);
        e.removeAttribute('title');
      }
    }
    const named = !el.hasAttribute('aria-label') && !el.textContent.trim();
    if (named) el.setAttribute('aria-label', titles[0][1]);
    return { el, titles, named, name: titles[0][1] };
  };
  const giveBack = ({ el, titles, named, name }) => {
    for (const [e, t] of titles) if (!e.hasAttribute('title')) e.setAttribute('title', t); // unless it has a new one by now
    if (named && el.getAttribute('aria-label') === name) el.removeAttribute('aria-label');
  };

  const show = () => {
    const el = on && on.el;
    if (!el || !el.getClientRects().length || doc.body.classList.contains('drag-active')) return;
    const { text, hint } = splitHint(on.name);
    const quick = !!tip || performance.now() - hiddenAt < STILL_WARM;
    if (tip) tip.remove();
    tip = doc.createElement('div');
    tip.className = `tip${quick ? ' at-once' : ''}`;
    tip.setAttribute('aria-hidden', 'true'); // the button already has these words
    tip.append(text);
    if (hint) tip.append(Object.assign(doc.createElement('span'), { className: 'tip-keys', textContent: hint }));
    doc.body.append(tip);
    const at = placeTip(el.getBoundingClientRect(), tip.offsetWidth, tip.offsetHeight, { w: win.innerWidth, h: win.innerHeight });
    Object.assign(tip.style, { left: `${at.left}px`, top: `${at.top}px`, transformOrigin: at.origin });
    // a button that goes away takes its tooltip along
    clearInterval(watch);
    watch = setInterval(() => !el.getClientRects().length && leave(), 200);
  };

  const leave = () => {
    if (!on) return;
    clearTimeout(on.timer);
    clearInterval(watch);
    giveBack(on);
    on = null;
    if (tip) {
      tip.remove();
      tip = null;
      hiddenAt = performance.now();
    }
  };

  // Pressing a key or the button, or scrolling, means it's been read.
  const dismiss = () => {
    leave();
    hiddenAt = -Infinity;
  };

  doc.addEventListener('mouseover', (e) => {
    const el = e.target.closest ? e.target.closest('button, a, [role="button"], [role="tab"]') : null;
    if (on && on.el === el) return;
    leave();
    if (!el || !el.getAttribute('title') || e.buttons) return;
    on = take(el);
    if (performance.now() - hiddenAt < STILL_WARM) show();
    else on.timer = setTimeout(show, DELAY);
  });
  doc.addEventListener('mouseleave', leave);
  win.addEventListener('blur', dismiss);
  for (const type of ['mousedown', 'keydown', 'wheel']) win.addEventListener(type, dismiss, { capture: true, passive: true });
}
