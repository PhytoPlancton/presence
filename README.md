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

**Noms rares** (« Monniot ») : Vosk ne connaît que les mots de son vocabulaire. Pour un nom absent, Présence
le remplace par des mots connus qui se prononcent pareil (« mon io », « monier »…), listés dans le journal au démarrage.
Le vocabulaire (`models/vosk-fr-words.txt`) est extrait du modèle par `node build.mjs`.
Avec « Nicolas Monniot » dans la liste, « Monniot ? » seul compte aussi comme un appel.

- Coût : quelques extraits par heure au lieu d'une transcription continue.
- Latence : ~2 s après la fin de la phrase pour « Nicolas ? », ~2,5 s s'il faut le classifieur.
- Décocher « Mode éco » dans Audio repasse en transcription continue (plus rapide d'environ 1 s, plus cher).

Le modèle n'est pas dans git. Pour le récupérer (dev et build) :

```bash
mkdir -p models && cd models && curl -LO https://alphacephei.com/vosk/models/vosk-model-small-fr-0.22.zip && unzip -q vosk-model-small-fr-0.22.zip && tar -czf vosk-fr.tar.gz vosk-model-small-fr-0.22 && rm -rf vosk-model-small-fr-0.22 vosk-model-small-fr-0.22.zip
```

## Caméra (vidéo en boucle)

Présence peut aussi jouer ta caméra : une vidéo de toi en boucle, floue comme une mauvaise connexion.
- L'image alterne « très flou / très pixelisé » et « moins flou » toutes les 12 à 35 s.
- Si « Figer l'image » est coché, elle se fige ~3 min (2 min 30 à 3 min 30) toutes les 8 à 18 min, puis repart.
- La carte Caméra indique l'état (« Caméra : flou 7 », « Caméra : figée 2:44 »). La fenêtre caméra n'a pas de cadre : glisse-la pour la déplacer.

Teams n'accepte qu'une vraie caméra : on passe par **OBS** (gratuit, https://obsproject.com) et sa caméra virtuelle.

1. Filme-toi 1 à 2 min, immobile, regard vers l'écran (mp4 ou mov).
2. Dans Présence, carte **Caméra** : glisse la vidéo, puis **Ouvrir la fenêtre caméra**.
3. Dans OBS : **Sources → + → Capture de fenêtre** (Windows : *Capture de fenêtre* ; Mac : *Capture d'écran macOS* → mode Fenêtre) → « Présence — caméra ».
   Clic droit sur la source → **Transformer → Ajuster à l'écran**.
4. Dans OBS, **Démarrer la caméra virtuelle**.
5. Dans Teams : Paramètres → Périphériques → Caméra = **OBS Virtual Camera**.

Ne réduis pas la fenêtre caméra (OBS ne capture plus une fenêtre réduite) : laisse-la derrière les autres.

**Quand on te pose une vraie question** (pas un simple appel), Présence joue ta réponse « je capte mal… »
et la caméra fait pareil : l'image part en qualité catastrophique pendant ~7 s (gros blocs, saccades,
morceaux figés), puis se fige comme une caméra qui a coupé, pendant ~3 min. Bouton « Simuler « je bug » » pour voir le rendu.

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

## Téléphone et synthèse du cours (0.2.6)

- **Messages sur le téléphone** (iMessage / SMS via EDJ-Labs, 1 crédit par message) : quand on t'appelle, quand on te pose une question, ou quand le prof fait l'appel même sans ton nom (« je fais l'appel », « Présent ! »). L'alerte d'appel de la classe est envoyée au plus une fois toutes les 5 minutes. Dans le `.env` :
  ```
  EDJ_API_TOKEN=...
  NOTIFY_TO=+336...
  ```
  (ou dans la carte « Téléphone & synthèse » de l'app).
- **Synthèse du cours** : tant que c'est armé, le son est enregistré (μ-law 16 kHz, environ 1 Mo par minute, sans les silences) dans le dossier de données `cours/`. Quand tu désarmes, si au moins 5 minutes ont été enregistrées, le son est transcrit (gpt-4o-transcribe) puis résumé (`SUMMARY_MODEL`, gpt-4.1 par défaut). La synthèse, avec la transcription complète, est écrite dans `Documents/Présence/` et envoyée par message. Pour 2 h de cours, compter environ 0,50 à 1 $.
