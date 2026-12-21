# ⚡ Ineffa — Bot WhatsApp Conversationnel (Genshin Impact)

Bot WhatsApp conversationnel incarnant fidèlement **Ineffa** (*Genshin Impact* — Nod-Krai, Atelier Clink-Clank Krumkake), propulsé par **Gemini** avec un système de **rotation intelligente de 5 clés API**, mémoire persistante SQLite, adaptation sociale et linguistique avec **esprit critique comparatif**, mémorisation des tâches et rappels programmés, assistance **bureautique**, gestion complète de groupe WhatsApp, calculatrice mathématique et stickers.

---

## ✨ Fonctionnalités

- **Personnalité d'Ineffa (féminine)** : ton calme, méthodique et pragmatique mêlé d'une chaleur protectrice discrète, de références naturelles à *Birgitta*, *Aino*, *Nod-Krai* et aux *krumkakes*, et d'un module d'humour pince-sans-rire.
- **Rotation de 5 clés API Gemini** (`src/gemini/keyRotator.js`) :
  - Distribution **round-robin** équitable entre vos **5 clés** (`GEMINI_API_KEY_1` à `GEMINI_API_KEY_5`).
  - Bascule instantanée sur erreur `429` / quota dépassé avec cooldown automatique (`Retry-After` respecté).
  - Mise en quarantaine des clés invalides (`401`/`403`) et backoff exponentiel sur erreurs réseau/5xx.
  - Diagnostic masqué via `!keys` ou `!status`.
- **Conversation naturelle en groupe & DM** :
  - Répond lorsqu'on la **@mentionne**, qu'on **répond à un de ses messages**, ou qu'on écrit **Ineffa**.
  - **Écoute passive** en groupe (`PASSIVE_LISTEN=true`) pour suivre le contexte de la discussion avant d'être interpellée.
  - **Support multimodal** : analyse d'**images** et de **documents PDF** + lecture de fichiers texte (`.txt`, `.md`, `.csv`, `.json`, etc.).
- **Mémoire persistante, adaptation sociale & esprit comparatif** (`node:sqlite`, zéro compilation native) :
  - Sauvegarde l'historique des conversations dans `data/ineffa.db`.
  - Compression automatique des anciens messages en **résumé long-terme**.
  - Apprentissage en arrière-plan du **contexte du groupe**, des **codes sociaux**, des **faits sur les membres**, d'un **glossaire adaptatif** (argot, nouvelles langues, expressions locales) et de **repères critiques** pour **relativiser** sans perdre sa logique propre.
- **Tâches mémorisées & rappels persistants** (`src/tools/tasks.js`) :
  - Mémorisation en base SQLite par commande (`!task`, `!remind`) **ou** en langage naturel (*« Ineffa, rappelle-moi demain à 9h d'envoyer le devis »*).
  - Rappel à la demande (`!tasks` ou *« fais-moi le point sur mes tâches »*).
  - Planificateur persistant qui envoie automatiquement les rappels à l'échéance (survit aux redémarrages).
- **Assistance bureautique** (`src/tools/office.js`) :
  - Rédaction d'e-mails (`!mail`), comptes-rendus de réunion (`!cr`), résumés (`!resume`), correction (`!corriger`), traduction (`!traduire`), formules Excel/Sheets.
  - Génération et envoi de **fichiers téléchargeables WhatsApp** (`.csv` avec BOM UTF-8 et séparateur `;` compatible Excel français, `.md`, `.txt`) via `!doc` ou en langage naturel.
  - Analyse déterministe de tableaux CSV (lignes, colonnes, sommes, moyennes).
- **Gestion de groupe WhatsApp** (par commandes `!` **et** en langage naturel pour les admins) :
  - Ajouter (`!add`), retirer (`!kick`), promouvoir/rétrograder (`!promote`, `!demote`).
  - Mentionner tout le monde (`!tagall` / `!hidetag`).
  - Fermer / ouvrir le groupe (`!close` / `!open`).
  - Modifier le **nom** (`!setname`), la **description** (`!setdesc`) et la **photo de profil** (`!setpp`).
  - Double vérification stricte : **expéditeur admin/propriétaire** et **Ineffa admin**.
- **Mathématiques & Stickers** :
  - Calculs exacts (`mathjs` — `!calc`, `!deriv` + *function calling* Gemini).
  - Conversion d'images/GIF/vidéos en stickers (`ffmpeg` optionnel + `node-webpmux` — `!sticker`, `!savesticker`).

---

## 🚀 Installation (Termux / Linux)

```bash
# 1. Prérequis système (Termux)
pkg install -y nodejs-lts
# Optionnel (uniquement pour la conversion de stickers) :
pkg install -y ffmpeg

# 2. Aller dans le projet et installer les dépendances
cd ~/ineffa-bot
npm install

# 3. Configurer les 5 clés API Gemini et le bot
cp .env.example .env
nano .env
```

Dans `.env`, renseignez vos **5 clés API Gemini** (`GEMINI_API_KEY_1` à `GEMINI_API_KEY_5`), votre fuseau horaire (`TIMEZONE`, ex. `Africa/Douala` ou `Europe/Paris`), et optionnellement `OWNER_NUMBERS` et `PAIRING_PHONE_NUMBER`.

### Lancer les tests automatiques

```bash
npm test
```

### Démarrer le bot

- **Par code d'appairage 8 caractères (recommandé sur Termux)** :
  ```bash
  npm run start:pairing
  ```
- **Par QR Code** :
  ```bash
  npm run start:qr
  ```

---

## 📋 Commandes principales

| Catégorie | Commande | Description |
| :--- | :--- | :--- |
| Général | `!help` / `!menu` | Manuel complet d'Ineffa |
| Système | `!status` / `!keys` | État du bot et santé des 5 clés Gemini |
| Tâches | `!task <titre> [\| échéance] [\| priorité]` | Mémorise une tâche |
| Rappels | `!remind <délai/date> \| <message>` | Programme un rappel automatique |
| Rappels | `!tasks [all\|done\|mine\|urgent]` | Liste/rappelle les tâches mémorisées |
| Tâches | `!done <id\|mot>` / `!deltask <id>` | Valide ou supprime une tâche |
| Bureautique | `!office` / `!bureautique` | Guide bureautique |
| Bureautique | `!mail <contexte>` / `!cr <notes>` | E-mail pro / compte-rendu structuré |
| Bureautique | `!resume` / `!corriger` / `!traduire` | Synthèse, relecture, traduction |
| Bureautique | `!doc <csv\|md\|txt> <nom> \| <contenu>` | Génère et envoie un fichier |
| Maths | `!calc <expr>` / `!deriv <expr>` | Calcul exact / dérivée symbolique |
| Mémoire | `!memory` / `!learn <terme> = <sens>` | Voir / enrichir la mémoire |
| Mémoire | `!forget` | Efface l'historique récent (admin) |
| Groupe | `!add <num>` / `!kick @user` | Ajouter / retirer un membre (admin) |
| Groupe | `!promote @user` / `!demote @user` | Gérer les droits admin |
| Groupe | `!tagall [msg]` / `!hidetag [msg]` | Mentionner tout le groupe (admin) |
| Groupe | `!close` / `!open` | Fermer / ouvrir le groupe (admin) |
| Groupe | `!setname <nom>` / `!setdesc <texte>` | Modifier nom / description (admin) |
| Groupe | `!setpp` | Modifier la photo de profil (admin) |
| Groupe | `!groupinfo` | Diagnostic du groupe |
| Stickers | `!sticker` / `!savesticker <humeur>` | Création & bibliothèque (optionnel) |

---

## 📁 Structure du projet

```
ineffa-bot/
├── src/
│   ├── index.js              # Connexion Baileys (pairing / QR), rappels & cycle de vie
│   ├── config.js             # Variables d'environnement (5 clés, TZ, bureautique)
│   ├── persona/ineffa.js     # Prompt fidèle d'Ineffa + esprit critique & tâches
│   ├── gemini/
│   │   ├── keyRotator.js     # Rotation 5 clés API, cooldown & failover
│   │   └── client.js         # Client Gemini (function calling + JSON + multimodal)
│   ├── db/memory.js          # SQLite natif (node:sqlite) : chats, profils, glossaire, tâches
│   ├── ai/learner.js         # Apprentissage auto (langues, codes sociaux, repères critiques)
│   ├── tools/
│   │   ├── tasks.js          # Parseur dates FR/ISO & TaskReminderScheduler
│   │   ├── office.js         # Fichiers CSV/MD/TXT (BOM Excel), analyse CSV, lecture docs/PDF
│   │   ├── math.js           # Moteur mathjs
│   │   ├── stickers.js       # Conversion ffmpeg WebP + EXIF + bibliothèque
│   │   ├── groupAdmin.js     # Gestion de groupe (add/kick/tagall/open/close/name/desc/pp)
│   │   └── declarations.js   # Schémas Function Calling Gemini
│   ├── bot/
│   │   ├── triggers.js       # Détection mentions / LID / réponses / nom / documents
│   │   ├── commands.js       # Commandes explicites !...
│   │   └── handler.js        # Orchestrateur principal
│   └── utils/
│       ├── jid.js            # Normalisation JID / LID / numéros
│       └── logger.js         # Logs horodatés
└── tests/                    # Suite de tests unitaires & intégration
```

> **Note de sécurité** : ne partagez jamais votre fichier `.env` ni le dossier `auth_info/`.
