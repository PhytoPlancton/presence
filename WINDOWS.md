# Présence sur Windows : installation et test

## Construire le .exe (depuis le Mac)

```bash
npm run dist:win
```

Résultat : `release/Presence-0.1.0-portable.exe`, un seul fichier qui se lance sans installation.

## Sur le PC

1. **Micro virtuel** : installe **VB-Cable** (https://vb-audio.com/Cable), en lançant `VBCABLE_Setup_x64.exe` en administrateur, puis redémarre.
2. Copie `Presence-0.1.0-portable.exe` dans un dossier, par exemple `Documents\Presence`.
3. **Dans le même dossier**, crée un fichier `.env` avec ta clé OpenAI :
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

## Différences avec le Mac

- La capture du son système passe par Chromium (loopback WASAPI) : pas d'autorisation à donner.
- Le journal est dans `%APPDATA%\Presence\presence.log`.

## Ce qu'il faut vérifier au premier test

- [ ] Le vumètre « Son de la visio » bouge quand une vidéo YouTube joue.
- [ ] L'historique affiche les phrases entendues.
- [ ] « Tester en visio » sur un clip : un autre participant l'entend.
- [ ] « Nicolas ? » dit par quelqu'un dans la visio → « Présent » en environ 1 seconde.
- [ ] Aucune boucle : la réponse de l'app apparaît en « écho ignoré » dans le journal, ou pas du tout.
