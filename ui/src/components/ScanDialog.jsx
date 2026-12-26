import React, { useEffect, useMemo, useRef, useState } from 'react';
import { app, on } from '../api.js';
import { basename } from '../lib/format.js';
import { Icon, Spinner } from './common.jsx';
import { Select, Toggle } from './Dropdown.jsx';
import { useDialog } from '../lib/dialogs.js';

const DEPTHS = [
  { value: 1, label: 'Just its subfolders' },
  { value: 2, label: '2 levels deep' },
  { value: 3, label: '3 levels deep' },
  { value: 5, label: '5 levels deep' },
  { value: 'all', label: 'All the way down' },
];

function tildify(p, home) {
  return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

export default function ScanDialog({ settings, update, home, initialDir, onClose, onAdded }) {
  const last = settings.lastScan || {};
  const [dir, setDir] = useState(initialDir || last.dir || `${home}/Documents`);
  const [depth, setDepth] = useState(last.depth != null ? last.depth : 3);
  const [skipHidden, setSkipHidden] = useState(last.skipHidden !== false);
  const [nested, setNested] = useState(!!last.nested);
  const [phase, setPhase] = useState('setup'); // setup | scanning | results
  const [progress, setProgress] = useState({ scanned: 0, found: 0, current: null });
  const [result, setResult] = useState(null);
  const [checked, setChecked] = useState(() => new Set());
  const [filter, setFilter] = useState('');
  const [error, setError] = useState(null);
  const scanId = useRef(null);

  const known = useMemo(
    () =>
      new Set([
        ...(settings.library || []),
        ...(settings.tabs || []),
        ...(settings.favorites || []),
        ...(settings.recent || []).map((r) => r.path),
      ]),
    [settings.library, settings.tabs, settings.favorites, settings.recent],
  );

  useEffect(
    () =>
      on('scan:progress', (p) => {
        if (p.id === scanId.current) setProgress(p);
      }),
    [],
  );

  const start = async () => {
    setError(null);
    const id = `scan-${Date.now()}`;
    scanId.current = id;
    setPhase('scanning');
    setProgress({ scanned: 0, found: 0, current: dir });
    update({ lastScan: { dir, depth, skipHidden, nested } });
    try {
      const r = await app.scanRepos(id, dir.trim(), { depth, skipHidden, nested });
      if (scanId.current !== id) return;
      setResult(r);
      setChecked(new Set(r.repos.filter((p) => !known.has(p))));
      setFilter('');
      setPhase('results');
    } catch (e) {
      setError(e.message);
      setPhase('setup');
    }
  };

  const cancelOrClose = () => {
    if (phase === 'scanning' && scanId.current) {
      app.cancelScan(scanId.current); // the scan returns what it found so far
      return;
    }
    scanId.current = null;
    onClose();
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Enter' && phase === 'setup' && !document.querySelector('.popover')) {
        e.preventDefault();
        start();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const d = useDialog(() => cancelOrClose());

  const add = () => {
    const paths = [...checked];
    const lib = settings.library || [];
    update({ library: [...lib, ...paths.filter((p) => !lib.includes(p))] });
    onAdded(paths.length);
    onClose();
  };

  const rel = (p) => (p === dir ? '.' : p.startsWith(`${dir.replace(/\/+$/, '')}/`) ? p.slice(dir.replace(/\/+$/, '').length + 1) : p);
  const list = result ? result.repos.filter((p) => !filter.trim() || p.toLowerCase().includes(filter.trim().toLowerCase())) : [];
  const selectable = list.filter((p) => !known.has(p));
  const allChecked = selectable.length > 0 && selectable.every((p) => checked.has(p));

  return (
    <div className="modal-backdrop">
      <div className="modal wide scan-modal" {...d.props}>
        <div className="modal-title" id={d.titleId} role="heading" aria-level={1}>Scan a folder for repositories</div>

        {phase === 'setup' && (
          <div className="modal-body">
            <div className="form">
              <label className="field">
                <span>Folder</span>
                <div className="field-row">
                  <input value={dir} spellCheck={false} onChange={(e) => setDir(e.target.value)} autoFocus />
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const d = await app.pickFolder({ title: 'Choose a folder to scan', buttonLabel: 'Choose', defaultPath: dir });
                      if (d) setDir(d);
                    }}
                  >
                    Browse…
                  </button>
                </div>
              </label>
              <div className="scan-opt">
                <div>
                  <div className="scan-opt-label">Look inside subfolders</div>
                  <div className="pref-hint">Deeper scans find more but take longer on big folders.</div>
                </div>
                <Select label="How deep to look" value={depth} options={DEPTHS} onChange={setDepth} width={200} />
              </div>
              <div className="scan-opt">
                <div>
                  <div className="scan-opt-label">Skip hidden folders</div>
                  <div className="pref-hint">Folders whose names start with a dot, like .config.</div>
                </div>
                <Toggle label="Skip hidden folders" checked={skipHidden} onChange={setSkipHidden} />
              </div>
              <div className="scan-opt">
                <div>
                  <div className="scan-opt-label">Include repositories inside other repositories</div>
                  <div className="pref-hint">Submodules and repos nested in another repo’s folder.</div>
                </div>
                <Toggle label="Include repositories inside other repositories" checked={nested} onChange={setNested} />
              </div>
              <p className="hint">
                <Icon name="checkCircle" size={12} /> Burl always skips node_modules, virtualenvs, app bundles and ~/Library, so scanning your
                whole home folder is fine.
              </p>
              {error && (
                <div className="gh-error">
                  <Icon name="alert" size={14} /> {error}
                </div>
              )}
            </div>
          </div>
        )}

        {phase === 'scanning' && (
          <div className="modal-body scan-progress">
            <Spinner size={26} />
            <div className="scan-found">
              Found <b>{progress.found}</b> repositor{progress.found === 1 ? 'y' : 'ies'}
            </div>
            <div className="pref-hint">Looked in {progress.scanned.toLocaleString()} folders</div>
            {progress.current && <div className="scan-current">{tildify(progress.current, home)}</div>}
          </div>
        )}

        {phase === 'results' && result && (
          <div className="modal-body">
            <div className="scan-summary">
              {result.repos.length === 0 ? (
                <>No repositories found in {tildify(dir, home)}.</>
              ) : (
                <>
                  Found <b>{result.repos.length}</b> repositor{result.repos.length === 1 ? 'y' : 'ies'} in {tildify(dir, home)}
                  {result.cancelled && <span className="scan-stopped"> (stopped early)</span>}
                  {result.repos.length - selectable.length > 0 && !filter && (
                    <span className="pref-hint"> · {result.repos.length - selectable.length} already in Burl</span>
                  )}
                </>
              )}
            </div>
            {result.repos.length === 0 ? (
              <div className="scan-empty">
                <Icon name="search" size={24} />
                <p>Try looking deeper, or choose a different folder.</p>
                <button className="btn" onClick={() => setPhase('setup')}>
                  Change options
                </button>
              </div>
            ) : (
              <>
                <div className="scan-tools">
                  <div className="sb-filter scan-filter">
                    <Icon name="search" size={13} />
                    <input value={filter} placeholder="Filter results" aria-label="Filter results" spellCheck={false} onChange={(e) => setFilter(e.target.value)} />
                  </div>
                  <button
                    className="link-btn"
                    onClick={() =>
                      setChecked((c) => {
                        const n = new Set(c);
                        selectable.forEach((p) => (allChecked ? n.delete(p) : n.add(p)));
                        return n;
                      })
                    }
                  >
                    {allChecked ? 'Select none' : 'Select all'}
                  </button>
                </div>
                <div className="scan-list">
                  {list.map((p) => {
                    const already = known.has(p);
                    return (
                      <label key={p} className={`scan-row${already ? ' known' : ''}`} title={p}>
                        <input
                          type="checkbox"
                          disabled={already}
                          checked={already || checked.has(p)}
                          onChange={() =>
                            setChecked((c) => {
                              const n = new Set(c);
                              n.has(p) ? n.delete(p) : n.add(p);
                              return n;
                            })
                          }
                        />
                        <Icon name="folder" size={14} />
                        <b>{basename(p)}</b>
                        <span className="scan-rel">{rel(p)}</span>
                        {already && <span className="scan-known">already added</span>}
                      </label>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        <div className="modal-footer">
          {phase === 'results' && (
            <button className="btn ghost" onClick={() => setPhase('setup')} style={{ marginRight: 'auto' }}>
              <Icon name="arrowLeft" size={13} /> Back
            </button>
          )}
          {phase === 'scanning' ? (
            <button className="btn" onClick={cancelOrClose}>
              Stop
            </button>
          ) : (
            <button className="btn" onClick={cancelOrClose}>
              Cancel
            </button>
          )}
          {phase === 'setup' && (
            <button className="btn primary" disabled={!dir.trim()} onClick={start}>
              <Icon name="search" size={13} /> Scan
            </button>
          )}
          {phase === 'results' && result && result.repos.length > 0 && (
            <button className="btn primary" disabled={checked.size === 0} onClick={add}>
              Add {checked.size} repositor{checked.size === 1 ? 'y' : 'ies'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
