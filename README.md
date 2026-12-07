# Présence (POC)

Répond à ta place quand on dit ton prénom en visio : l'app écoute le son de la réunion, repère l'appel
de ton prénom, vérifie que c'est bien un appel (et pas une simple mention), puis joue un de tes MP3
dans un micro virtuel. Aucune interaction avec Teams : ça marche avec n'importe quelle app de visio.

## Comment ça marche

```
son de la visio ──► transcription FR (OpenAI Realtime) ──► prénom trouvé ? ──► vrai appel ? (LLM)
                                                                                    │
ton vrai micro ──► [muet / ouvert] ──┐                                              ▼
                                     ├──► micro virtuel ──► Teams         lecture d'un MP3 au hasard
                        MP3 ─────────┘
```

- Deux types de réponses, chacun avec ses MP3 :
  - **appel** (« Nicolas ? », « Nicolas, tu es là ? ») → un clip « présence » (« Présent ! ») ;
  - **question** (« Nicolas, t'en penses quoi ? ») → un clip « question » (« Allô ? Je vous capte mal… »). Sans clip de ce type, l'app ne répond pas aux questions.
  - Si on parle juste de toi (« comme disait Nicolas… »), rien n'est joué.
- Dans Teams, choisis le **micro virtuel** comme micro et reste démuté : c'est Présence qui coupe ou ouvre ton vrai micro.
- Au démarrage, l'app est toujours **désarmée** et ton micro **coupé**. Si l'app se ferme, le micro virtuel ne transmet que du silence.


## Mode éco (par défaut)

Le prénom est repéré **sur l'ordinateur** par Vosk (WebAssembly, modèle français de 42 Mo, aucun son envoyé).
Quand Vosk croit entendre le prénom, Présence attend la fin de la phrase (600 ms de silence) et envoie
seulement cet extrait (~3 à 7 s, dont 3 s avant le prénom) à la transcription OpenAI, puis au classifieur.
Vosk est volontairement trop sensible (il entend aussi « Nicole ») : c'est le cloud qui fait le tri.

- Coût : quelques extraits par heure au lieu d'une transcription continue.
- Latence : ~2 s après la fin de la phrase pour « Nicolas ? », ~2,5 s s'il faut le classifieur.
- Décocher « Mode éco » dans Audio repasse en transcription continue (plus rapide d'environ 1 s, plus cher).

Le modèle n'est pas dans git. Pour le récupérer (dev et build) :

```bash
mkdir -p models && cd models && curl -LO https://alphacephei.com/vosk/models/vosk-model-small-fr-0.22.zip && unzip -q vosk-model-small-fr-0.22.zip && tar -czf vosk-fr.tar.gz vosk-model-small-fr-0.22 && rm -rf vosk-model-small-fr-0.22 vosk-model-small-fr-0.22.zip
```

## Installation (Mac)

1. Micro virtuel : `brew install blackhole-2ch` (ou https://existential.audio/blackhole), puis redémarre le Mac.
2. `cp .env.example .env` et mets ta clé OpenAI.
3. `npm install`, puis `npm start`.
4. Réglages Système → Confidentialité et sécurité → **Enregistrement de l'écran et audio système** → ajoute et active **Electron** (`node_modules/electron/dist/Electron.app`), puis relance.
5. Dans Teams : Paramètres → Périphériques → Micro = **BlackHole 2ch**.

Sur Windows : voir [WINDOWS.md](WINDOWS.md) (`.exe` portable, VB-Cable).

## Développement

- `npm start` : compile et lance
- `npm test` : tests de la détection du prénom
- `npm run typecheck`
- Journal : `~/Library/Application Support/Présence/presence.log`

## Structure

- `src/main.ts` : fenêtre, réglages, chaîne transcription → détection → déclenchement
- `src/transcriber.ts` : WebSocket OpenAI Realtime (transcription seule)
- `src/detector.ts` : recherche du prénom (tolère une faute de transcription)
- `src/classifier.ts` : le LLM classe la phrase : appel, question ou rien
- `src/systemAudio.ts` + `native/mac/audiotap.swift` : capture du son système sur Mac (Core Audio process tap, compilé par `npm run build`)
- `renderer/audio.ts` : mixage du micro virtuel (+ capture du son système sur Windows)
- Anti-écho : tout ce qui est entendu pendant une réponse, et 1,5 s après, est ignoré
- `renderer/app.ts` : interface
