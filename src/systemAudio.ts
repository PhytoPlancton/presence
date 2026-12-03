// Capture du son système sur macOS via le petit binaire natif native/mac/audiotap
// (Core Audio process tap : ne demande que l'autorisation « son système »).
// Sur Windows, c'est l'interface qui capte le son (loopback natif de Chromium).
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

export class MacSystemAudio {
  private proc?: ChildProcess;
  private stopped = false;

  constructor(
    private binDir: string,
    private onPcm: (pcm: Buffer) => void,
    private log: (s: string) => void,
  ) {}

  start() {
    this.stopped = false;
    const bin = join(this.binDir, 'native', 'mac', 'audiotap');
    const p = spawn(bin, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = p;
    let rest: Buffer = Buffer.alloc(0);
    p.stdout!.on('data', (chunk: Buffer) => {
      // on renvoie des blocs de taille paire (échantillons de 16 bits complets)
      const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      const even = buf.length - (buf.length % 2);
      rest = buf.subarray(even);
      if (even) this.onPcm(buf.subarray(0, even));
    });
    p.stderr!.on('data', (d: Buffer) => d.toString().trim().split('\n').forEach((l) => this.log(l)));
    p.on('error', (err) => this.log(`audiotap introuvable ou bloqué : ${err.message}`));
    p.on('exit', (code) => {
      if (this.stopped) return;
      this.log(`audiotap arrêté (code ${code}) — relance dans 2 s`);
      setTimeout(() => this.start(), 2000);
    });
  }

  stop() {
    this.stopped = true;
    this.proc?.kill('SIGTERM');
  }
}

/** Pic d'amplitude (0-1) d'un bloc PCM16. */
export function peakOf(pcm: Buffer): number {
  let peak = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  return peak / 32768;
}
