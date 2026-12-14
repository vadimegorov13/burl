// Takes the website's pictures of Burl with the test driver (scripts/drive.mjs).
//   SET=main|drag|conflict|theme node scripts/drive.mjs scripts/site-shots/shots.mjs --settings <settings.json>
const SET = process.env.SET || 'main';
const waitFor = (js, sel, n = 120) => js(`for (let i = 0; i < ${n} && !document.querySelector(${JSON.stringify(sel)}); i++) await new Promise((r) => setTimeout(r, 50)); return !!document.querySelector(${JSON.stringify(sel)})`);
const tidy = (js) => js(`document.querySelectorAll('.toast .icon-btn').forEach((b) => b.click()); return true`);

export default async ({ js, shot, sleep, click, key, menu, type, log }) => {
  await sleep(2600);
  await tidy(js);
  if (SET === 'theme') {
    await click('.g-row', "Merge branch 'feature/search'");
    await sleep(900);
    await shot(`theme-${process.env.THEME}`);
    return;
  }
  if (SET === 'drag') {
    // drag feature/albums onto main in the side bar; the drop menu opens with Merge first and selected
    await click('.g-row', "Merge branch 'feature/search'");
    await sleep(600);
    await js(`
      const rows = [...document.querySelectorAll('[data-drag]')];
      const src = rows.find((e) => e.getAttribute('data-drag') === 'local:feature/albums');
      const dst = rows.find((e) => e.getAttribute('data-drag') === 'local:main');
      const a = src.getBoundingClientRect(), b = dst.getBoundingClientRect();
      const ev = (type, x, y, el) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'mouseup' ? 0 : 1 }));
      ev('mousedown', a.x + 30, a.y + a.height / 2, src);
      for (let i = 1; i <= 10; i++) ev('mousemove', a.x + 30 + i * 2, a.y + a.height / 2 + ((b.y - a.y) * i) / 10, document);
      await new Promise((r) => setTimeout(r, 150));
      ev('mouseup', b.x + 40, b.y + b.height / 2, document);
      return true;`);
    await waitFor(js, '.mn-item.primary');
    await sleep(400);
    await shot('drag-merge');
    await key('Escape');
    return;
  }
  if (SET === 'conflict') {
    await click('.file-row', 'upload.js');
    await waitFor(js, '.ce-conflict');
    await sleep(400);
    await shot('conflict');
    return;
  }
  // the graph, with a merge selected
  await click('.g-row', "Merge branch 'feature/search'");
  await sleep(1200);
  await shot('graph');
  // staging lines
  await click('.g-row.wip');
  await sleep(600);
  await click('.file-row', 'lightbox.js');
  await waitFor(js, '.dv-table');
  await sleep(300);
  await js(`const rows = [...document.querySelectorAll('.dl.selectable.add')]; rows.slice(0, 2).forEach((r) => r.click()); return rows.length`);
  await sleep(300);
  await shot('stage');
  await key('Escape');
  await sleep(300);
  // image diff
  await click('.file-row', 'cover.png');
  await waitFor(js, '.md-sides');
  await sleep(700);
  await shot('image');
  await key('Escape');
  await sleep(300);
  // blame and history
  await click('.g-row', 'Search places too');
  await sleep(700);
  await click('.file-row', 'search.js', { button: 2 });
  await sleep(250);
  await click('.mn-item', 'Blame');
  await waitFor(js, '.blame-table');
  await sleep(500);
  await shot('blame');
  await click('.dv-head .btn', 'History');
  await waitFor(js, '.fh-row');
  await sleep(800);
  await shot('history');
  await key('Escape');
  await sleep(300);
  // interactive rebase
  await click('.g-row', 'Columns that fit the window', { button: 2 });
  await sleep(250);
  await click('.mn-item', 'Interactive rebase');
  await waitFor(js, '.rb-row');
  await js(`const rows = [...document.querySelectorAll('.rb-row')]; [...rows[1].querySelectorAll('.rb-seg button')].find((b) => b.textContent === 'Reword').click(); return true`);
  await sleep(150);
  await type('.rb-row.a-reword textarea', 'Open photos in a lightbox\n\nClick anywhere to close it.');
  await sleep(300);
  await shot('rebase');
  await key('Escape');
  await sleep(300);
  // undo history
  await menu('reflog');
  await waitFor(js, '.rl-row');
  await sleep(400);
  await shot('reflog');
  await key('Escape');
  await sleep(200);
  // search
  await menu('search');
  await waitFor(js, '.sr-input input');
  await click('.sr-top .seg button', 'Changed code');
  await type('.sr-input input', 'upload(');
  await sleep(1200);
  await shot('search');
  await key('Escape');
};
