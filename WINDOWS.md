# Présence sur Windows : installation et test

## Construire le .exe (depuis le Mac)

```bash
npm run dist:win
```

Résultat : `release/Presence-0.2.5-portable.exe` (~150 Mo, modèle de détection locale inclus), un seul fichier qui se lance sans installation.
Il faut d'abord `models/vosk-fr.tar.gz` (voir le README, « Mode éco »).

## Sur le PC

1. **Micro virtuel** : installe **VB-Cable** (https://vb-audio.com/Cable), en lançant `VBCABLE_Setup_x64.exe` en administrateur, puis redémarre.
2. Copie `Presence-0.2.5-portable.exe` dans un dossier, par exemple `Documents\Presence`.
3. **Dans le même dossier**, crée un fichier `.env` avec ta clé OpenAI (Bloc-notes → Enregistrer sous → nom `".env"` **avec les guillemets**, sinon Windows ajoute `.txt`) :
   ```
   OPENAI_API_KEY=sk-...
   ```
   (POC uniquement : en produit, la clé sera côté serveur.)
4. Lance le `.exe`. Windows SmartScreen affichera « Windows a protégé votre ordinateur », car l'app n'est pas signée : clique sur **Informations complémentaires → Exécuter quand même**.
5. Dans Présence :
   - **Micro virtuel** : `CABLE Input (VB-Audio Virtual Cable)`, normalement choisi automatiquement ;
   - **Ton vrai micro** : ton micro habituel ;
   - ajoute ton prénom et glisse tes MP3 dans les deux zones.
6. Dans Teams, Meet ou Zoom : micro = **CABLE Output (VB-Audio Virtual Cable)**, micro **activé**.

7. **Caméra** (optionnel) : installe OBS (https://obsproject.com), puis suis la section « Caméra » du README :
   vidéo dans la carte Caméra → « Ouvrir la fenêtre caméra » → OBS *Capture de fenêtre* sur « Présence — caméra »
   → « Démarrer la caméra virtuelle » → dans Teams, caméra = **OBS Virtual Camera**.

## Différences avec le Mac

- La capture du son système passe par Chromium (loopback WASAPI) : pas d'autorisation à donner.
- Le journal est dans `%APPDATA%\Présence\presence.log` (avec l'accent). Pour en voir la fin dans PowerShell :
  ```powershell
  Get-Content "$env:APPDATA\Pr*sence\presence.log" -Tail 40 -Encoding UTF8
  ```
- En **Bureau à distance (RDP)**, Windows peut masquer les appareils audio du PC : régler « Lecture audio » sur « l'ordinateur distant »
  et ne pas rediriger le micro, puis se reconnecter. Chrome Remote Desktop, AnyDesk ou Parsec ne posent pas ce problème.

## Pièges vus en test réel

- **Sortie son par défaut de Windows** : elle doit être tes haut-parleurs ou ton casque (ex. Realtek), **jamais CABLE Input**.
  Présence écoute la sortie par défaut ; si c'est le câble, il n'entend pas la réunion et les autres s'entendent en écho.
  Après avoir changé la sortie par défaut, recharge Présence (menu View → Reload).
- **Caméra introuvable dans Chrome / Teams** après avoir installé OBS : ferme complètement le navigateur (ou Teams) et rouvre-le,
  avec la caméra virtuelle déjà démarrée dans OBS.
- **Dans OBS** : Capture de fenêtre → « [Presence.exe]: Présence — caméra », méthode **Moderne (WGC)**, curseur décoché,
  puis clic droit → Transformer → Étirer à l'écran (Ctrl+S).

## Ce qu'il faut vérifier au premier test

- [ ] Le vumètre « Son de la visio » bouge quand une vidéo YouTube joue.
- [ ] L'historique affiche les phrases entendues.
- [ ] « Tester en visio » sur un clip : un autre participant l'entend.
- [ ] « Nicolas ? » dit par quelqu'un dans la visio → « Présent » en environ 1 seconde.
- [ ] Le journal affiche « Détection locale prête » puis, quand on dit le prénom, « Éco : … envoi de X s au cloud ».
- [ ] Aucune boucle : la réponse de l'app apparaît en « écho ignoré » dans le journal, ou pas du tout.
