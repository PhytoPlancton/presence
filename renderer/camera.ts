// Fausse caméra : la vidéo tourne en boucle, alterne « très flou » et « moins flou »
// comme une mauvaise connexion, et se fige de temps en temps pendant ~3 minutes.
// OBS capture cette fenêtre et la présente à Teams comme une caméra.

import type { CameraCmd } from "../src/shared";

const api = window.presence;
const canvas = document.getElementById('cam') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const video = document.createElement('video');
video.muted = true;
video.loop = true;
video.playsInline = true;

// Image basse définition puis agrandie : donne l'aspect « visio compressée ».
const low = document.createElement('canvas');
const lowCtx = low.getContext('2d')!;

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const MIN = 60_000;

// ---- flou : alterne entre très flou et moins flou ----
const VERY = { blur: [9, 14], res: [0.12, 0.2] } as const;   // très flou, très pixelisé
const LESS = { blur: [1.5, 4], res: [0.3, 0.45] } as const;  // moins flou
let blur = 6, res = 0.25;            // valeurs courantes
let target = { blur: 10, res: 0.15 };
let veryNext = false;
let nextChangeAt = 0;
function pickTarget(now: number) {
  const p = veryNext ? VERY : LESS;
  veryNext = !veryNext;
  target = { blur: rand(p.blur[0], p.blur[1]), res: rand(p.res[0], p.res[1]) };
  // de temps en temps un changement brutal (chute de débit), sinon progressif
  if (Math.random() < 0.3) { blur = target.blur; res = target.res; }
  nextChangeAt = now + rand(12_000, 35_000);
}

// ---- coupures : image figée ~3 min ----
let drops = true;
let frozenUntil = 0;
let nextDropAt = 0;
function scheduleDrop(now: number) { nextDropAt = now + rand(8 * MIN, 18 * MIN); }
function freeze(now: number, ms = rand(2.5 * MIN, 3.5 * MIN)) {
  if (video.readyState < 2) return; // rien d'affiché encore : figer donnerait un écran noir
  frozenUntil = now + ms;
  video.pause();
}
function resume(now: number) {
  frozenUntil = 0;
  void video.play();
  scheduleDrop(now);
}

let last = performance.now();
let lastTitle = '';
function frame(now: number) {
  const dt = Math.min(0.2, (now - last) / 1000);
  last = now;

  if (frozenUntil) {
    if (now >= frozenUntil) resume(now);
  } else {
    if (drops && now >= nextDropAt) freeze(now);
    if (now >= nextChangeAt) pickTarget(now);
    // rapprochement progressif (~2 px de flou par seconde)
    blur += Math.sign(target.blur - blur) * Math.min(Math.abs(target.blur - blur), 2 * dt);
    res += Math.sign(target.res - res) * Math.min(Math.abs(target.res - res), 0.05 * dt);
    draw();
  }

  const title = frozenUntil ? `figée ${fmt(frozenUntil - now)}` : `flou ${blur.toFixed(0)}`;
  if (title !== lastTitle) { lastTitle = title; api.cameraState(title); }
  requestAnimationFrame(frame);
}
const fmt = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function draw() {
  if (video.readyState < 2) return;
  const W = canvas.width, H = canvas.height;
  // cadrage « cover » de la vidéo dans 16:9
  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = Math.max(W / vw, H / vh);
  const sw = W / scale, sh = H / scale, sx = (vw - sw) / 2, sy = (vh - sh) / 2;
  low.width = Math.max(32, Math.round(W * res));
  low.height = Math.max(18, Math.round(H * res));
  lowCtx.imageSmoothingEnabled = true;
  lowCtx.drawImage(video, sx, sy, sw, sh, 0, 0, low.width, low.height);
  ctx.filter = `blur(${blur.toFixed(1)}px)`;
  ctx.imageSmoothingEnabled = true;
  // léger débord pour cacher les bords transparents du flou
  const m = blur * 2;
  ctx.drawImage(low, -m, -m, W + 2 * m, H + 2 * m);
  ctx.filter = 'none';
}

let blobUrl = '';
async function load() {
  const settings = await api.getSettings();
  drops = settings.cameraDrops;
  const buf = await api.readVideo();
  (document.getElementById('empty') as HTMLElement).hidden = !!buf;
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  if (!buf) { video.removeAttribute('src'); ctx.clearRect(0, 0, canvas.width, canvas.height); return; }
  blobUrl = URL.createObjectURL(new Blob([buf]));
  video.src = blobUrl;
  await video.play().catch((e) => api.log(`Caméra : lecture impossible (${(e as Error).message})`));
  const now = performance.now();
  frozenUntil = 0;
  scheduleDrop(now);
  pickTarget(now);
  api.log(`Caméra : vidéo chargée (${video.videoWidth}×${video.videoHeight}), coupures ${drops ? 'activées' : 'désactivées'}`);
}

api.onCameraCmd((cmd) => {
  const now = performance.now();
  if (cmd === 'freeze') freeze(now);
  else if (cmd === 'resume') resume(now);
  else void load();
});

void load();
requestAnimationFrame(frame);
