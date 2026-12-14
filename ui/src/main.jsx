import './bridge.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { app } from './api.js';
import { initPlatform, isMac } from './platform.js';
import { installMenuShortcuts } from './shortcuts.js';
import App from './components/App.jsx';

// Words and shortcuts depend on the system, so ask which one before the first render.
initPlatform(() => app.appInfo()).then(() => {
  if (!isMac) {
    app
      .menuShortcuts()
      .then((list) => installMenuShortcuts(list, (id) => app.menuCommand(id).catch(() => {})))
      .catch(() => {});
  }
  createRoot(document.getElementById('root')).render(<App />);
});
