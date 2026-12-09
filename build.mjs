// Bundle main, preload et renderer avec esbuild. `--test` compile aussi les tests.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

// Binaire natif de capture du son système (Mac uniquement), recompilé si la source a changé.
if (process.platform === 'darwin') {
  const src = 'native/mac/audiotap.swift';
  const bin = 'native/mac/audiotap';
  if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(src).mtimeMs) {
    execFileSync('swiftc', ['-O', '-o', bin, src, '-framework', 'CoreAudio', '-framework', 'AudioToolbox'], { stdio: 'inherit' });
  }
}

// Vocabulaire du modèle de détection locale (models/vosk-fr-words.txt), lu dans sa table de symboles.
// Sert à remplacer un nom qu'il ne connaît pas (« monniot ») par des mots qu'il connaît et qui sonnent pareil.
{
  const model = 'models/vosk-fr.tar.gz', out = 'models/vosk-fr-words.txt';
  if (existsSync(model) && (!existsSync(out) || statSync(out).mtimeMs < statSync(model).mtimeMs)) {
    const tar = gunzipSync(readFileSync(model));
    let fst;
    for (let p = 0; p + 512 <= tar.length;) {
      const name = tar.subarray(p, p + 100).toString('utf8').replace(/\0.*$/s, '');
      const size = parseInt(tar.subarray(p + 124, p + 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
      if (!name) break;
      if (name.endsWith('graph/Gr.fst')) { fst = tar.subarray(p + 512, p + 512 + size); break; }
      p += 512 + Math.ceil(size / 512) * 512;
    }
    if (!fst) throw new Error(`${model} : graph/Gr.fst introuvable`);
    // table de symboles OpenFST : [longueur int32][texte][clé int64]…, à partir de « <eps> »
    const words = [];
    for (let p = fst.indexOf('<eps>') - 4; p + 12 <= fst.length;) {
      const n = fst.readInt32LE(p);
      if (n <= 0 || n > 80) break;
      words.push(fst.subarray(p + 4, p + 4 + n).toString('utf8'));
      p += 12 + n;
    }
    writeFileSync(out, words.filter((w) => !/^[<#!\[]/.test(w)).join('\n'));
    console.log(`${out} : ${words.length} mots`);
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
