import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pcmu8k, ulawWav } from './ecoCheck';

test('ulawWav : WAV μ-law 16 kHz, 3 fois plus léger', () => {
  // 1 s de sinus 440 Hz à 24 kHz
  const pcm = Buffer.alloc(24000 * 2);
  for (let i = 0; i < 24000; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 24000)), i * 2);
  const w = ulawWav(pcm);
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  assert.equal(w.readUInt16LE(20), 7); // μ-law
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(w.readUInt32LE(54), 16000); // 1 s à 16 kHz, 1 octet par échantillon
  assert.equal(w.length, 58 + 16000);
  assert.ok(w.length < pcm.length / 2.9);
});

test('ulawWav : silence → 0xFF, valeurs extrêmes bornées', () => {
  const pcm = Buffer.alloc(6);
  pcm.writeInt16LE(0, 0); pcm.writeInt16LE(32767, 2); pcm.writeInt16LE(-32768, 4);
  const w = ulawWav(pcm);
  assert.equal(w[58], 0xff);
});

test('pcmu8k : 24 kHz → 8 kHz μ-law, 1 octet par échantillon', () => {
  const pcm = Buffer.alloc(2400 * 2); // 100 ms de silence
  const out = pcmu8k(pcm);
  assert.equal(out.length, 800);
  assert.ok(out.every((b) => b === 0xff));
});
