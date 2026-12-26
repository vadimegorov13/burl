import React, { useEffect, useState } from 'react';
import { git } from '../api.js';
import { Icon, Spinner } from './common.jsx';
import { Select } from './Dropdown.jsx';

const IMAGE_MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  ico: 'image/x-icon', svg: 'image/svg+xml', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic',
};

export const extOf = (path) => (path.includes('.') ? path.split('.').pop().toLowerCase() : '');
export const isImage = (path) => !!IMAGE_MIME[extOf(path)];

export function formatBytes(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

function useSize(src) {
  const [size, setSize] = useState(null);
  useEffect(() => {
    if (!src) return setSize(null);
    const img = new Image();
    img.onload = () => setSize({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = src;
    return undefined;
  }, [src]);
  return size;
}

function Side({ label, blob, src, tone }) {
  const dims = useSize(src);
  return (
    <div className={`md-side ${tone}`}>
      <div className="md-label">
        <span className={`md-dot ${tone}`} />
        {label}
        <span className="dim">
          {blob ? formatBytes(blob.size) : ''}
          {dims ? ` · ${dims.w}×${dims.h}` : ''}
        </span>
      </div>
      <div className="md-frame checker">{src ? <img src={src} alt={label} draggable={false} /> : <span className="dim">{blob && blob.lfs ? 'In Git LFS' : 'No file'}</span>}</div>
    </div>
  );
}

function LfsCard({ old, next }) {
  const side = (b, label) =>
    b && b.lfs ? (
      <div className="md-lfs-row">
        <b>{label}</b> {formatBytes(b.lfs.size)} <span className="mono dim">{b.lfs.oid.slice(0, 12)}…</span>
      </div>
    ) : null;
  return (
    <div className="md-card">
      <Icon name="archive" size={22} />
      <div>
        <div className="md-card-title">Stored with Git LFS</div>
        <p className="dim">Git keeps a small pointer here; the file itself lives on the LFS server.</p>
        {side(old, 'Before')}
        {side(next, 'After')}
      </div>
    </div>
  );
}

/** Pictures side by side (or swiped, or blended), and sizes for other binary files. */
export default function MediaDiff({ root, spec }) {
  const [pair, setPair] = useState(null);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState('side');
  const [pos, setPos] = useState(50);

  useEffect(() => {
    let alive = true;
    setPair(null);
    setError(null);
    git
      .blobPair(root, spec)
      .then((p) => alive && setPair(p))
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [root, spec.kind, spec.path, spec.hash, spec.base, spec.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) {
    return (
      <div className="center-message small">
        <Icon name="alert" size={22} />
        <p>{error.message}</p>
      </div>
    );
  }
  if (!pair) {
    return (
      <div className="center-message small">
        <Spinner />
      </div>
    );
  }
  const { old, new: next } = pair;
  if ((old && old.lfs) || (next && next.lfs)) {
    if (!(isImage(spec.path) && next && !next.lfs && next.data)) return <LfsCard old={old} next={next} />;
  }
  const mime = IMAGE_MIME[extOf(spec.path)];
  const url = (b) => (mime && b && b.data && !b.lfs ? `data:${mime};base64,${b.data}` : null);
  const a = url(old);
  const b = url(next);

  if (!mime || (!a && !b)) {
    return (
      <div className="md-card">
        <Icon name="file" size={22} />
        <div>
          <div className="md-card-title">Binary file</div>
          <p className="dim">
            {old && next ? `${formatBytes(old.size)} → ${formatBytes(next.size)}` : next ? `Added, ${formatBytes(next.size)}` : old ? `Deleted, was ${formatBytes(old.size)}` : 'No content'}
            {old && next && old.size === next.size ? ' (same size, different content)' : ''}
          </p>
        </div>
      </div>
    );
  }

  const both = a && b;
  return (
    <div className="media-diff">
      {both && (
        <div className="md-bar">
          <Select
            label="How to compare the pictures"
            value={mode}
            width={170}
            onChange={setMode}
            options={[
              { value: 'side', label: 'Side by side' },
              { value: 'swipe', label: 'Swipe across' },
              { value: 'onion', label: 'Fade over' },
            ]}
          />
          {mode !== 'side' && (
            <label className="md-slider">
              {mode === 'swipe' ? 'After' : 'Before'}
              <input type="range" min="0" max="100" value={pos} aria-label={mode === 'swipe' ? 'How much of the picture before shows' : 'How much of the picture after shows'} onChange={(e) => setPos(Number(e.target.value))} />
              {mode === 'swipe' ? 'Before' : 'After'}
            </label>
          )}
        </div>
      )}
      {(!both || mode === 'side') && (
        <div className="md-sides">
          {old && <Side label="Before" blob={old} src={a} tone="del" />}
          {next && <Side label="After" blob={next} src={b} tone="add" />}
        </div>
      )}
      {both && mode === 'swipe' && (
        <div className="md-stack checker">
          <img src={b} alt="After" draggable={false} />
          <img src={a} alt="Before" draggable={false} style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }} />
          <div className="md-swipe-line" style={{ left: `${pos}%` }} />
        </div>
      )}
      {both && mode === 'onion' && (
        <div className="md-stack checker">
          <img src={a} alt="Before" draggable={false} />
          <img src={b} alt="After" draggable={false} style={{ opacity: pos / 100 }} />
        </div>
      )}
    </div>
  );
}
