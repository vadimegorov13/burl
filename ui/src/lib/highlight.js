import { useEffect, useRef, useSyncExternalStore } from 'react';
import { splitPath } from './format.js';

// Syntax colouring for diffs, blame and the conflict editor. The highlighter is big,
// so it's read after the window has drawn, or when a file opens before that; until
// then code shows without colours.
let hljs = null;
let loading = null;
const waiting = new Set();

export function loadHighlighter() {
  loading ||= import('highlight.js/lib/common').then(
    (m) => {
      hljs = m.default;
      waiting.forEach((f) => f());
    },
    () => {
      loading = null; // tried again with the next file
    },
  );
  return loading;
}

const subscribe = (f) => {
  waiting.add(f);
  return () => waiting.delete(f);
};

const EXT_LANG = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin',
  swift: 'swift', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'csharp', php: 'php', css: 'css', scss: 'scss', less: 'less',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', plist: 'xml',
  json: 'json', jsonc: 'json', md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml',
  sh: 'bash', zsh: 'bash', bash: 'bash', sql: 'sql', lua: 'lua', pl: 'perl', r: 'r',
  m: 'objectivec', mm: 'objectivec', ini: 'ini', toml: 'ini', cfg: 'ini', graphql: 'graphql', gql: 'graphql',
  diff: 'diff', patch: 'diff', vb: 'vbnet',
};
const NAME_LANG = { makefile: 'makefile', gnumakefile: 'makefile', '.gitignore': 'bash', '.zshrc': 'bash', '.bashrc': 'bash' };

export function languageFor(path) {
  const name = splitPath(path).name.toLowerCase();
  if (NAME_LANG[name]) return NAME_LANG[name];
  const ext = name.includes('.') ? name.split('.').pop() : '';
  return EXT_LANG[ext] || null;
}

export function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function useHighlighter(lang) {
  const cache = useRef(new Map());
  const ready = useSyncExternalStore(subscribe, () => !!hljs);
  useEffect(() => {
    if (lang && !ready) loadHighlighter();
  }, [lang, ready]);
  useEffect(() => {
    cache.current = new Map();
  }, [lang]);
  return (text) => {
    if (!lang || !ready || text.length > 2000 || !hljs.getLanguage(lang)) return escapeHtml(text);
    let html = cache.current.get(text);
    if (html == null) {
      try {
        html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
      } catch {
        html = escapeHtml(text);
      }
      cache.current.set(text, html);
    }
    return html;
  };
}

