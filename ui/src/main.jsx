import './bridge.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { app } from './api.js';
import { initPlatform, isMac } from './platform.js';
import { installMenuShortcuts } from './shortcuts.js';
import { getShortcuts, loadShortcuts, shortcutsPaused } from './shortcutStore.js';
import { loadHighlighter } from './lib/highlight.js';
import { installTooltips } from './tooltips.js';
import App from './components/App.jsx';

// Words and shortcuts depend on the system, so ask which one before the first render.
initPlatform(() => app.appInfo()).then(() => {
  loadShortcuts();
  if (!isMac) installMenuShortcuts(getShortcuts, (id) => app.menuCommand(id).catch(() => {}), window, shortcutsPaused);
  installTooltips();
  createRoot(document.getElementById('root')).render(<App />);
  setTimeout(loadHighlighter, 600); // once the window has drawn, so the first diff opens in colour
});
