// Runs before the app bundle: re-apply the last theme's colors so the window
// never flashes the default theme while settings load.
try {
  const saved = JSON.parse(localStorage.getItem('burl-theme-vars') || 'null');
  if (saved && saved.vars) {
    const root = document.documentElement;
    for (const k of Object.keys(saved.vars)) root.style.setProperty(k, saved.vars[k]);
    root.style.colorScheme = saved.dark ? 'dark' : 'light';
  }
} catch (e) {}
