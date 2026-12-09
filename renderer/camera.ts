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

// ---- « je bug » : qualité Teams catastrophique (compression à mort), puis coupure ----
// Pendant GLITCH_MS l'image se dégrade : JPEG en qualité minimale (gros blocs, couleurs baveuses),
// très basse définition, images qui saccadent, morceaux de l'image précédente qui restent collés
// (paquets perdus). À la fin, l'image se fige sur la dernière vue pourrie : la caméra « a coupé ».
const GLITCH_MS = 7_000;
let glitchStart = 0;
let glitchBusy = false;
let nextGlitchFrameAt = 0;
const gSmall = document.createElement('canvas');
const gSmallCtx = gSmall.getContext('2d')!;
const gPrev = document.createElement('canvas');
gPrev.width = canvas.width; gPrev.height = canvas.height;
const gPrevCtx = gPrev.getContext('2d')!;

function startGlitch(now: number) {
  if (video.readyState < 2) return;
  if (frozenUntil) { frozenUntil = 0; void video.play(); }
  glitchStart = now;
  nextGlitchFrameAt = 0;
  gPrevCtx.drawImage(canvas, 0, 0);
  api.log('Caméra : « je bug » (compression à mort puis coupure)');
}

/** encode / décode en JPEG à la qualité donnée (le vrai rendu d'un codec à bout de débit) */
async function crush(src: CanvasImageSource, w: number, h: number, q: number): Promise<ImageBitmap> {
  gSmall.width = w; gSmall.height = h;
  gSmallCtx.imageSmoothingEnabled = true;
  gSmallCtx.drawImage(src, 0, 0, w, h);
  let blob: Blob = await new Promise((r) => gSmall.toBlob((b) => r(b!), 'image/jpeg', q));
  // deuxième passe : les blocs se dégradent encore (ré-encodage en cascade)
  const bmp1 = await createImageBitmap(blob);
  gSmallCtx.drawImage(bmp1, 0, 0);
  bmp1.close();
  blob = await new Promise((r) => gSmall.toBlob((b) => r(b!), 'image/jpeg', q));
  return createImageBitmap(blob);
}

async function glitchFrame(now: number) {
  const t = Math.min(1, (now - glitchStart) / GLITCH_MS); // 0 → 1 : de plus en plus mauvais
  const W = canvas.width, H = canvas.height;
  // définition : 256×144 → 96×54 ; qualité JPEG : 0.08 → 0.01
  const w = Math.round(256 - 160 * t), h = Math.round(w * 9 / 16);
  const q = 0.08 - 0.07 * t;
  // source : la vidéo cadrée comme d'habitude, avec un peu de flou
  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = Math.max(W / vw, H / vh);
  const sw = W / scale, sh = H / scale, sx = (vw - sw) / 2, sy = (vh - sh) / 2;
  low.width = w; low.height = h;
  lowCtx.filter = `blur(${(1 + 2 * t).toFixed(1)}px)`;
  lowCtx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
  lowCtx.filter = 'none';
  const bmp = await crush(low, w, h, q);
  ctx.imageSmoothingEnabled = true;
  if (Math.random() < 0.35 + 0.4 * t) {
    // paquets perdus : seuls quelques blocs se mettent à jour, le reste garde l'image d'avant
    const bw = W / 8, bh = H / 6;
    ctx.drawImage(gPrev, 0, 0);
    for (let i = 0; i < 6 + Math.random() * 14; i++) {
      const bx = Math.floor(Math.random() * 8) * bw, by = Math.floor(Math.random() * 6) * bh;
      const k = w / W;
      ctx.drawImage(bmp, bx * k, by * k, bw * k, bh * k, bx, by, bw, bh);
    }
  } else {
    ctx.drawImage(bmp, 0, 0, W, H);
  }
  bmp.close();
  // bandes de couleurs baveuses : légère dérive vers le vert/magenta typique d'un flux cassé
  if (Math.random() < 0.25 * t) {
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = Math.random() < 0.5 ? 'rgba(0,255,80,0.12)' : 'rgba(255,0,180,0.10)';
    const y = Math.random() * H;
    ctx.fillRect(0, y, W, H * (0.1 + Math.random() * 0.3));
    ctx.globalCompositeOperation = 'source-over';
  }
  gPrevCtx.drawImage(canvas, 0, 0);
  // saccades : 8 → 2 images/s, avec des micro-gels
  const fps = 8 - 6 * t;
  nextGlitchFrameAt = now + 1000 / fps + (Math.random() < 0.2 ? rand(300, 900) : 0);
}

let last = performance.now();
let lastTitle = '';
function frame(now: number) {
  const dt = Math.min(0.2, (now - last) / 1000);
  last = now;

  if (glitchStart) {
    if (now - glitchStart >= GLITCH_MS) {
      glitchStart = 0;
      freeze(now); // la caméra « coupe » : figée sur la dernière image pourrie
    } else if (!glitchBusy && now >= nextGlitchFrameAt) {
      glitchBusy = true;
      glitchFrame(now).catch((e) => api.log(`Caméra : bug simulé en erreur (${(e as Error).message})`)).finally(() => { glitchBusy = false; });
    }
  } else if (frozenUntil) {
    if (now >= frozenUntil) resume(now);
  } else {
    if (drops && now >= nextDropAt) freeze(now);
    if (now >= nextChangeAt) pickTarget(now);
    // rapprochement progressif (~2 px de flou par seconde)
    blur += Math.sign(target.blur - blur) * Math.min(Math.abs(target.blur - blur), 2 * dt);
    res += Math.sign(target.res - res) * Math.min(Math.abs(target.res - res), 0.05 * dt);
    draw();
  }

  const title = glitchStart ? 'je bug…' : frozenUntil ? `figée ${fmt(frozenUntil - now)}` : `flou ${blur.toFixed(0)}`;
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
  else if (cmd === 'resume') { glitchStart = 0; resume(now); }
  else if (cmd === 'glitch') startGlitch(now);
  else void load();
});

void load();
requestAnimationFrame(frame);
