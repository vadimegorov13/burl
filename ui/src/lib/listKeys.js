// Where the arrow keys lead in a list or a menu, apart from the screen so it can be tested.

/** The row a key moves to, or null when the key doesn't move. */
export function moveTo(key, index, count, { page = 10, horizontal = false } = {}) {
  if (!count) return null;
  const [prev, next] = horizontal ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
  const at = (i) => Math.max(0, Math.min(count - 1, i));
  if (key === next) return index < 0 ? 0 : at(index + 1);
  if (key === prev) return index < 0 ? count - 1 : at(index - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'PageDown') return at(Math.max(0, index) + page);
  if (key === 'PageUp') return at(Math.max(0, index) - page);
  return null;
}

/** The next name that starts with what's typed; the same letter again goes on to the one after. */
export function typeTo(names, index, typed) {
  const q = typed.toLowerCase();
  if (!q) return -1;
  const same = [...q].every((c) => c === q[0]);
  const want = same ? q[0] : q;
  const from = same ? index + 1 : Math.max(0, index);
  for (let n = 0; n < names.length; n++) {
    const i = (from + n) % names.length;
    if (names[i].toLowerCase().startsWith(want)) return i;
  }
  return -1;
}

export const canPick = (it) => !!it && it.type !== 'separator' && !it.header && !it.note && it.enabled !== false && !it.disabled;

/** The items of the deepest open menu on a path like [3, 0]: item 3's submenu, its first item. */
export const menuAt = (items, path) => path.slice(0, -1).reduce((list, i) => (list[i] && list[i].submenu) || [], items);

/**
 * What a key does in a menu whose open path is `path` (the last number is the
 * selected item, -1 for none): { path } to move, { pick } to choose, or null.
 */
export function menuKey(items, path, key) {
  const list = menuAt(items, path);
  const head = path.slice(0, -1);
  const at = path[path.length - 1];
  const step = (from, dir) => {
    for (let n = 1; n <= list.length; n++) {
      const i = (from + dir * n + list.length * 2) % list.length;
      if (canPick(list[i])) return { path: [...head, i] };
    }
    return { path };
  };
  const into = () => {
    const sub = list[at].submenu;
    return { path: [...path, sub.findIndex(canPick)] };
  };
  if (key === 'ArrowDown') return step(at, 1);
  if (key === 'ArrowUp') return step(at < 0 ? 0 : at, -1);
  if (key === 'Home') return step(-1, 1);
  if (key === 'End') return step(0, -1);
  if (key === 'ArrowRight') return canPick(list[at]) && list[at].submenu ? into() : null;
  if (key === 'ArrowLeft' || key === 'Escape') return head.length ? { path: head } : null;
  if (key === 'Enter' || key === ' ') {
    if (!canPick(list[at])) return null;
    return list[at].submenu ? into() : { pick: list[at].id };
  }
  if (key.length === 1) {
    const own = list.find((it) => canPick(it) && it.key === key.toLowerCase());
    if (own) return { pick: own.id };
    const i = typeTo(list.map((it) => (canPick(it) ? it.label : '')), at, key);
    return i >= 0 ? { path: [...head, i] } : null;
  }
  return null;
}
