import React, { useEffect, useState } from 'react';
import { app, on } from '../api.js';
import { ui } from '../ui.js';
import { Icon, Logo } from './common.jsx';

// Burl's trial and licence, as VisorPro does it: a free trial from the first
// launch, then a signed licence key from the purchase email, checked on this
// Mac with nothing sent anywhere.

export function useLicence() {
  const [lic, setLic] = useState(null);
  useEffect(() => {
    app.licence().then(setLic).catch(() => {});
    const offs = [on('licence:changed', (v) => setLic(v)), on('window:focus', () => app.licence().then(setLic).catch(() => {}))];
    // The moment the trial ends, without waiting for a restart.
    const t = setInterval(() => app.licence().then(setLic).catch(() => {}), 10 * 60e3);
    return () => {
      offs.forEach((f) => f());
      clearInterval(t);
    };
  }, []);
  return [lic, setLic];
}

export function licenceSummary(l) {
  if (!l) return '';
  if (l.state === 'licensed') return `Licensed to ${l.licence.name ? `${l.licence.name} (${l.licence.email})` : l.licence.email}`;
  if (l.state === 'trial') return `Free trial: ${l.daysLeft} day${l.daysLeft === 1 ? '' : 's'} left`;
  return 'The free trial has ended';
}

const fmtDate = (v, time) => new Date(v).toLocaleString(undefined, time ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'long' });

export function LicencePage() {
  const [lic, setLic] = useLicence();
  const [key, setKey] = useState('');
  const [problem, setProblem] = useState(null);
  if (!lic) return null;
  const licensed = lic.state === 'licensed';

  const activate = async (text = key) => {
    const k = (text || '').trim();
    if (!k) return;
    try {
      setLic(await app.activateLicence(k));
      setProblem(null);
      setKey('');
    } catch (e) {
      setProblem(e.message);
    }
  };
  const deactivate = async () => {
    const ok = await ui.confirm({
      title: 'Deactivate Burl on this Mac?',
      message: 'Burl will ask for a licence key until you enter it again. Your key still works on another Mac.',
      confirmLabel: 'Deactivate',
      danger: true,
    });
    if (ok) setLic(await app.deactivateLicence());
  };
  const icon = licensed ? 'checkCircle' : lic.state === 'trial' ? 'clock' : 'alert';
  const detail = licensed
    ? lic.justActivated
      ? 'Thank you! Burl is yours, with free updates for version 1.'
      : 'Everything in Burl, with free updates for version 1.'
    : lic.state === 'trial'
      ? `Everything works until ${fmtDate(lic.ends, true)}. Then Burl asks for a licence; your repositories, groups and settings stay.`
      : 'Your repositories, groups and settings are all still here. Enter a licence key to pick up where you left off.';

  return (
    <>
      <h2>Licence</h2>
      <div className={`lic-status ${lic.state}`}>
        <Icon name={icon} size={26} />
        <div>
          <div className="lic-summary">{licenceSummary(lic)}</div>
          <div className="pref-hint">{detail}</div>
          {lic.state === 'trial' && (
            <div className="lic-bar" aria-label={`${lic.daysLeft} days of the trial left`}>
              <i style={{ width: `${Math.max(4, ((lic.trialDays - lic.daysLeft) / lic.trialDays) * 100)}%` }} />
            </div>
          )}
        </div>
      </div>
      {lic.buyUrl && !licensed && (
        <div className="pref-row">
          <div className="pref-label">Buy once, keep it</div>
          <div className="pref-control">
            <button className="btn primary" onClick={() => app.openExternal(lic.buyUrl)}>
              Buy Burl…
            </button>
          </div>
        </div>
      )}
      {licensed ? (
        <>
          <h3 className="pref-sub">This Mac</h3>
          <div className="lic-facts">
            <span>For</span>
            <b>{lic.licence.name ? `${lic.licence.name} (${lic.licence.email})` : lic.licence.email}</b>
            <span>Bought</span>
            <b>{fmtDate(lic.licence.issued)}</b>
            <span>Macs</span>
            <b>Up to {lic.licence.macs || 2}</b>
            <span>Licence number</span>
            <b className="mono sel">{lic.licence.id}</b>
          </div>
          <div className="pref-row">
            <div className="pref-label">
              <div>Licence</div>
              <div className="pref-hint">
                {lic.syncs
                  ? 'Your Macs signed in to the same Apple Account find the key in iCloud Keychain on their own. Deactivating removes it from this Mac only. Keep the purchase email; it has your key.'
                  : 'Deactivate to move Burl to another Mac: paste the same key there, or click the activation link in your purchase email. Keep the email; it has your key.'}
              </div>
            </div>
            <div className="pref-control">
              <button className="btn" onClick={deactivate}>
                Deactivate on This Mac…
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          <h3 className="pref-sub">Licence key</h3>
          <textarea
            className="lic-key mono"
            rows={3}
            placeholder="MUS1-…"
            value={key}
            spellCheck={false}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || !e.shiftKey)) {
                e.preventDefault();
                activate();
              }
            }}
          />
          <div className={`pref-hint${problem ? ' lic-problem' : ''}`}>{problem || 'Click Activate Burl in your purchase email, or paste the whole key from it here. It starts with MUS1-.'}</div>
          <div className="row-gap lic-buttons">
            <button
              className="btn"
              onClick={async () => {
                const t = await app.readClipboard().catch(() => null);
                if (t) {
                  setKey(t);
                  activate(t);
                }
              }}
            >
              Paste
            </button>
            <span className="ph-spacer" />
            <button className="btn primary" disabled={!key.trim()} onClick={() => activate()}>
              Activate
            </button>
          </div>
        </>
      )}
      <p className="pref-hint lic-foot">
        {lic.syncs
          ? 'Licence keys are checked on this Mac, and kept in your iCloud Keychain so your other Macs have the key too. Burl never needs an account.'
          : 'Licence keys are checked on this Mac. Nothing is sent anywhere, and Burl never needs an account.'}
      </p>
    </>
  );
}

/** In place of everything else, once the trial is over. */
export function TrialEnded({ lic, onEnterKey }) {
  return (
    <div className="trial-ended">
      <Logo size={72} />
      <h1>Your free trial has ended</h1>
      <p>
        Your repositories, groups and settings are all still here. Buy Burl once to keep using it, or enter the key from your purchase email.
      </p>
      <div className="row-gap">
        {lic.buyUrl && (
          <button className="btn primary lg" onClick={() => app.openExternal(lic.buyUrl)}>
            Buy Burl…
          </button>
        )}
        <button className={`btn lg${lic.buyUrl ? '' : ' primary'}`} onClick={onEnterKey}>
          Enter Licence Key…
        </button>
      </div>
      <p className="dim small">Your repositories are untouched and stay usable with git and any other app.</p>
    </div>
  );
}
