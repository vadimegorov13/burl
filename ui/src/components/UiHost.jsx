import React, { useEffect, useMemo, useRef, useState } from 'react';
import { subscribe, closeModal, closeMenu } from '../ui.js';
import { Popover, MenuList, Highlight } from './Dropdown.jsx';
import { app, bus } from '../api.js';
import { FoldArrow, Icon, Spinner } from './common.jsx';
import Toasts from './Toasts.jsx';
import KeyList from './KeyList.jsx';
import { isLinux, isMac, isWindows, remembersIt } from '../platform.js';
import { useDialog } from '../lib/dialogs.js';
import { useFieldList } from '../lib/fieldList.js';
import { looksLikeRepo, repoNameOf } from '../lib/names.js';
import { rankGroups } from '../lib/rank.js';
import { describePrompt, hostOf, sshAddCommand, tokenPage } from '../lib/signin.js';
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
  const d = useDialog(onCancel);
  return (
    <div className="modal-backdrop bare">
      <div className={`modal${wide ? ' wide' : ''}${size ? ` ${size}` : ''} ${className}`} {...d.props}>
        {title && (
          <div className="modal-title" id={d.titleId} role="heading" aria-level={1}>
            {title}
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

/**
 * Fields: { name, label, type?, value?, placeholder?, required?, validate?(value, values), from?(values), browse? }.
 * `validate` says why a value can't be used, or null. `from` follows the other fields until it's edited.
 * `browse` is { title, join(folder, values) }: a folder picker beside the field. `message` can follow the values too.
 * type 'pick' is a list to tick: options [{ value, label, detail }], and its value is the ticked ones.
 */
/** A list to tick, with a filter once it's long. */
function PickField({ label, options, value, onChange }) {
  const [q, setQ] = useState('');
  const on = new Set(value);
  const query = q.trim().toLowerCase();
  const list = options.filter((o) => !query || `${o.label} ${o.detail || ''}`.toLowerCase().includes(query));
  const flip = (v) => onChange(on.has(v) ? value.filter((x) => x !== v) : [...value, v]);
  return (
    <div className="field">
      <span>
        {label}
        {value.length > 0 && ` · ${value.length} ticked`}
      </span>
      <div className="cl-box">
        {options.length > 8 && (
          <div className="sb-filter cl-find">
            <Icon name="search" size={13} />
            <input value={q} placeholder="Filter" aria-label={`Filter ${label.toLowerCase()}`} spellCheck={false} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />
          </div>
        )}
        <KeyList className="pick-list" label={label} aria-multiselectable="true">
          {list.map((o) => (
            <div key={o.value} role="option" aria-selected={on.has(o.value)} data-key={o.value} data-name={o.label} className="pick-row" title={o.detail} onClick={() => flip(o.value)}>
              <input type="checkbox" tabIndex={-1} aria-hidden="true" checked={on.has(o.value)} readOnly />
              <b>{o.label}</b>
              <span className="scan-rel">{o.detail}</span>
            </div>
          ))}
          {!list.length && <p className="cl-note">None match.</p>}
        </KeyList>
      </div>
    </div>
  );
}

/** Keeps the end of a long path in view (the part that changes), except while you type in it. */
const showEnd = (el) => {
  if (el && el !== document.activeElement) el.scrollLeft = el.scrollWidth;
};

function PromptModal({ m }) {
  const fields = m.fields || [];
  const [typed, setTyped] = useState(() => Object.fromEntries(fields.filter((f) => !f.from).map((f) => [f.name, f.value ?? (f.type === 'checkbox' ? false : f.type === 'pick' ? [] : '')])));
  const values = { ...typed };
  for (const f of fields) if (f.from && typed[f.name] == null) values[f.name] = f.from(typed);
  const put = (name, v) => setTyped((t) => ({ ...t, [name]: v }));
  const firstRef = useAutofocus();
  const cancel = () => closeModal(m.id, null);
  const problems = Object.fromEntries(fields.map((f) => [f.name, f.validate ? f.validate(values[f.name], values) : null]));
  const ready = fields.every((f) => !problems[f.name] && !(f.required && !String(values[f.name]).trim()));
  const submit = (e) => {
    e && e.preventDefault();
    if (ready) closeModal(m.id, values);
  };
  let focusIdx = fields.findIndex((f) => f.autofocus && f.type !== 'checkbox');
  if (focusIdx === -1) focusIdx = fields.findIndex((f) => f.type !== 'checkbox');
  const message = typeof m.message === 'function' ? m.message(values) : m.message;
  return (
    <ModalShell
      title={m.title}
      onCancel={cancel}
      wide={fields.some((f) => f.browse)}
      footer={
        <>
          <button className="btn" onClick={cancel}>Cancel</button>
          <button className={`btn ${m.danger ? 'danger' : 'primary'}`} disabled={!ready} onClick={submit}>{m.confirmLabel || 'OK'}</button>
        </>
      }
    >
      {message && <p className="modal-message">{message}</p>}
      <form onSubmit={submit} className="form">
        {fields.map((f, i) => {
          if (f.type === 'checkbox') {
            return (
              <label key={f.name} className="check">
                <input type="checkbox" checked={!!values[f.name]} onChange={(e) => put(f.name, e.target.checked)} />
                {f.label}
              </label>
            );
          }
          if (f.type === 'pick') return <PickField key={f.name} label={f.label} options={f.options} value={values[f.name]} onChange={(v) => put(f.name, v)} />;
          const why = problems[f.name];
          const own = {
            id: `f${m.id}-${f.name}`,
            ref: i === focusIdx ? firstRef : undefined,
            value: values[f.name],
            placeholder: f.placeholder || '',
            'aria-invalid': why ? true : undefined,
            'aria-describedby': why ? `f${m.id}-${f.name}-why` : undefined,
            onChange: (e) => put(f.name, e.target.value),
          };
          return (
            <div key={f.name} className="field">
              <label htmlFor={own.id}>{f.label}</label>
              {f.type === 'textarea' ? (
                <textarea
                  {...own}
                  rows={f.rows || 4}
                  spellCheck={false}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e);
                  }}
                />
              ) : (
                <div className="field-row">
                  <input {...own} ref={(el) => { if (i === focusIdx) firstRef.current = el; if (f.browse) showEnd(el); }} type={f.type || 'text'} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
                  {f.browse && (
                    <button
                      type="button"
                      className="btn"
                      onClick={async () => {
                        const d = await app.pickFolder({ title: f.browse.title, buttonLabel: 'Choose' });
                        if (d) put(f.name, f.browse.join ? f.browse.join(d, values) : d);
                      }}
                    >
                      Browse…
                    </button>
                  )}
                </div>
              )}
              {why && <p id={`f${m.id}-${f.name}-why`} className="field-why">{why}</p>}
            </div>
          );
        })}
        <button type="submit" hidden />
      </form>
    </ModalShell>
  );
}

function ConfirmModal({ m }) {
  const btnRef = useAutofocus();
  const careful = m.danger && !m.undoable; // Return doesn't do what can't be taken back
  const cancel = () => closeModal(m.id, false);
  return (
    <ModalShell
      title={m.title}
      onCancel={cancel}
      footer={
        <>
          <button ref={careful ? btnRef : undefined} className="btn" onClick={cancel}>{m.cancelLabel || 'Cancel'}</button>
          <button ref={careful ? undefined : btnRef} className={`btn ${m.danger ? 'danger' : 'primary'}`} onClick={() => closeModal(m.id, true)}>
            {m.confirmLabel || 'OK'}
          </button>
        </>
      }
    >
      {m.message && <p className="modal-message">{m.message}</p>}
      {m.list && (
        <ul className="modal-list">
          {m.list.map((x, i) =>
            x.more ? (
              <li key={i} className="more">{x.more}</li>
            ) : (
              <li key={i}>
                <span>{x.text}</span>
                <small>{x.note}</small>
              </li>
            ),
          )}
        </ul>
      )}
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
          {!m.noCancel && <button className="btn" onClick={cancel}>Cancel</button>}
          {m.choices.map((c) => (
            <button key={c.id} className={`btn ${c.primary ? 'primary' : ''} ${c.danger ? 'danger quiet' : ''}`} onClick={() => closeModal(m.id, c.id)}>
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

/** Opens Settings at Accounts, once this dialog has gone. */
function addAccount(id) {
  closeModal(id, null);
  bus.emit('open-settings', 'accounts');
}

function ErrorModal({ m }) {
  const [open, setOpen] = useState(false);
  const close = () => closeModal(m.id, null);
  const btnRef = useAutofocus();
  const page = m.host ? tokenPage(m.host) : null;
  const name = page ? page.name : m.host || 'The server';
  return (
    <ModalShell
      title={m.title}
      onCancel={close}
      wide
      footer={
        m.canRetry ? (
          <>
            <button className="btn" onClick={close}>Close</button>
            <button ref={btnRef} className="btn primary" onClick={() => closeModal(m.id, 'retry')}>Try again</button>
          </>
        ) : (
          <button ref={btnRef} className="btn primary" onClick={close}>Close</button>
        )
      }
    >
      <p className="modal-message error-text">{m.message}</p>
      {m.help === 'auth-https' && (
        <div className="help-box">
          <Icon name="key" size={16} />
          <div>
            <b>{name} didn’t accept your login.</b>{' '}
            {page
              ? `${name} wants a personal access token here, not your account’s password. Add your account and Burl signs git in for you, or create a token and paste it when Burl asks. ${remembersIt()}`
              : 'Check the username and password. Some servers want an access token instead of the password; you make one in your account’s settings there.'}
            <div className="help-actions">
              <button className="btn btn-sm" onClick={() => addAccount(m.id)}>
                <Icon name="user" size={12} /> Add account…
              </button>
              {page && page.url && (
                <button className="btn btn-sm" onClick={() => app.openExternal(page.url)}>
                  <Icon name="external" size={12} /> Create a token
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {m.help === 'auth-ssh' && (
        <div className="help-box">
          <Icon name="key" size={16} />
          <div>
            <b>{name} didn’t accept your SSH key.</b> Make sure the key is added to your account there and loaded on this computer:
            <code className="help-code">{sshAddCommand({ isMac, isWindows, isLinux })}</code>
            Or change the remote to its HTTPS address and sign in with a token instead.
          </div>
        </div>
      )}
      {m.details && (
        <>
          <button className="link-btn" onClick={() => setOpen((o) => !o)}>
            <FoldArrow open={open} /> Git output
          </button>
          {open && <pre className="error-details">{m.details}</pre>}
        </>
      )}
    </ModalShell>
  );
}

const SHOWN = 60;

// The list from last time shows at once; it's asked for again when it's over a minute old.
let lastRepos = null; // { got, at }
export const forgetAccountRepos = () => (lastRepos = null);

/** The account's repositories, searched above the address. Picking one fills the address in. */
function YourRepos({ onPick, picked }) {
  const [got, setGot] = useState(() => lastRepos && lastRepos.got); // { repos, errors }
  const [q, setQ] = useState('');
  useEffect(() => {
    if (lastRepos && Date.now() - lastRepos.at < 60e3) return undefined;
    let on = true;
    app.accountRepos().then(
      (r) => {
        if (!r.errors.length) lastRepos = { got: r, at: Date.now() };
        if (on) setGot(r);
      },
      (e) => on && setGot({ repos: [], errors: [{ site: '', message: e.message }] }),
    );
    return () => {
      on = false;
    };
  }, []);
  const found = useMemo(() => {
    const g = rankGroups([{ items: ((got && got.repos) || []).map((r) => ({ ...r, label: r.name, keywords: r.about })) }], q)[0];
    return g ? g.found : [];
  }, [got, q]);
  const list = found.slice(0, SHOWN);
  const f = useFieldList(list.length, (i) => onPick(list[i].it, true));
  const several = got && new Set(got.repos.map((r) => r.site)).size > 1;
  return (
    <div className="field">
      <label htmlFor="clone-find">Your repositories</label>
      <div className="cl-box">
        <div className="sb-filter cl-find">
          <Icon name="search" size={13} />
          <input id="clone-find" value={q} placeholder={got ? `Search ${got.repos.length}` : 'Search'} spellCheck={false} onChange={(e) => (setQ(e.target.value), f.setAt(0))} onKeyDown={f.onKeyDown} />
          {!got && <Spinner size={12} />}
        </div>
        <KeyList className="cl-list" label="Your repositories" innerRef={f.listRef}>
          {!got && <p className="cl-note">Asking your accounts…</p>}
          {got && !list.length && <p className="cl-note">{q ? 'None match. You can paste an address below.' : 'No repositories to show.'}</p>}
          {list.map(({ it, m: hit }, i) => (
            <div key={it.url} data-key={it.url} data-name={it.name} role="option" aria-selected={it.url === picked} className={`rl-row cl-row${i === f.at ? ' on' : ''}`} title={it.about || it.name} onClick={() => (f.setAt(i), onPick(it))}>
              <Icon name={it.url === picked ? 'check' : it.private ? 'lock' : 'box'} size={13} />
              <span className="cl-name"><Highlight text={it.name} ranges={hit.ranges} /></span>
              {several && <span className="dim cl-site">{it.site}</span>}
            </div>
          ))}
          {found.length > SHOWN && <p className="cl-note">{found.length - SHOWN} more. Type to narrow them down.</p>}
        </KeyList>
      </div>
      {got && got.errors.map((e, i) => <p key={i} className="field-why">{e.site ? `${e.site}: ` : ''}{e.message}</p>)}
    </div>
  );
}

function CloneModal({ m }) {
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState(m.defaultParent || '');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [copied, setCopied] = useState(null);
  const urlRef = useRef(null);
  const goRef = useRef(null);
  const cancel = () => closeModal(m.id, null);
  const finalName = nameTouched ? name : repoNameOf(url);
  const ok = url.trim() && parent && finalName;
  useEffect(() => {
    if (!m.accounts) setTimeout(() => urlRef.current && urlRef.current.focus(), 30);
    // Looked at once, when this opens, and only offered: never filled in by itself.
    app.readClipboard().then((t) => looksLikeRepo(t) && setCopied(t.trim()), () => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = (e) => {
    e && e.preventDefault();
    if (!ok) return;
    closeModal(m.id, { url: url.trim(), dest: `${parent.replace(/[/\\]+$/, '')}${m.sep || '/'}${finalName}`, name: finalName });
  };
  return (
    <ModalShell
      title="Clone a repository"
      onCancel={cancel}
      wide
      footer={
        <>
          <button className="btn" onClick={cancel}>Cancel</button>
          <button ref={goRef} className="btn primary" disabled={!ok} onClick={submit}>Clone</button>
        </>
      }
    >
      <form className="form" onSubmit={submit}>
        {m.accounts && (
          <YourRepos
            picked={url.trim()}
            onPick={(r, byKey) => {
              setUrl(r.url);
              if (byKey) setTimeout(() => goRef.current && goRef.current.focus(), 0); // Return again clones it
            }}
          />
        )}
        <div className="field">
          <label htmlFor="clone-url">{m.accounts ? 'Or any repository’s address' : 'Repository address'}</label>
          <input id="clone-url" ref={urlRef} value={url} spellCheck={false} autoCapitalize="off" placeholder="https://github.com/you/repo.git" onChange={(e) => setUrl(e.target.value)} />
          {copied && copied !== url.trim() && (
            <button type="button" className="link-btn inline cl-copied" onClick={() => setUrl(copied)}>
              Use {copied} from the clipboard
            </button>
          )}
        </div>
        <div className="field">
          <label htmlFor="clone-parent">Where to put it</label>
          <div className="field-row">
            <input id="clone-parent" ref={(el) => showEnd(el)} value={parent} spellCheck={false} onChange={(e) => setParent(e.target.value)} />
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
        </div>
        <div className="field">
          <label htmlFor="clone-name">Folder name</label>
          <input
            id="clone-name"
            value={finalName}
            spellCheck={false}
            onChange={(e) => {
              setNameTouched(true);
              setName(e.target.value);
            }}
          />
        </div>
        {!m.accounts && (
          <p className="hint">
            Private repositories work too: Burl uses your saved logins, and asks if git needs one.{' '}
            <button type="button" className="link-btn inline" onClick={() => addAccount(m.id)}>Add an account</button> to pick from your own.
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </ModalShell>
  );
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
  const info = describePrompt(m.prompt, m.context || {});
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
      {info.message && <p className="modal-message">{info.message}</p>}
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>{info.label}</span>
          <input ref={ref} type={info.secret ? 'password' : 'text'} value={value} spellCheck={false} autoCapitalize="off" onChange={(e) => setValue(e.target.value)} />
        </label>
        {info.page && (
          <p className="hint">
            {info.page.name} doesn’t take account passwords here.{' '}
            {info.page.url && (
              <>
                <button type="button" className="link-btn inline" onClick={() => app.openExternal(info.page.url)}>Create a token</button>, then paste it.{' '}
              </>
            )}
            {remembersIt()}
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

export default function UiHost() {
  const [state, setState] = useState({ modals: [], toasts: [], menu: null });
  useEffect(() => subscribe(setState), []);
  const top = state.modals[state.modals.length - 1];
  const M = top ? MODALS[top.type] : null;
  return (
    <>
      {/* one dimming behind them all: it stays put when one dialog follows another */}
      <div className={`modal-dim${M ? ' on' : ''}`} />
      {M && <M key={top.id} m={top} />}
      {state.menu && (
        <Popover key={state.menu.id} anchor={state.menu.anchor} onClose={() => closeMenu(null)} className="menu-pop" minWidth={220}>
          <MenuList items={state.menu.items} onPick={(id) => closeMenu(id)} />
        </Popover>
      )}
      <Toasts toasts={state.toasts} />
    </>
  );
}
