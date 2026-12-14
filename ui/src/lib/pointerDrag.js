// Drag and drop made of plain mouse events: press, move, release. The page
// draws its own drag image and finds the target itself, because HTML5
// dragover/drop never reach the page in Burl's window (Tauri keeps its native
// file-drop handler on for folders dropped from the desktop; see
// docs/DRAG_AND_DROP.md, section 1). It behaves the same in every web view.
//
// Nothing here knows about git. It is told how to read a source from an
// element, how to judge a target, what to show, and what to call on a drop,
// so tabs, Home and the rebase dialog can move onto it later.
//
//   const off = installPointerDrag(rootElement, {
//     source: (el) => ({ data, label }) | null,       // el: the closest [data-drag]
//     target: (el, data, point) => ({ data, hint }) | null,
//       // asked for the element under the pointer, then each of its ancestors;
//       // the first answer wins (a pill inside a row before the row)
//     drop: (data, targetData, point, targetEl, keys) => {},   // keys: { alt, shift, mod } held at the drop
//   });

const IGNORE = 'button, a, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [data-no-drag]';

export function installPointerDrag(root, options) {
  const o = {
    threshold: 5, // px the pointer moves (button down) before a drag starts
    dragAttr: 'data-drag', // marks what can be picked up
    springAttr: 'data-spring', // marks what opens when held over (a collapsed header, a folded folder)
    springDelay: 600,
    edge: 36, // px from a list's top or bottom where it scrolls
    maxSpeed: 18, // px per frame at the very edge
    scrollers: '', // selector of the lists that scroll at their edges
    bodyClass: 'pointer-dragging',
    sourceClass: 'drag-source',
    targetClass: 'drop-here',
    imageClass: 'drag-image',
    offset: { x: 14, y: 16 }, // drag image from the pointer, so it doesn't cover the target
    ignore: IGNORE, // pressing on these inside a source never starts a drag
    source: () => null,
    target: () => null,
    drop: () => {},
    cancel: () => {},
    spring: (el) => el.click(),
    // runs fn before the next frame (edge scrolling); a test can step frames itself
    frame: (fn) => window.requestAnimationFrame(fn),
    cancelFrame: (id) => window.cancelAnimationFrame(id),
    ...options,
  };

  let pending = null; // button down on a source, not moved far enough yet
  let drag = null; // a drag in progress
  let held = false; // cancelled while the button is still down: its release does nothing
  let swallowClick = false;
  let swallowContext = false;
  let frame = 0;

  const raf = (f) => o.frame(f);
  const unraf = (id) => o.cancelFrame(id);
  const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'));

  // ---------------------------------------------------------------- listeners

  function onDown(e) {
    if (e.button !== 0 || drag || pending) return;
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    const srcEl = t.closest(`[${o.dragAttr}]`);
    if (!srcEl || !root.contains(srcEl)) return;
    const no = t.closest(o.ignore);
    if (no && srcEl.contains(no)) return;
    const src = o.source(srcEl);
    if (!src) return;
    held = false;
    pending = { x: e.clientX, y: e.clientY, key: srcEl.getAttribute(o.dragAttr), src };
  }

  function onMove(e) {
    if (held) {
      if (!(e.buttons & 1)) held = false; // released where we couldn't hear it
      return;
    }
    if (pending && !drag) {
      if (!(e.buttons & 1)) {
        pending = null;
        return;
      }
      if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < o.threshold) return;
      start(e);
    }
    if (!drag) return;
    if (!(e.buttons & 1)) return stop(false); // the button came up outside the window
    e.preventDefault();
    drag.point = { x: e.clientX, y: e.clientY };
    place();
    update();
  }

  function onUp(e) {
    if (held) {
      if (e.button === 0) {
        held = false;
        swallowNextClick();
      }
      return;
    }
    if (pending && !drag) {
      pending = null;
      return;
    }
    if (!drag || e.button !== 0) return;
    const point = { x: e.clientX, y: e.clientY };
    const inside = point.x >= 0 && point.y >= 0 && point.x < window.innerWidth && point.y < window.innerHeight;
    drag.point = point;
    if (inside) update();
    const hit = inside ? drag.target : null;
    const data = drag.src.data;
    teardown();
    swallowNextClick();
    if (hit) o.drop(data, hit.data, point, hit.el, { alt: e.altKey, shift: e.shiftKey, mod: e.metaKey || e.ctrlKey });
    else o.cancel();
  }

  // A second button during a drag (the right one, say) cancels it.
  function onDownDuringDrag(e) {
    if (e.button === 0 && !drag) {
      // a fresh press: an earlier one ended where we couldn't hear it
      held = false;
      pending = null;
    }
    if (!drag || e.button === 0) return;
    e.preventDefault();
    e.stopPropagation();
    swallowContext = true;
    stop(true);
  }

  function onKey(e) {
    if (e.key !== 'Escape' || !(drag || pending)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (drag) stop(true);
    else {
      pending = null;
      held = true;
    }
  }

  function onClick(e) {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onContext(e) {
    if (pending && !drag) pending = null; // ⌃-click and the like: a menu, not a drag
    if (!swallowContext && !drag) return;
    swallowContext = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  const onBlur = () => (drag ? stop(true) : (pending = null));
  const onScroll = () => drag && update();
  const onNativeDrag = (e) => (pending || drag) && e.preventDefault();
  // Pressing on something you can drag and moving must never select text (or a word,
  // on a double-click): the press belongs to the drag.
  const onSelectStart = (e) => (pending || drag) && e.preventDefault();

  function swallowNextClick() {
    swallowClick = true;
    setTimeout(() => (swallowClick = false), 0); // only the click that belongs to this release
  }

  // ---------------------------------------------------------------- the drag

  function start(e) {
    const img = document.createElement('div');
    img.className = o.imageClass;
    const label = document.createElement('div');
    label.className = `${o.imageClass}-label`;
    label.textContent = pending.src.label || '';
    const hint = document.createElement('div');
    hint.className = `${o.imageClass}-hint`;
    img.append(label, hint);
    document.body.appendChild(img);
    document.body.classList.add(o.bodyClass, 'drag-active');
    const sel = window.getSelection && window.getSelection();
    if (sel && !sel.isCollapsed) sel.removeAllRanges();
    drag = { ...pending, point: { x: e.clientX, y: e.clientY }, img, hint, target: null, marked: new Set(), springKey: null, springTimer: 0, hintKey: null };
    pending = null;
    place();
    update();
    const mine = drag;
    const tick = () => {
      if (drag !== mine) return; // this drag is over (a frame loop never outlives its drag)
      if (edgeScroll()) update();
      frame = raf(tick);
    };
    frame = raf(tick);
  }

  function place() {
    drag.img.style.transform = `translate(${Math.round(drag.point.x + o.offset.x)}px, ${Math.round(drag.point.y + o.offset.y)}px)`;
  }

  // Each frame (start's tick): scroll a list the pointer is near the edge of,
  // and look again, since rows move under a still pointer.
  function edgeScroll() {
    if (!o.scrollers) return false;
    const { x, y } = drag.point;
    for (const el of root.querySelectorAll(o.scrollers)) {
      const r = el.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const top = y - r.top;
      const bottom = r.bottom - y;
      const speed = (d) => Math.max(1, Math.ceil(o.maxSpeed * (1 - d / o.edge)));
      const before = el.scrollTop;
      if (top < o.edge) el.scrollTop -= speed(top);
      else if (bottom < o.edge) el.scrollTop += speed(bottom);
      return el.scrollTop !== before;
    }
    return false;
  }

  // Finds the target under the pointer and marks the source, the target and the image.
  function update() {
    if (!drag) return;
    const { x, y } = drag.point;
    const hit = document.elementFromPoint(x, y);
    let found = null;
    for (let el = hit; el && el !== document.documentElement; el = el.parentElement) {
      const r = o.target(el, drag.src.data, drag.point);
      if (r) {
        found = { ...r, el };
        break;
      }
    }
    drag.target = found;

    // only one target lit, re-applied every time (rows re-render)
    const marks = new Set(found ? [found.el] : []);
    document.querySelectorAll(`[${o.dragAttr}="${esc(drag.key)}"]`).forEach((el) => marks.add(el));
    for (const el of drag.marked) {
      if (!marks.has(el)) el.classList.remove(o.targetClass, o.sourceClass);
    }
    for (const el of marks) {
      el.classList.toggle(o.targetClass, !!found && el === found.el);
      el.classList.toggle(o.sourceClass, el.getAttribute(o.dragAttr) === drag.key);
    }
    drag.marked = marks;

    drag.img.classList.toggle('none', !found);
    showHint(found ? found.hint : null);
    spring(hit);
  }

  // Hint parts: a string, or an array whose odd parts are names (bold).
  function showHint(hint) {
    const parts = hint == null ? [] : Array.isArray(hint) ? hint : [hint];
    const key = parts.join('\u0000');
    if (key === drag.hintKey) return;
    drag.hintKey = key;
    drag.hint.textContent = '';
    parts.forEach((p, i) => {
      if (i % 2) {
        const b = document.createElement('b');
        b.textContent = p;
        drag.hint.appendChild(b);
      } else drag.hint.appendChild(document.createTextNode(p));
    });
  }

  // Held over a collapsed header or folded folder for a moment: open it.
  function spring(hit) {
    const el = hit && hit.closest ? hit.closest(`[${o.springAttr}]`) : null;
    const key = el ? el.getAttribute(o.springAttr) : null;
    if (key === drag.springKey) return;
    clearTimeout(drag.springTimer);
    drag.springKey = key;
    if (!key) return;
    drag.springTimer = setTimeout(() => {
      if (!drag || drag.springKey !== key) return;
      const now = document.querySelector(`[${o.springAttr}="${esc(key)}"]`);
      drag.springKey = null;
      if (now) {
        o.spring(now);
        update();
      }
    }, o.springDelay);
  }

  function teardown() {
    if (!drag) return;
    unraf(frame);
    clearTimeout(drag.springTimer);
    for (const el of drag.marked) el.classList.remove(o.targetClass, o.sourceClass);
    drag.img.remove();
    document.body.classList.remove(o.bodyClass, 'drag-active');
    drag = null;
  }

  // Ends a drag without a drop. `buttonDown`: the release is still to come and must do nothing.
  function stop(buttonDown) {
    if (!drag) return;
    teardown();
    held = buttonDown;
    o.cancel();
  }

  root.addEventListener('mousedown', onDown);
  window.addEventListener('mousedown', onDownDuringDrag, true);
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mouseup', onUp, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('contextmenu', onContext, true);
  window.addEventListener('blur', onBlur);
  window.addEventListener('dragstart', onNativeDrag, true);
  document.addEventListener('selectstart', onSelectStart, true);
  document.addEventListener('scroll', onScroll, true);

  const uninstall = () => {
    stop(false);
    pending = null;
    root.removeEventListener('mousedown', onDown);
    window.removeEventListener('mousedown', onDownDuringDrag, true);
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mouseup', onUp, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('contextmenu', onContext, true);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('dragstart', onNativeDrag, true);
    document.removeEventListener('selectstart', onSelectStart, true);
    document.removeEventListener('scroll', onScroll, true);
  };
  uninstall.dragging = () => !!drag;
  return uninstall;
}
