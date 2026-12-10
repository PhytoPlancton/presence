// Interface : réglages, état, historique. Le moteur audio est dans audio.ts.
import type { AppEvent, ClipKind, Settings, VerdictAction } from '../src/shared';
import { AudioEngine, isVirtualCable, listDevices } from './audio';
import { KeywordSpotter } from './keyword';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const api = window.presence;
const engine = new AudioEngine();
const spotter = new KeywordSpotter();
let settings: Settings;

// ---------- État en haut ----------

type Phase = 'connecting' | 'listening' | 'speech' | 'heard' | 'replying' | 'error' | 'nokey';
const phaseText: Record<Phase, string> = {
  connecting: 'Connexion…',
  listening: "À l'écoute",
  speech: 'Quelqu’un parle',
  heard: 'Prénom entendu',
  replying: 'Réponse en cours',
  error: 'Erreur',
  nokey: 'Clé OpenAI manquante (.env)',
};
let phase: Phase = 'connecting';
let phaseHold = 0;
function setPhase(p: Phase, detail?: string, holdMs = 0) {
  if (Date.now() < phaseHold && (p === 'listening' || p === 'speech')) return;
  phase = p;
  phaseHold = holdMs ? Date.now() + holdMs : 0;
  const el = $('status');
  el.textContent = detail ? `${phaseText[p]} · ${detail}` : phaseText[p];
  el.dataset.phase = p;
}

// ---------- Armer / micro ----------

const hasPresenceClip = () => settings.clips.some((c) => (c.kind ?? 'presence') === 'presence');
function renderArm() {
  const b = $('arm');
  b.setAttribute('aria-pressed', String(settings.armed));
  b.classList.toggle('on', settings.armed);
  b.querySelector('.arm-label')!.textContent = settings.armed ? 'Armé' : 'Désarmé';
  const ready = settings.names.length > 0 && hasPresenceClip();
  b.querySelector('.arm-sub')!.textContent = settings.armed
    ? `Je réponds si on appelle ${settings.names[0]}`
    : ready ? 'Clique pour répondre à ta place' : 'Ajoute ton prénom et une réponse';
}
function renderMic() {
  const b = $('mic');
  b.classList.toggle('muted', settings.micMuted);
  b.setAttribute('aria-pressed', String(settings.micMuted));
  b.querySelector('.mic-label')!.textContent = settings.micMuted ? 'Micro coupé' : 'Micro ouvert';
}

$('arm').onclick = async () => {
  if (!settings.armed && (!settings.names.length || !hasPresenceClip())) {
    $('arm').classList.add('shake');
    setTimeout(() => $('arm').classList.remove('shake'), 400);
    return;
  }
  settings = await api.setSettings({ armed: !settings.armed });
  renderArm();
};
$('mic').onclick = async () => {
  settings = await api.setSettings({ micMuted: !settings.micMuted });
  engine.setMicMuted(settings.micMuted);
  renderMic();
};

// ---------- Prénoms ----------

function renderNames() {
  const box = $('names');
  box.replaceChildren(...settings.names.map((n) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = n;
    const x = document.createElement('button');
    x.textContent = '×';
    x.title = 'Retirer';
    x.onclick = async () => { settings = await api.setSettings({ names: settings.names.filter((m) => m !== n) }); spotter.setNames(settings.names); renderNames(); renderArm(); };
    chip.append(x);
    return chip;
  }));
}
$<HTMLInputElement>('name-input').onkeydown = async (e) => {
  if (e.key !== 'Enter') return;
  const input = e.target as HTMLInputElement;
  const added = input.value.split(',').map((s) => s.trim()).filter((s) => s && !settings.names.includes(s));
  input.value = '';
  if (!added.length) return;
  settings = await api.setSettings({ names: [...settings.names, ...added] });
  spotter.setNames(settings.names);
  renderNames();
  renderArm();
};

// ---------- Clips ----------

function renderClips() {
  for (const kind of ['presence', 'question'] as const) renderClipList(kind);
}
function renderClipList(kind: ClipKind) {
  const ul = $(`clips-${kind}`);
  ul.replaceChildren(...settings.clips.filter((c) => (c.kind ?? 'presence') === kind).map((c) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'clip-name';
    name.textContent = c.name;
    const listen = button('Écouter', 'ghost', () => engine.play(c.id, { toVisio: false, toMonitor: true }));
    const test = button('Tester en visio', 'ghost', () => engine.play(c.id, { toVisio: true, toMonitor: settings.monitor }));
    const del = button('×', 'icon', async () => { engine.forget(c.id); settings = await api.removeClip(c.id); renderClips(); renderArm(); });
    del.title = 'Supprimer';
    li.append(name, listen, test, del);
    return li;
  }));
}
function button(label: string, cls: string, onclick: () => unknown) {
  const b = document.createElement('button');
  b.textContent = label;
  b.className = cls;
  b.onclick = () => { onclick(); };
  return b;
}
async function addFiles(files: FileList | null, kind: ClipKind) {
  if (!files?.length) return;
  settings = await api.addClips([...files], kind);
  renderClips();
  renderArm();
}
// ---------- Caméra ----------

function renderVideo() {
  const ul = $('video');
  if (!settings.video) { ul.replaceChildren(); return; }
  const li = document.createElement('li');
  const name = document.createElement('span');
  name.className = 'clip-name';
  name.textContent = settings.video.name;
  const del = button('×', 'icon', async () => { settings = await api.removeVideo(); renderVideo(); });
  del.title = 'Retirer';
  li.append(name, del);
  ul.replaceChildren(li);
}
async function setVideo(files: FileList | null) {
  const f = files?.[0];
  if (!f) return;
  try {
    settings = await api.setVideo(f);
    renderVideo();
  } catch (err) {
    api.log(`Vidéo refusée : ${(err as Error).message}`);
  }
}
$('cam-open').onclick = () => api.openCamera();
api.onCameraState((s) => { $('cam-state').textContent = s ? `Caméra : ${s}` : 'Fenêtre caméra fermée.'; });
$('cam-freeze').onclick = () => api.cameraCmd('freeze');
$('cam-resume').onclick = () => api.cameraCmd('resume');
$('cam-glitch').onclick = () => api.cameraCmd('glitch');
// ---------- Téléphone & synthèse ----------
$<HTMLInputElement>('notify-to').onchange = async (e) => { settings = await api.setSettings({ notifyTo: (e.target as HTMLInputElement).value.trim() }); };
$<HTMLInputElement>('notify-token').onchange = async (e) => { settings = await api.setSettings({ notifyToken: (e.target as HTMLInputElement).value.trim() }); };
$<HTMLInputElement>('notify-calls').onchange = async (e) => { settings = await api.setSettings({ notifyCalls: (e.target as HTMLInputElement).checked }); };
$<HTMLInputElement>('record-course').onchange = async (e) => { settings = await api.setSettings({ recordCourse: (e.target as HTMLInputElement).checked }); };
$('notify-test').onclick = async () => {
  $('notify-state').textContent = 'Envoi…';
  const r = await api.notifyTest();
  $('notify-state').textContent = r === 'ok' ? 'Message envoyé : regarde ton téléphone.' : `Échec : ${r}`;
};
$('course-summarize').onclick = () => { $('course-state').textContent = 'Synthèse en cours…'; api.summarizeNow(); };
$<HTMLInputElement>('cam-drops').onchange = async (e) => { settings = await api.setSettings({ cameraDrops: (e.target as HTMLInputElement).checked }); };

document.querySelectorAll<HTMLLabelElement>('.drop').forEach((drop) => {
  if (drop.dataset.kind === 'video') {
    const input = drop.querySelector('input')!;
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); void setVideo(e.dataTransfer?.files ?? null); };
    input.onchange = () => { void setVideo(input.files).then(() => { input.value = ''; }); };
    return;
  }
  const kind = drop.dataset.kind as ClipKind;
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer?.files ?? null, kind); };
  const input = drop.querySelector('input')!;
  input.onchange = () => { addFiles(input.files, kind).then(() => { input.value = ''; }); };
});
// empêche Electron d'ouvrir un fichier lâché à côté de la zone
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// ---------- Périphériques ----------

async function renderDevices() {
  const { inputs, outputs } = await listDevices();
  const micSel = $<HTMLSelectElement>('mic-select');
  const outSel = $<HTMLSelectElement>('out-select');
  const realInputs = inputs.filter((d) => !isVirtualCable(d.label));
  micSel.replaceChildren(...realInputs.map((d) => new Option(d.label || 'Micro', d.deviceId)));
  outSel.replaceChildren(...outputs.map((d) => new Option(d.label || 'Sortie', d.deviceId)));

  // choix par défaut : le micro virtuel détecté, et le premier vrai micro
  const cable = outputs.find((d) => isVirtualCable(d.label));
  $('cable-warning').hidden = !!cable;
  if (!outputs.some((d) => d.deviceId === settings.outputDeviceId) && cable) settings = await api.setSettings({ outputDeviceId: cable.deviceId });
  if (!realInputs.some((d) => d.deviceId === settings.micDeviceId) && realInputs[0]) settings = await api.setSettings({ micDeviceId: realInputs[0].deviceId });
  micSel.value = settings.micDeviceId;
  outSel.value = settings.outputDeviceId;
}
async function restartOutput() {
  try {
    await engine.startOutput(settings.outputDeviceId, settings.micDeviceId);
    engine.setMicMuted(settings.micMuted);
    void engine.preload(settings.clips.map((c) => c.id));
  } catch (err) {
    api.log(`Sortie audio: ${(err as Error).message}`);
    setPhase('error', 'sortie audio');
  }
}
$<HTMLSelectElement>('mic-select').onchange = async (e) => { settings = await api.setSettings({ micDeviceId: (e.target as HTMLSelectElement).value }); restartOutput(); };
$<HTMLSelectElement>('out-select').onchange = async (e) => { settings = await api.setSettings({ outputDeviceId: (e.target as HTMLSelectElement).value }); restartOutput(); };
$<HTMLInputElement>('monitor').onchange = async (e) => { settings = await api.setSettings({ monitor: (e.target as HTMLInputElement).checked }); engine.monitor = settings.monitor; };
$<HTMLInputElement>('eco').onchange = async (e) => {
  settings = await api.setSettings({ eco: (e.target as HTMLInputElement).checked });
  if (settings.eco) await startSpotter();
  else setPhase('connecting');
};

// ---------- Mode éco : détection locale du prénom ----------

spotter.onLog = (s) => api.log(s);
spotter.onHit = (word) => { api.log(`Prénom repéré en local : ${word}`); api.kwsHit(word); setPhase('speech', `« ${word} » ?`, 3000); };
api.onPcm((pcm) => { if (settings?.eco) spotter.feed(pcm); });
async function startSpotter() {
  try {
    await spotter.load();
    spotter.setNames(settings.names);
  } catch (err) {
    api.log(`Détection locale impossible : ${(err as Error).message}`);
    setPhase('error', 'détection locale');
  }
}

for (const [id, key] of [['delay-min', 'delayMinMs'], ['delay-max', 'delayMaxMs']] as const) {
  $<HTMLInputElement>(id).onchange = async (e) => { settings = await api.setSettings({ [key]: Math.max(0, Number((e.target as HTMLInputElement).value) || 0) }); };
}

// ---------- Historique ----------

const historyItems = new Map<number, HTMLLIElement>();
function addHistory(id: number, text: string, matched: string | null) {
  const ul = $('history');
  ul.querySelector('.empty')?.remove();
  const li = document.createElement('li');
  if (matched) li.classList.add('matched');
  const time = document.createElement('time');
  time.textContent = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = document.createElement('p');
  p.textContent = text;
  li.append(time, p);
  if (matched) {
    const badge = document.createElement('span');
    badge.className = 'badge pending';
    badge.textContent = 'Analyse…';
    li.append(badge);
  }
  ul.prepend(li);
  historyItems.set(id, li);
  while (ul.children.length > 60) ul.lastElementChild?.remove();
}
const actionText: Record<VerdictAction, [string, string]> = {
  played: ['répondu', 'ok'],
  disarmed: ['désarmé', 'warn'],
  cooldown: ['déjà répondu', 'warn'],
  noclip: ['aucun clip', 'warn'],
  ignored: ['ignoré', 'muted'],
};
function setVerdict(id: number, intent: 'call' | 'question' | 'none', reason: string, action: VerdictAction) {
  const badge = historyItems.get(id)?.querySelector('.badge');
  if (!badge) return;
  let label: string, cls: string;
  if (intent === 'none') { label = 'Ne t’est pas adressé'; cls = 'muted'; }
  else {
    const [a, c] = actionText[action];
    label = `${intent === 'call' ? 'Appel' : 'Question'} — ${a}`;
    cls = action === 'played' && intent === 'question' ? 'info' : c;
  }
  badge.className = `badge ${cls}`;
  badge.textContent = label;
  (badge as HTMLElement).title = reason;
}
$('clear-history').onclick = () => {
  $('history').innerHTML = '<li class="empty">Rien entendu pour l’instant.</li>';
  historyItems.clear();
};

// ---------- Événements du process principal ----------

api.onEvent(async (e: AppEvent) => {
  switch (e.kind) {
    case 'status':
      setPhase(e.status, e.detail);
      break;
    case 'level':
      engine.level = Math.max(engine.level, e.level);
      break;
    case 'capture':
      break;
    case 'partial':
      $('live').textContent = e.text ? `« ${e.text} »` : '';
      break;
    case 'heard':
      addHistory(e.id, e.text, e.matched);
      if (e.matched) setPhase('heard', e.matched, 4000);
      break;
    case 'verdict':
      setVerdict(e.id, e.intent, e.reason, e.action);
      if (e.action !== 'played' && phase === 'heard') setPhase('listening');
      break;
    case 'trigger':
      setPhase('replying', undefined, 10_000);
      await new Promise((r) => setTimeout(r, e.delayMs));
      api.log(`Lecture du clip (${e.latencyMs} ms après la phrase)`);
      await engine.play(e.clipId, { toVisio: true, toMonitor: settings.monitor });
      phaseHold = 0;
      setPhase('listening');
      break;
    case 'course':
      $('course-state').textContent = e.state;
      break;
  }
});

// vumètre
setInterval(() => {
  $('meter-bar').style.width = `${Math.min(100, Math.round(engine.level * 140))}%`;
  engine.level *= 0.85;
}, 100);

// ---------- Démarrage ----------

(async () => {
  if (/Mac/.test(navigator.platform)) document.body.classList.add('mac');
  settings = await api.getSettings();
  engine.monitor = settings.monitor;
  $<HTMLInputElement>('monitor').checked = settings.monitor;
  $<HTMLInputElement>('delay-min').value = String(settings.delayMinMs);
  $<HTMLInputElement>('delay-max').value = String(settings.delayMaxMs);
  $<HTMLInputElement>('eco').checked = settings.eco;
  $<HTMLInputElement>('cam-drops').checked = settings.cameraDrops;
  renderVideo();
  $<HTMLInputElement>('notify-to').value = settings.notifyTo;
  $<HTMLInputElement>('notify-token').value = settings.notifyToken;
  $<HTMLInputElement>('notify-calls').checked = settings.notifyCalls;
  $<HTMLInputElement>('record-course').checked = settings.recordCourse;
  if (settings.eco) void startSpotter();
  renderArm();
  renderMic();
  renderNames();
  renderClips();
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
  } catch { /* l'autorisation micro sera redemandée */ }
  await renderDevices();
  await restartOutput();
  // Sur Mac, le son système est capté par le binaire natif côté process principal.
  if (document.body.classList.contains('mac')) return;
  try {
    await engine.startCapture();
  } catch (err) {
    api.log(`Capture: ${(err as Error).message}`);
    setPhase('error', 'capture du son impossible');
  }
})();
