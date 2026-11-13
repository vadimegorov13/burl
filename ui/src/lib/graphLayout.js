// Assigns every commit a lane (column) and works out the line segments that
// cross each row. Commits must be ordered children-before-parents
// (git log --date-order guarantees this).
//
// Each row records:
//   before: lanes entering the row from the top    [{hash, color, dashed} | null]
//   col:    the column the commit's node sits in
//   parentEdges: lines leaving the node downward    [{to, color}]
// Lanes never move sideways, so a lane present in `before` that isn't this
// commit simply continues straight down.

export const WIP_HASH = '__WIP__';
export const PALETTE_SIZE = 10;

export function computeLayout(commits, { wip = false, head = null } = {}) {
  const rows = [];
  const index = new Map();
  let lanes = [];
  let colorCounter = 0;
  let width = 1;
  const nextColor = () => colorCounter++ % PALETTE_SIZE;

  const list = wip ? [{ hash: WIP_HASH, parents: head ? [head] : [], isWip: true }, ...commits] : commits;

  for (const c of list) {
    const before = lanes.slice();
    let col = lanes.findIndex((l) => l && l.hash === c.hash);
    let color;
    if (col === -1) {
      col = lanes.indexOf(null);
      if (col === -1) {
        col = lanes.length;
        lanes.push(null);
      }
      color = nextColor();
    } else {
      color = lanes[col].color;
    }

    // Other lanes that were also waiting for this commit end here.
    for (let i = 0; i < lanes.length; i++) {
      if (i !== col && lanes[i] && lanes[i].hash === c.hash) lanes[i] = null;
    }

    const parentEdges = [];
    if (c.parents.length === 0) {
      lanes[col] = null;
    } else {
      lanes[col] = { hash: c.parents[0], color, dashed: !!c.isWip };
      parentEdges.push({ to: col, color });
      for (let p = 1; p < c.parents.length; p++) {
        const ph = c.parents[p];
        let j = lanes.findIndex((l) => l && l.hash === ph);
        if (j === -1) {
          j = lanes.indexOf(null);
          if (j === -1) {
            j = lanes.length;
            lanes.push(null);
          }
          lanes[j] = { hash: ph, color: nextColor(), dashed: false };
        }
        parentEdges.push({ to: j, color: lanes[j].color });
      }
    }

    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();

    index.set(c.hash, rows.length);
    rows.push({
      hash: c.hash,
      col,
      color,
      before,
      parentEdges,
      isWip: !!c.isWip,
      isMerge: c.parents.length > 1,
      commit: c.isWip ? null : c,
    });
    width = Math.max(width, before.length, lanes.length, col + 1);
  }

  return { rows, index, width };
}
