// Process principal : fenêtre, réglages, transcription, détection de l'appel.
import { app, BrowserWindow, desktopCapturer, ipcMain, net, protocol, session, shell, systemPreferences } from 'electron';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { classify, type Verdict } from './classifier';
import { EcoChecker } from './ecoCheck';
import { findName, normalize, isNameList, isRollCall, isSimpleCall, pickDifferent } from './detector';
import { CourseRecorder, removeRecording, summarizeCourse } from './course';
import { sendMessage } from './notify';
import { defaultSettings, type AppEvent, type CameraCmd, type ClipKind, type Settings, type VerdictAction } from './shared';
import { MacSystemAudio, peakOf } from './systemAudio';
import { Transcriber } from './transcriber';

// ---------- Config (.env) & log ----------

/**
 * Cherche le .env : à côté du .exe portable (Windows), à côté de l'exécutable,
 * dans le dossier de données de l'app, puis dans le projet (dev).
 */
function loadEnv(): Record<string, string> {
  const out: Record<string, string> = { ...process.env } as Record<string, string>;
  const dirs = [
    process.env.PORTABLE_EXECUTABLE_DIR,
    dirname(process.execPath),
    app.getPath('userData'),
    app.getAppPath(),
    process.cwd(),
  ].filter((d): d is string => !!d);
  for (const dir of dirs) {
    const p = join(dir, '.env');
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
    }
    out.__ENV_FILE = p;
    // copie dans le dossier de données : une nouvelle version de l'exe, lancée d'ailleurs, retrouvera la clé
    const keep = join(app.getPath('userData'), '.env');
    if (p !== keep && !existsSync(keep)) {
      try { mkdirSync(dirname(keep), { recursive: true }); copyFileSync(p, keep); } catch { /* pas grave */ }
    }
    break;
  }
  return out;
}

const env = loadEnv();
const apiKey = env.OPENAI_API_KEY ?? '';
const sttModel = env.STT_MODEL || 'gpt-4o-transcribe';
const llmModel = env.LLM_MODEL || 'gpt-4.1-mini';
const silenceMs = Number(env.SILENCE_MS) || 400;
const summaryModel = env.SUMMARY_MODEL || 'gpt-4.1';

const dataDir = app.getPath('userData');
const clipsDir = join(dataDir, 'clips');
const videoDir = join(dataDir, 'video');
const settingsPath = join(dataDir, 'settings.json');
const logPath = join(dataDir, 'presence.log');
mkdirSync(clipsDir, { recursive: true });
mkdirSync(videoDir, { recursive: true });

function log(s: string) {
  const line = `[${new Date().toISOString().slice(11, 23)}] ${s}`;
  console.log(line);
  try { appendFileSync(logPath, line + '\n'); } catch { /* log best effort */ }
}

// ---------- Réglages ----------

let settings: Settings = { ...defaultSettings };
try { settings = { ...defaultSettings, ...JSON.parse(readFileSync(settingsPath, 'utf8')) }; } catch { /* premier lancement */ }
// Par sécurité, on démarre toujours désarmé et micro coupé.
settings.armed = env.PRESENCE_DEV_ARM === '1'; // tests uniquement
settings.micMuted = true;

function saveSettings() { writeFileSync(settingsPath, JSON.stringify(settings, null, 2)); }

// ---------- Fenêtre ----------

let win: BrowserWindow | null = null;
function emit(e: AppEvent) { win?.webContents.send('event', e); }

// ---------- Messages sur le téléphone ----------

function notifyTarget() {
  const token = settings.notifyToken || env.EDJ_API_TOKEN || '';
  const to = settings.notifyTo || env.NOTIFY_TO || '';
  return token && to ? { token, to } : undefined;
}
function notify(text: string, force = false): Promise<void> {
  const t = notifyTarget();
  if (!t || (!force && !settings.notifyCalls)) return Promise.resolve();
  return sendMessage(t, text)
    .then(() => log(`Message envoyé au téléphone : ${text.slice(0, 80)}`))
    .catch((err) => { log(`Message au téléphone en erreur : ${(err as Error).message}`); throw err; });
}
/** « le prof fait l'appel » : au plus un message toutes les 5 min */
let lastRollCallAt = 0;

function createWindow() {
  win = new BrowserWindow({
    width: 440,
    height: 760,
    minWidth: 380,
    minHeight: 560,
    title: 'Présence',
    backgroundColor: '#0e0f12',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  win.loadFile(join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { win = null; camWin?.close(); });
  // erreurs de la fenêtre (y compris la détection locale) dans le journal
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') log(`[fenêtre ${e.level}] ${e.message}`); });
}

// ---------- Transcription + détection ----------

const transcriber = new Transcriber({ apiKey, model: sttModel, silenceMs, log });
const recent: string[] = [];
let heardSerial = 0;
let lastTriggerAt = 0;
let lastClipId: string | undefined;

transcriber.onStatus = (status, detail) => emit({ kind: 'status', status, detail });
transcriber.onPartial = (text) => emit({ kind: 'partial', text });
// Anti-écho : l'app capte tout le son du Mac, y compris ses propres réponses.
// On ignore toute phrase qui se termine pendant une lecture ou dans la seconde et demie qui suit.
const ECHO_TAIL_MS = 1500;
let playingCount = 0;
let playStartAt = 0;
let playEndAt = 0;
ipcMain.on('playback', (_e, playing: boolean) => {
  if (playing) { if (playingCount++ === 0) playStartAt = Date.now(); }
  else if (--playingCount <= 0) { playingCount = 0; playEndAt = Date.now(); }
});
function isEcho(speechEndAt: number) {
  if (playingCount > 0) return speechEndAt >= playStartAt - 200;
  return speechEndAt >= playStartAt - 200 && speechEndAt <= playEndAt + ECHO_TAIL_MS;
}

async function handleFinal(text: string, speechEndAt: number) {
  if (isEcho(speechEndAt)) { log(`(écho ignoré) ${text}`); return; }
  const id = ++heardSerial;
  const context = recent.slice(-3);
  recent.push(text);
  if (recent.length > 10) recent.shift();

  const matched = findName(text, settings.names);
  emit({ kind: 'heard', id, text, at: Date.now(), matched });
  if (!matched) {
    if (isRollCall(text) && Date.now() - lastRollCallAt > 5 * 60_000) {
      lastRollCallAt = Date.now();
      log(`Appel de la classe repéré : ${text}`);
      void notify(`🧑‍🏫 Le prof fait l'appel : « ${text} »`).catch(() => {});
    }
    return;
  }
  if (isNameList(text, settings.names)) {
    log(`(hallucination ignorée) ${text}`);
    emit({ kind: 'verdict', id, intent: 'none', reason: 'énumération de prénoms', ms: 0, action: 'ignored' });
    return;
  }

  let verdict: Verdict;
  try {
    // Raccourci : simple appel de présence (« Nicolas ? », « Nicolas, tu es là ? ») → pas besoin du LLM (~1 s gagnée).
    verdict = isSimpleCall(text, matched)
      ? { intent: 'call', reason: 'appel simple (raccourci)', ms: 0 }
      : await classify({ apiKey, model: llmModel, name: matched, sentence: text, context });
  } catch (err) {
    log(`Classifieur en erreur: ${(err as Error).message}`);
    emit({ kind: 'verdict', id, intent: 'none', reason: 'erreur LLM', ms: 0, action: 'ignored' });
    return;
  }
  log(`Verdict « ${text} » → ${verdict.intent.toUpperCase()} (${verdict.reason}, ${verdict.ms} ms)`);

  let action: VerdictAction = 'ignored';
  if (verdict.intent !== 'none') {
    // appel → clips « présence » ; question → clips « question » (jamais l'un pour l'autre)
    const kind: ClipKind = verdict.intent === 'call' ? 'presence' : 'question';
    const clip = pickDifferent(settings.clips.filter((c) => (c.kind ?? 'presence') === kind).map((c) => c.id), lastClipId);
    if (!settings.armed) action = 'disarmed';
    else if (Date.now() - lastTriggerAt < settings.cooldownSec * 1000) action = 'cooldown';
    else if (!clip) action = 'noclip';
    else {
      action = 'played';
      lastTriggerAt = Date.now();
      lastClipId = clip;
      const lo = Math.min(settings.delayMinMs, settings.delayMaxMs);
      const hi = Math.max(settings.delayMinMs, settings.delayMaxMs);
      const delayMs = Math.round(lo + Math.random() * (hi - lo));
      const latencyMs = Date.now() - speechEndAt + delayMs;
      log(`Réponse : clip ${clip}, délai ajouté ${delayMs} ms, ~${latencyMs} ms après la fin de la phrase`);
      emit({ kind: 'trigger', id, clipId: clip, delayMs, latencyMs });
      // question : « je bug » aussi à l'image (compression à mort puis la caméra coupe)
      if (kind === 'question') camWin?.webContents.send('camera:cmd', 'glitch');
    }
  }
  emit({ kind: 'verdict', id, intent: verdict.intent, reason: verdict.reason, ms: verdict.ms, action });
  if (verdict.intent !== 'none') {
    const what = verdict.intent === 'call' ? '📣 On t\'appelle' : '❓ On te pose une question';
    const done = action === 'played' ? 'Présence a répondu.' : action === 'disarmed' ? 'Pas répondu : désarmé.' : action === 'cooldown' ? 'Pas répondu : déjà répondu à l\'instant.' : 'Pas répondu.';
    void notify(`${what} : « ${text} »\n${done}`).catch(() => {});
  }
}
transcriber.onFinal = (text, speechEndAt) => { void handleFinal(text, speechEndAt); };

// ---------- Mode éco ----------
// Le prénom est repéré en local (Vosk, dans la fenêtre) ; seul l'extrait autour part au cloud.

const eco = new EcoChecker({ apiKey, model: sttModel, log, onText: (text, endAt) => { void handleFinal(text, endAt); } });

/** tout le son de la visio passe par ici (Mac : binaire natif ; Windows : la fenêtre) */
const course = new CourseRecorder(join(dataDir, 'cours'), log);
const coursesOut = join(app.getPath('documents'), 'Présence');
let summarizing = false;

async function runSummary(file: string) {
  if (summarizing) return;
  summarizing = true;
  const progress = (state: string) => emit({ kind: 'course', state });
  try {
    const { path, summary } = await summarizeCourse(file, { apiKey, sttModel, llmModel: summaryModel, outDir: coursesOut, names: settings.names, log, progress });
    removeRecording(file);
    progress(`Synthèse prête : ${path}`);
    void shell.openPath(path);
    const text = `📝 Synthèse du cours\n\n${summary}`;
    await notify(text.length > 3500 ? `${text.slice(0, 3500)}…\n(la suite est dans le fichier sur l'ordinateur)` : text).catch(() => {});
  } catch (err) {
    log(`Cours : synthèse en erreur : ${(err as Error).message}`);
    progress(`Synthèse en erreur : ${(err as Error).message} (l'enregistrement est gardé, réessaie avec le bouton)`);
  } finally {
    summarizing = false;
  }
}
ipcMain.on('course:summarize', () => {
  course.stop();
  const file = course.latest();
  if (file) void runSummary(file);
  else emit({ kind: 'course', state: 'Aucun cours enregistré.' });
});

function onAudio(pcm: Buffer) {
  if (settings.armed && settings.recordCourse) {
    try { course.append(pcm); } catch (err) { log(`Cours : écriture impossible (${(err as Error).message})`); }
  }
  if (settings.eco) {
    eco.append(pcm);
    win?.webContents.send('pcm', pcm);
  } else {
    transcriber.append(pcm);
  }
}

/** applique le mode : éco = pas de transcription continue */
function applyMode() {
  if (!apiKey) return;
  if (settings.eco) {
    transcriber.close();
    log('Mode éco : détection du prénom en local, le cloud ne reçoit que les extraits');
    emit({ kind: 'status', status: 'listening', detail: 'mode éco' });
  } else {
    log('Mode continu : transcription cloud en permanence');
    transcriber.connect();
  }
}
ipcMain.on('kws:hit', (_e, word: string) => { if (settings.eco) eco.hit(word); });

// ---------- IPC ----------

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, patch: Partial<Settings>) => {
  settings = { ...settings, ...patch };
  saveSettings();
  if ('armed' in patch) {
    log(patch.armed ? 'ARMÉ' : 'Désarmé');
    if (!patch.armed) {
      // fin du cours : synthèse si au moins 5 min de parole enregistrées
      const rec = course.stop();
      if (rec && rec.seconds >= 300) void runSummary(rec.file);
      else if (rec) emit({ kind: 'course', state: `Enregistrement de ${Math.round(rec.seconds / 60)} min : trop court pour une synthèse auto (bouton pour la faire quand même).` });
    }
  }
  if ('recordCourse' in patch && !patch.recordCourse) course.stop();
  if ('eco' in patch) applyMode();
  if ('cameraDrops' in patch) camWin?.webContents.send('camera:cmd', 'reload');
  return settings;
});
ipcMain.handle('notify:test', async () => {
  if (!notifyTarget()) return 'Renseigne ton numéro (et le jeton, sauf s\'il est dans le .env).';
  try { await notify('✅ Présence : les messages arrivent bien sur ce téléphone.', true); return 'ok'; }
  catch (err) { return (err as Error).message; }
});
ipcMain.handle('clips:add', (_e, paths: string[], kind: ClipKind) => {
  for (const p of paths) {
    const ext = extname(p).toLowerCase();
    if (!['.mp3', '.m4a', '.wav', '.ogg', '.aac'].includes(ext)) continue;
    const id = randomUUID();
    const file = `${id}${ext}`;
    copyFileSync(p, join(clipsDir, file));
    settings.clips.push({ id, name: basename(p, ext), file, kind });
    log(`Clip ajouté (${kind}) : ${basename(p)}`);
  }
  saveSettings();
  return settings;
});
ipcMain.handle('clips:remove', (_e, id: string) => {
  const clip = settings.clips.find((c) => c.id === id);
  if (clip) { try { unlinkSync(join(clipsDir, clip.file)); } catch { /* déjà supprimé */ } }
  settings.clips = settings.clips.filter((c) => c.id !== id);
  saveSettings();
  return settings;
});
ipcMain.handle('clips:read', (_e, id: string) => {
  const clip = settings.clips.find((c) => c.id === id);
  if (!clip) throw new Error('clip introuvable');
  const buf = readFileSync(join(clipsDir, clip.file));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});
// ---------- Fausse caméra ----------
// Une fenêtre joue la vidéo (floue, parfois figée) ; OBS la capture et en fait une caméra pour Teams.

let camWin: BrowserWindow | null = null;
function openCamera() {
  if (camWin) { camWin.show(); camWin.focus(); return; }
  camWin = new BrowserWindow({
    width: 1280,
    height: 720,
    title: 'Présence — caméra',
    // sans cadre : OBS capture la vidéo seule, sans barre de titre (on la déplace en la glissant)
    frame: false,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    // continue à tourner même derrière d'autres fenêtres (OBS la capture)
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false },
  });
  camWin.setMenuBarVisibility(false);
  camWin.loadFile(join(__dirname, 'renderer', 'camera.html'));
  camWin.on('page-title-updated', (e) => e.preventDefault());
  camWin.on('closed', () => { camWin = null; win?.webContents.send('camera:state', ''); });
  camWin.webContents.on('console-message', (e) => { if (e.level === 'error') log(`[caméra error] ${e.message}`); });
}
ipcMain.on('camera:open', () => openCamera());
ipcMain.on('camera:cmd', (_e, cmd: CameraCmd) => camWin?.webContents.send('camera:cmd', cmd));
// Le titre de la fenêtre reste fixe pour qu'OBS la retrouve ; l'état s'affiche dans la fenêtre principale.
ipcMain.on('camera:state', (_e, state: string) => win?.webContents.send('camera:state', state));
ipcMain.handle('video:set', (_e, path: string) => {
  const ext = extname(path).toLowerCase();
  if (!['.mp4', '.mov', '.webm', '.m4v', '.mkv'].includes(ext)) throw new Error('format vidéo non pris en charge');
  if (settings.video) { try { unlinkSync(join(videoDir, settings.video.file)); } catch { /* déjà supprimée */ } }
  const file = `${randomUUID()}${ext}`;
  copyFileSync(path, join(videoDir, file));
  settings.video = { name: basename(path, ext), file };
  saveSettings();
  log(`Vidéo caméra : ${basename(path)}`);
  camWin?.webContents.send('camera:cmd', 'reload');
  return settings;
});
ipcMain.handle('video:remove', () => {
  if (settings.video) { try { unlinkSync(join(videoDir, settings.video.file)); } catch { /* déjà supprimée */ } }
  settings.video = undefined;
  saveSettings();
  camWin?.webContents.send('camera:cmd', 'reload');
  return settings;
});
ipcMain.handle('video:read', () => {
  if (!settings.video) return null;
  const buf = readFileSync(join(videoDir, settings.video.file));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.on('audio:pcm', (_e, pcm: ArrayBuffer) => onAudio(Buffer.from(pcm)));

// Sur Mac, le son système vient du binaire natif ; le vumètre est envoyé ~10 fois par seconde.
let levelPeak = 0;
let levelAt = 0;
const macAudio = process.platform === 'darwin'
  ? new MacSystemAudio(app.getAppPath(), (pcm) => {
    onAudio(pcm);
    levelPeak = Math.max(levelPeak, peakOf(pcm));
    if (Date.now() - levelAt > 100) { emit({ kind: 'level', level: levelPeak }); levelPeak = 0; levelAt = Date.now(); }
  }, log)
  : undefined;
ipcMain.on('log', (_e, s: string) => log(`[ui] ${s}`));

// ---------- Démarrage ----------

// Le modèle de détection locale est servi à la fenêtre par un protocole interne (presence://model/…).
protocol.registerSchemesAsPrivileged([{ scheme: 'presence', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const modelsDir = app.isPackaged ? join(process.resourcesPath, 'models') : join(app.getAppPath(), 'models');

app.whenReady().then(async () => {
  log(`=== Présence démarré sur ${process.platform} (STT ${sttModel}, LLM ${llmModel}, données ${dataDir}) ===`);
  log(env.__ENV_FILE ? `Config : ${env.__ENV_FILE}` : 'Config : aucun fichier .env trouvé');
  if (process.platform === 'darwin') await systemPreferences.askForMediaAccess('microphone');

  const allowed = ['media', 'display-capture', 'speaker-selection'];
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.includes(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.includes(permission));
  if (process.platform === 'darwin') log(`Autorisation macOS enregistrement écran/audio : ${systemPreferences.getMediaAccessStatus('screen')}`);
  // Capture du son de la visio : on demande l'écran (obligatoire) + le son système en loopback.
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      cb({ video: sources[0], audio: 'loopback' });
    } catch (err) {
      log(`Capture refusée par le système : ${(err as Error).message}`);
      cb({});
    }
  });

  protocol.handle('presence', async (req) => {
    const file = join(modelsDir, basename(new URL(req.url).pathname));
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    return new Response(res.body, { status: res.status, headers });
  });

  createWindow();
  win!.webContents.once('did-finish-load', () => {
    emit({ kind: 'capture', native: !!macAudio });
    if (!apiKey) { emit({ kind: 'status', status: 'nokey' }); return; }
    applyMode();
    macAudio?.start();
  });
});

app.on('window-all-closed', () => { macAudio?.stop(); transcriber.close(); course.stop(); app.quit(); });
