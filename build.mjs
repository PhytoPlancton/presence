// Bundle main, preload et renderer avec esbuild. `--test` compile aussi les tests.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// Binaire natif de capture du son système (Mac uniquement), recompilé si la source a changé.
if (process.platform === 'darwin') {
  const src = 'native/mac/audiotap.swift';
  const bin = 'native/mac/audiotap';
  if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(src).mtimeMs) {
    execFileSync('swiftc', ['-O', '-o', bin, src, '-framework', 'CoreAudio', '-framework', 'AudioToolbox'], { stdio: 'inherit' });
  }
}

const common = { bundle: true, sourcemap: true, logLevel: 'warning', target: 'es2022' };

await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'cjs', external: ['electron'] });
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.js', platform: 'node', format: 'cjs', external: ['electron'] });
await build({ ...common, entryPoints: ['renderer/app.ts'], outfile: 'dist/renderer/app.js', platform: 'browser', format: 'iife' });
await build({ ...common, entryPoints: ['renderer/camera.ts'], outfile: 'dist/renderer/camera.js', platform: 'browser', format: 'iife' });

mkdirSync('dist/renderer', { recursive: true });
for (const f of ['index.html', 'camera.html', 'style.css', 'pcm-worklet.js']) cpSync(`renderer/${f}`, `dist/renderer/${f}`);

if (process.argv.includes('--test')) {
  await build({ ...common, entryPoints: ['src/detector.test.ts', 'src/ecoCheck.test.ts'], outdir: 'dist-test', platform: 'node', format: 'cjs' });
}
