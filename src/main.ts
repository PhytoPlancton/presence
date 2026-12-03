// Process principal : fenêtre, réglages, transcription, détection de l'appel.
import { app, BrowserWindow, desktopCapturer, ipcMain, session, systemPreferences } from 'electron';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { classify, type Verdict } from './classifier';
import { findName, normalize, isNameList, pickDifferent } from './detector';
import { defaultSettings, type AppEvent, type ClipKind, type Settings, type VerdictAction } from './shared';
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
    break;
  }
  return out;
}

const env = loadEnv();
const apiKey = env.OPENAI_API_KEY ?? '';
const sttModel = env.STT_MODEL || 'gpt-4o-transcribe';
const llmModel = env.LLM_MODEL || 'gpt-4.1-mini';
const silenceMs = Number(env.SILENCE_MS) || 400;

const dataDir = app.getPath('userData');
const clipsDir = join(dataDir, 'clips');
const settingsPath = join(dataDir, 'settings.json');
const logPath = join(dataDir, 'presence.log');
mkdirSync(clipsDir, { recursive: true });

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
  win.on('closed', () => { win = null; });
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

transcriber.onFinal = async (text, speechEndAt) => {
  if (isEcho(speechEndAt)) { log(`(écho ignoré) ${text}`); return; }
  const id = ++heardSerial;
  const context = recent.slice(-3);
  recent.push(text);
  if (recent.length > 10) recent.shift();

  const matched = findName(text, settings.names);
  emit({ kind: 'heard', id, text, at: Date.now(), matched });
  if (!matched) return;
  if (isNameList(text, settings.names)) {
    log(`(hallucination ignorée) ${text}`);
    emit({ kind: 'verdict', id, intent: 'none', reason: 'énumération de prénoms', ms: 0, action: 'ignored' });
    return;
  }

  let verdict: Verdict;
  try {
    // Raccourci : la phrase n'est QUE le prénom (« Nicolas ? ») → appel certain, pas besoin du LLM.
    verdict = normalize(text) === normalize(matched)
      ? { intent: 'call', reason: 'prénom seul', ms: 0 }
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
    }
  }
  emit({ kind: 'verdict', id, intent: verdict.intent, reason: verdict.reason, ms: verdict.ms, action });
};

// ---------- IPC ----------

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, patch: Partial<Settings>) => {
  settings = { ...settings, ...patch };
  saveSettings();
  if ('armed' in patch) log(patch.armed ? 'ARMÉ' : 'Désarmé');
  return settings;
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
ipcMain.on('audio:pcm', (_e, pcm: ArrayBuffer) => transcriber.append(Buffer.from(pcm)));

// Sur Mac, le son système vient du binaire natif ; le vumètre est envoyé ~10 fois par seconde.
let levelPeak = 0;
let levelAt = 0;
const macAudio = process.platform === 'darwin'
  ? new MacSystemAudio(app.getAppPath(), (pcm) => {
    transcriber.append(pcm);
    levelPeak = Math.max(levelPeak, peakOf(pcm));
    if (Date.now() - levelAt > 100) { emit({ kind: 'level', level: levelPeak }); levelPeak = 0; levelAt = Date.now(); }
  }, log)
  : undefined;
ipcMain.on('log', (_e, s: string) => log(`[ui] ${s}`));

// ---------- Démarrage ----------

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

  createWindow();
  win!.webContents.once('did-finish-load', () => {
    emit({ kind: 'capture', native: !!macAudio });
    if (!apiKey) { emit({ kind: 'status', status: 'nokey' }); return; }
    transcriber.connect();
    macAudio?.start();
  });
});

app.on('window-all-closed', () => { macAudio?.stop(); transcriber.close(); app.quit(); });
