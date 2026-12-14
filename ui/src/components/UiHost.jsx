import React, { useEffect, useRef, useState } from 'react';
import { subscribe, closeModal, closeMenu, dismissToast } from '../ui.js';
import { Popover, MenuList } from './Dropdown.jsx';
import { app } from '../api.js';
import { Icon, Spinner } from './common.jsx';
import { remembersIt } from '../platform.js';
import { AccountChoice } from './Accounts.jsx';

function useAutofocus() {
  const ref = useRef(null);
  useEffect(() => {
    const t = setTimeout(() => ref.current && ref.current.focus(), 30);
    return () => clearTimeout(t);
  }, []);
  return ref;
}

export function ModalShell({ title, children, footer, onCancel, wide, size, className = '' }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('.popover')) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);
  return (
    <div className="modal-backdrop">
      <div className={`modal${wide ? ' wide' : ''}${size ? ` ${size}` : ''} ${className}`} role="dialog" aria-modal="true">
        {title && <div className="modal-title">{title}</div>}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

function PromptModal({ m }) {
  const [values, setValues] = useState(() => Object.fromEntries((m.fields || []).map((f) => [f.name, f.value ?? (f.type === 'checkbox' ? false : '')])));
  const firstRef = useAutofocus();
  const cancel = () => closeModal(m.id, null);
  const submit = (e) => {
    e && e.preventDefault();
    closeModal(m.id, values);
  };
  const fields = m.fields || [];
  let focusIdx = fields.findIndex((f) => f.autofocus && f.type !== 'checkbox');
  if (focusIdx === -1) focusIdx = fields.findIndex((f) => f.type !== 'checkbox');
  return (
    <ModalShell
      title={m.title}
      onCancel={cancel}
      footer={
        <>
          <button className="btn" onClick={cancel}>Cancel</button>
          <button className={`btn ${m.danger ? 'danger' : 'primary'}`} onClick={submit}>{m.confirmLabel || 'OK'}</button>
        </>
      }
    >
      {m.message && <p className="modal-message">{m.message}</p>}
      <form onSubmit={submit} className="form">
        {fields.map((f, i) => {
          if (f.type === 'checkbox') {
            return (
              <label key={f.name} className="check">
                <input type="checkbox" checked={!!values[f.name]} onChange={(e) => setValues({ ...values, [f.name]: e.target.checked })} />
                {f.label}
              </label>
            );
          }
          if (f.type === 'textarea') {
            return (
              <label key={f.name} className="field">
                <span>{f.label}</span>
                <textarea
                  ref={i === focusIdx ? firstRef : undefined}
                  rows={f.rows || 4}
                  value={values[f.name]}
                  placeholder={f.placeholder || ''}
                  spellCheck={false}
                  onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e);
                  }}
                />
              </label>
            );
          }
          return (
            <label key={f.name} className="field">
              <span>{f.label}</span>
              <input
                ref={i === focusIdx ? firstRef : undefined}
                type={f.type || 'text'}
                value={values[f.name]}
                placeholder={f.placeholder || ''}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
              />
            </label>
          );
        })}
        <button type="submit" hidden />
      </form>
    </ModalShell>
  );
}

function ConfirmModal({ m }) {
  const btnRef = useAutofocus();
  const cancel = () => closeModal(m.id, false);
  return (
    <ModalShell
      title={m.title}
      onCancel={cancel}
      footer={
        <>
          <button className="btn" onClick={cancel}>Cancel</button>
          <button ref={btnRef} className={`btn ${m.danger ? 'danger' : 'primary'}`} onClick={() => closeModal(m.id, true)}>
            {m.confirmLabel || 'OK'}
          </button>
        </>
      }
    >
      {m.message && <p className="modal-message">{m.message}</p>}
    </ModalShell>
  );
}

function ChooseModal({ m }) {
  const cancel = () => closeModal(m.id, null);
  if (m.vertical) {
    return (
      <ModalShell title={m.title} onCancel={cancel} footer={<button className="btn" onClick={cancel}>Cancel</button>}>
        {m.message && <p className="modal-message">{m.message}</p>}
        <div className="choice-list">
          {m.choices.map((c) => (
            <button key={c.id} className={`btn choice ${c.primary ? 'primary' : ''} ${c.danger ? 'danger' : ''}`} onClick={() => closeModal(m.id, c.id)}>
              {c.label}
            </button>
          ))}
        </div>
      </ModalShell>
    );
  }
  return (
    <ModalShell
      title={m.title}
      onCancel={cancel}
      footer={
        <>
          <button className="btn" onClick={cancel}>Cancel</button>
          {m.choices.map((c) => (
            <button key={c.id} className={`btn ${c.primary ? 'primary' : ''} ${c.danger ? 'danger' : ''}`} onClick={() => closeModal(m.id, c.id)}>
              {c.label}
            </button>
          ))}
        </>
      }
    >
      {m.message && <p className="modal-message">{m.message}</p>}
    </ModalShell>
  );
}

const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=repo,workflow&description=Burl%20Git%20client';

function ErrorModal({ m }) {
  const [open, setOpen] = useState(false);
  const close = () => closeModal(m.id, null);
  const btnRef = useAutofocus();
  return (
    <ModalShell
      title={m.title}
      onCancel={close}
      wide
      footer={
        <button ref={btnRef} className="btn primary" onClick={close}>
          Close
        </button>
      }
    >
      <p className="modal-message error-text">{m.message}</p>
      {m.help === 'auth-https' && (
        <div className="help-box">
          <Icon name="key" size={16} />
          <div>
            <b>The server didn’t accept your login.</b> Private repos over HTTPS need a <i>personal access token</i> in place of your
            password. Create one, then try again: Burl asks for it, and {remembersIt()}
            <div className="help-actions">
              <button className="btn btn-sm" onClick={() => app.openExternal(TOKEN_URL)}>
                <Icon name="external" size={12} /> Create a GitHub token
              </button>
            </div>
          </div>
        </div>
      )}
      {m.help === 'auth-ssh' && (
        <div className="help-box">
          <Icon name="key" size={16} />
          <div>
            <b>Your SSH key wasn’t accepted.</b> Make sure the key is added to your account on the server and loaded in the agent:
            <code className="help-code">ssh-add --apple-use-keychain ~/.ssh/id_ed25519</code>
            You can also switch the remote to its HTTPS URL and use a token instead.
          </div>
        </div>
      )}
      {m.details && (
        <>
          <button className="link-btn" onClick={() => setOpen((o) => !o)}>
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /> Git output
          </button>
          {open && <pre className="error-details">{m.details}</pre>}
        </>
      )}
    </ModalShell>
  );
}

function deriveName(url) {
  const m = /([^/:]+?)(\.git)?\/?$/.exec(url.trim());
  return m ? m[1] : '';
}

function CloneModal({ m }) {
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState(m.defaultParent || '');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const urlRef = useAutofocus();
  const cancel = () => closeModal(m.id, null);
  const finalName = nameTouched ? name : deriveName(url);
  const ok = url.trim() && parent && finalName;
  const submit = (e) => {
    e && e.preventDefault();
    if (!ok) return;
    closeModal(m.id, { url: url.trim(), dest: `${parent.replace(/\/+$/, '')}/${finalName}`, name: finalName });
  };
  return (
    <ModalShell
      title="Clone a repository"
      onCancel={cancel}
      wide
      footer={
        <>
          <button className="btn" onClick={cancel}>Cancel</button>
          <button className="btn primary" disabled={!ok} onClick={submit}>Clone</button>
        </>
      }
    >
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Repository URL</span>
          <input ref={urlRef} value={url} spellCheck={false} placeholder="https://github.com/you/private-repo.git" onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="field">
          <span>Where to put it</span>
          <div className="field-row">
            <input value={parent} spellCheck={false} onChange={(e) => setParent(e.target.value)} />
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const d = await app.pickFolder({ title: 'Clone into…', buttonLabel: 'Choose', defaultPath: parent });
                if (d) setParent(d);
              }}
            >
              Browse…
            </button>
          </div>
        </label>
        <label className="field">
          <span>Folder name</span>
          <input
            value={finalName}
            spellCheck={false}
            onChange={(e) => {
              setNameTouched(true);
              setName(e.target.value);
            }}
          />
        </label>
        <p className="hint">
          Private repos work too. Burl uses your saved logins, and asks for a token or SSH passphrase if git needs one.
        </p>
        <button type="submit" hidden />
      </form>
    </ModalShell>
  );
}

function describePrompt(prompt) {
  const p = prompt.trim();
  let m;
  if ((m = /^Username for '([^']+)'/i.exec(p))) return { title: `Sign in to ${hostOf(m[1])}`, label: 'Username', secret: false };
  if ((m = /^Password for '([^']+)'/i.exec(p))) {
    const host = hostOf(m[1]);
    return { title: `Sign in to ${host}`, label: 'Password or personal access token', secret: true, token: /github\.com/.test(host) };
  }
  if ((m = /passphrase for (?:key )?'?([^':]+)'?/i.exec(p))) return { title: 'Unlock SSH key', label: `Passphrase for ${m[1].replace(/^.*\/\.ssh\//, '~/.ssh/')}`, secret: true };
  if (/\(yes\/no/i.test(p)) return { title: 'Trust this server?', yesNo: true };
  return { title: 'Git needs input', label: 'Answer', secret: /password|token|passphrase|pin/i.test(p) };
}

function hostOf(url) {
  try {
    return new URL(url).host.replace(/^[^@]*@/, '');
  } catch {
    return url;
  }
}

// Several accounts could sign in: pick one (answered as "@account:<id>"), or type a login by hand.
function AskpassModal({ m }) {
  const [manual, setManual] = useState(false);
  if (m.accounts && m.accounts.length && !manual) {
    const host = (/'([^']+)'/.exec(m.prompt) || [])[1];
    const name = host ? hostOf(host) : 'the server';
    return (
      <ModalShell title={`Which account for ${name}?`} onCancel={() => closeModal(m.id, null)} wide footer={<button className="btn" onClick={() => closeModal(m.id, null)}>Cancel</button>}>
        <AccountChoice host={name} accounts={m.accounts} onPick={(a) => closeModal(m.id, `@account:${a.id}`)} onManual={() => setManual(true)} />
      </ModalShell>
    );
  }
  return <AskpassInput m={m} />;
}

function AskpassInput({ m }) {
  const info = describePrompt(m.prompt);
  const [value, setValue] = useState('');
  const ref = useAutofocus();
  const cancel = () => closeModal(m.id, null);
  if (info.yesNo) {
    return (
      <ModalShell
        title={info.title}
        onCancel={cancel}
        wide
        footer={
          <>
            <button className="btn" onClick={() => closeModal(m.id, 'no')}>No</button>
            <button ref={ref} className="btn primary" onClick={() => closeModal(m.id, 'yes')}>Yes, connect</button>
          </>
        }
      >
        <pre className="prompt-raw">{m.prompt}</pre>
      </ModalShell>
    );
  }
  const submit = (e) => {
    e && e.preventDefault();
    closeModal(m.id, value);
  };
  return (
    <ModalShell
      title={info.title}
      onCancel={cancel}
      footer={
        <>
          <button className="btn" onClick={cancel}>Cancel</button>
          <button className="btn primary" onClick={submit}>Continue</button>
        </>
      }
    >
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>{info.label}</span>
          <input ref={ref} type={info.secret ? 'password' : 'text'} value={value} spellCheck={false} autoCapitalize="off" onChange={(e) => setValue(e.target.value)} />
        </label>
        {info.token && (
          <p className="hint">
            GitHub doesn’t accept account passwords here. Paste a personal access token instead.{' '}
            <button type="button" className="link-btn inline" onClick={() => app.openExternal(TOKEN_URL)}>
              Create one
            </button>
            . {remembersIt()}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </ModalShell>
  );
}

function CustomModal({ m }) {
  const C = m.Component;
  return <C {...m.props} close={(v) => closeModal(m.id, v === undefined ? null : v)} />;
}

const MODALS = { prompt: PromptModal, confirm: ConfirmModal, choose: ChooseModal, error: ErrorModal, clone: CloneModal, askpass: AskpassModal, custom: CustomModal };

const TOAST_ICON = { success: 'check', error: 'alert', warn: 'alert', info: 'commit' };

export default function UiHost() {
  const [state, setState] = useState({ modals: [], toasts: [], menu: null });
  useEffect(() => subscribe(setState), []);
  const top = state.modals[state.modals.length - 1];
  const M = top ? MODALS[top.type] : null;
  return (
    <>
      {M && <M key={top.id} m={top} />}
      {state.menu && (
        <Popover key={state.menu.id} anchor={state.menu.anchor} onClose={() => closeMenu(null)} className="menu-pop" minWidth={220}>
          <MenuList items={state.menu.items} onPick={(id) => closeMenu(id)} />
        </Popover>
      )}
      <div className="toasts">
        {state.toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.kind === 'progress' ? <Spinner /> : <Icon name={TOAST_ICON[t.kind] || 'commit'} size={15} />}
            <div className="toast-text">
              <div>{t.message}</div>
              {t.detail && <div className="toast-detail">{t.detail}</div>}
            </div>
            {t.kind !== 'progress' && (
              <button className="icon-btn" onClick={() => dismissToast(t.id)}>
                <Icon name="x" size={12} />
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
