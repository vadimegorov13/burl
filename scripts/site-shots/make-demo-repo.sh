#!/bin/bash
# A made-up project with a believable history, for the website's pictures:
# several people, feature branches, merges, tags, a remote, a stash, and work in progress.
#   scripts/site-shots/make-demo-repo.sh <folder>
set -euo pipefail
BASE="${1:?usage: make-demo-repo.sh <folder>}"
rm -rf "$BASE"; mkdir -p "$BASE"; cd "$BASE"
git init -q --bare -b main origin.git
git init -q -b main lumen && cd lumen
git config commit.gpgsign false
git remote add origin ../origin.git
T=1793000000
c() { # c "Name" email "message" [files...]
  local name="$1" email="$2" msg="$3"; shift 3
  T=$((T + 3600 * (3 + RANDOM % 20)))
  GIT_AUTHOR_NAME="$name" GIT_AUTHOR_EMAIL="$email" GIT_COMMITTER_NAME="$name" GIT_COMMITTER_EMAIL="$email" \
  GIT_AUTHOR_DATE="@$T" GIT_COMMITTER_DATE="@$T" git commit -q -m "$msg"
}
m() { # merge with an author
  local name="$1" email="$2" branch="$3"
  T=$((T + 3600 * 2))
  GIT_AUTHOR_NAME="$name" GIT_AUTHOR_EMAIL="$email" GIT_COMMITTER_NAME="$name" GIT_COMMITTER_EMAIL="$email" \
  GIT_AUTHOR_DATE="@$T" GIT_COMMITTER_DATE="@$T" git merge -q --no-ff "$branch" -m "Merge branch '$branch'"
}
MAYA=("Maya Chen" maya@lumen.dev); OMAR=("Omar Haddad" omar@lumen.dev); LENA=("Lena Novak" lena@lumen.dev); JON=("Jonas Berg" jonas@lumen.dev); PRIYA=("Priya Raman" priya@lumen.dev)
w() { mkdir -p "$(dirname "$1")"; printf '%s\n' "$2" > "$1"; git add -A; }
# png <file> <variant>: a small cover picture (a sunset over hills), drawn with Python's standard library
png() { mkdir -p "$(dirname "$1")"; python3 - "$1" "$2" <<'PY'
import struct, sys, zlib, math
path, v = sys.argv[1], int(sys.argv[2])
W, H = 480, 300
sky = [(255, 179, 102), (235, 94, 85)] if v == 1 else [(120, 170, 255), (52, 86, 170)]
sun = (255, 236, 170) if v == 1 else (250, 250, 255)
rows = []
for y in range(H):
    row = bytearray([0])
    for x in range(W):
        t = y / H
        c = [int(sky[0][i] * (1 - t) + sky[1][i] * t) for i in range(3)]
        if (x - 330) ** 2 + (y - (150 if v == 1 else 90)) ** 2 < 46 ** 2: c = list(sun)
        hill = 210 + 30 * math.sin(x / 70.0) if v == 1 else 200 + 40 * math.sin(x / 55.0 + 1)
        if y > hill: c = [40, 60, 70] if v == 1 else [34, 96, 72]
        if y > 250 + 12 * math.sin(x / 40.0): c = [28, 40, 48] if v == 1 else [24, 70, 52]
        row += bytes(c)
    rows.append(bytes(row))
def chunk(k, d): return struct.pack('>I', len(d)) + k + d + struct.pack('>I', zlib.crc32(k + d) & 0xffffffff)
open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b''))
PY
git add -A; }

w README.md "# Lumen
A tiny photo journal for the web."
w package.json '{ "name": "lumen", "version": "0.1.0" }'
png assets/cover.png 1
c "${MAYA[@]}" "Start Lumen"
w src/app.js "import { render } from './render.js';
export function start(el) {
  render(el, { photos: [] });
}"
c "${MAYA[@]}" "Render an empty journal"
w src/render.js "export function render(el, state) {
  el.innerHTML = state.photos.length ? '' : '<p>No photos yet</p>';
}"
c "${OMAR[@]}" "Add the renderer"
git tag -a v0.1 -m "First preview"
git checkout -q -b feature/upload
w src/upload.js "export async function upload(file) {
  const body = new FormData();
  body.append('photo', file);
  return fetch('/api/photos', { method: 'POST', body });
}"
c "${LENA[@]}" "Upload photos"
w src/upload.js "export async function upload(file, onProgress) {
  const body = new FormData();
  body.append('photo', file);
  return fetch('/api/photos', { method: 'POST', body });
}"
c "${LENA[@]}" "Report upload progress"
git checkout -q main
w src/style.css "body { font: 16px/1.5 system-ui; margin: 0 }
.journal { display: grid; gap: 12px }"
c "${PRIYA[@]}" "Give the journal a grid"
git checkout -q -b fix/empty-state
w src/render.js "export function render(el, state) {
  el.innerHTML = state.photos.length ? '' : '<p class=\"empty\">Drop a photo to start your journal</p>';
}"
c "${JON[@]}" "Friendlier empty state"
git checkout -q main
m "${MAYA[@]}" fix/empty-state
m "${MAYA[@]}" feature/upload
w package.json '{ "name": "lumen", "version": "0.2.0" }'
c "${MAYA[@]}" "Release 0.2"
git tag -a v0.2 -m "Uploads"
git push -q origin main --tags 2>/dev/null
git checkout -q -b feature/albums
w src/albums.js "export function group(photos) {
  const by = new Map();
  for (const p of photos) {
    const key = p.taken.slice(0, 7);
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(p);
  }
  return by;
}"
c "${OMAR[@]}" "Group photos into monthly albums"
w src/albums.js "export function group(photos) {
  const by = new Map();
  for (const p of photos) {
    const key = p.taken.slice(0, 7);
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(p);
  }
  return [...by.entries()].sort(([a], [b]) => b.localeCompare(a));
}"
c "${OMAR[@]}" "Newest albums first"
git push -q -u origin feature/albums 2>/dev/null
git checkout -q main
git checkout -q -b feature/search
w src/search.js "export function search(photos, q) {
  q = q.toLowerCase();
  return photos.filter((p) => p.caption.toLowerCase().includes(q));
}"
c "${PRIYA[@]}" "Search captions"
w src/search.js "export function search(photos, q) {
  q = q.trim().toLowerCase();
  if (!q) return photos;
  return photos.filter((p) => p.caption.toLowerCase().includes(q) || p.place?.toLowerCase().includes(q));
}"
c "${PRIYA[@]}" "Search places too, and ignore blank queries"
git checkout -q main
w src/app.js "import { render } from './render.js';
import { upload } from './upload.js';
export function start(el) {
  const state = { photos: [] };
  el.addEventListener('drop', async (e) => {
    e.preventDefault();
    for (const f of e.dataTransfer.files) state.photos.push(await upload(f));
    render(el, state);
  });
  render(el, state);
}"
c "${JON[@]}" "Drop photos onto the journal"
m "${MAYA[@]}" feature/search
w src/style.css "body { font: 16px/1.5 system-ui; margin: 0 }
.journal { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)) }
.empty { color: #777; text-align: center; padding: 80px 0 }"
c "${LENA[@]}" "Columns that fit the window"
git push -q origin main 2>/dev/null
w src/lightbox.js "export function open(photo) {
  const box = document.createElement('dialog');
  box.innerHTML = \`<img src=\"\${photo.url}\" alt=\"\${photo.caption}\">\`;
  document.body.append(box);
  box.showModal();
}"
c "${MAYA[@]}" "Open photos in a lightbox"
git checkout -q -b fix/upload-timeout v0.2
w src/upload.js "export async function upload(file, onProgress) {
  const body = new FormData();
  body.append('photo', file);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 30_000);
  return fetch('/api/photos', { method: 'POST', body, signal: ctrl.signal });
}"
c "${JON[@]}" "Give up on uploads after 30 seconds"
git checkout -q main
# Work in progress and a stash
printf 'export function open(photo) {\n  const box = document.createElement("dialog");\n  box.className = "lightbox";\n  box.innerHTML = `<img src="${photo.url}" alt="${photo.caption}"><p>${photo.caption}</p>`;\n  box.addEventListener("click", () => box.close());\n  document.body.append(box);\n  box.showModal();\n}\n' > src/lightbox.js
printf '.lightbox { border: 0; padding: 0; border-radius: 12px }\n' >> src/style.css
git stash push -q -m "Try a darker lightbox"
printf 'export function open(photo) {\n  const box = document.createElement("dialog");\n  box.className = "lightbox";\n  box.innerHTML = `<img src="${photo.url}" alt="${photo.caption}"><p>${photo.caption}</p>`;\n  box.addEventListener("click", () => box.close());\n  document.body.append(box);\n  box.showModal();\n}\n' > src/lightbox.js
printf '# Lumen\nA tiny photo journal for the web.\n\nDrop photos on the page; Lumen keeps them in albums by month.\n' > README.md
printf 'export const THEMES = ["paper", "night"];\n' > src/themes.js
png assets/cover.png 2
git reset -q
git add src/themes.js
echo "made $BASE/lumen"
