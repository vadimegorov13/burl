// Bundles the interface (ui/) into dist/ui, which Tauri serves to the window.
import * as esbuild from 'esbuild';
import fs from 'node:fs';

const dev = process.argv.includes('--dev');
const out = 'dist/ui';
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

await esbuild.build({
  entryPoints: { bundle: 'ui/src/main.jsx' },
  bundle: true,
  outdir: out,
  // what's imported with import() goes in files of its own, read when it's first needed
  format: 'esm',
  splitting: true,
  chunkNames: 'parts/[name]-[hash]',
  platform: 'browser',
  target: ['safari15'],
  jsx: 'automatic',
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
  logLevel: 'info',
});
for (const f of ['index.html', 'boot.js', 'styles.css']) fs.copyFileSync(`ui/${f}`, `${out}/${f}`);
