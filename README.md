# ModSight

Outil de modération personnel pour **un seul serveur Discord** : préparation de sanctions, liste de surveillance et capture de preuves.

ModSight ne fait **aucune action à ta place**. Il n'envoie aucun message, ne sanctionne personne et n'appelle pas l'API de Discord. Il lit ce que ton client reçoit déjà, l'affiche, le garde en local, le copie dans le presse-papier ou l'insère dans la barre de message. C'est toujours toi qui appuies sur Entrée.

Toutes les données (surveillés, preuves, pièces jointes, historique) restent sur ton ordinateur, dans le stockage local de Vencord. Seule exception : le [journal par webhook](#journal-vers-un-salon-webhook), désactivé par défaut.

## Installation

ModSight est un *userplugin* : il faut Vencord compilé depuis ses sources (dépôt `Vendicated/Vencord`, avec git, Node.js et pnpm), puis injecté dans Discord.

### Windows

1. Clone ModSight directement dans le dossier des userplugins de Vencord (PowerShell, dans le dossier Vencord) :
   ```powershell
   git clone https://github.com/Delta-001/ModSight src\userplugins\modSight
   ```
2. Compile Vencord :
   ```powershell
   pnpm build
   ```
3. Si Vencord n'est pas encore injecté dans Discord : `pnpm inject`, puis choisis ton installation de Discord.
4. Quitte complètement Discord (clic droit sur l'icône près de l'horloge → Quitter), puis rouvre-le.
5. Active **ModSight** dans Réglages Discord → Vencord → Plugins.

Mise à jour : voir [Mise à jour](#mise-à-jour), ou à la main :
```powershell
git -C src\userplugins\modSight pull
pnpm build
```
Puis Ctrl+R dans Discord, ou un redémarrage complet si `native.ts` a changé.

### Mac

Même principe : `git clone https://github.com/Delta-001/ModSight src/userplugins/modSight` dans le dossier Vencord, puis `pnpm build`.

Pour garder le code ailleurs (par exemple `~/Developer/ModSight`), fais un lien depuis Vencord :
```bash
ln -s ~/Developer/ModSight ~/Developer/Vencord/src/userplugins/modSight
```
Le compilateur suit alors le lien jusqu'au vrai dossier et n'y trouve plus les raccourcis `@api/…` de Vencord. Ajoute donc dans `~/Developer/ModSight` :
- un `tsconfig.json` :
  ```json
  {
      "extends": "../Vencord/tsconfig.json",
      "compilerOptions": { "rootDir": ".." },
      "include": ["**/*", "../Vencord/src/globals.d.ts", "../Vencord/src/modules.d.ts", "../Vencord/src/nativeModules.d.ts"]
  }
  ```
- un lien vers les modules de Vencord : `ln -s ../Vencord/node_modules ~/Developer/ModSight/node_modules`

Ces deux éléments ne sont pas dans le dépôt : ils casseraient le build quand ModSight est cloné directement dans Vencord.

Après une mise à jour : `pnpm build` dans Vencord, puis Cmd+R dans Discord, ou Cmd+Q et réouverture si `native.ts` a changé.

## Mise à jour

Panneau → Réglages → **Vérifier les mises à jour** (le même bouton est dans Réglages Discord → Vencord → Plugins → ModSight). ModSight affiche les nouveautés publiées sur GitHub. **Mettre à jour** fait alors un `git pull` dans le dossier du plugin, puis recompile Vencord. Ensuite, un bouton recharge Discord, ou le redémarre si la partie native du plugin a changé.

GitHub n'est contacté que quand tu cliques. Il faut `git` et Node.js accessibles par Discord, et un plugin installé avec `git clone`. Si tu as modifié des fichiers suivis par git dans le dossier du plugin, le `git pull` peut échouer : l'erreur s'affiche alors sous le bouton.

## Configuration en 3 étapes

1. **Serveur** : clic droit sur l'icône du serveur → « ModSight : serveur de modération ».
2. **Salon de sanction** : clic droit sur le salon où tu tapes les commandes du bot → « ModSight : salon de sanction ».
3. **Commandes** : ouvre le panneau (bouton 👁 dans la barre de message ou `/modsight`), onglet **Réglages**. Règle la commande de chaque action (Note, Warn, Mute, Forclos, Ban), puis importe ou adapte les motifs.

Tant qu'aucun serveur n'est configuré, le plugin ne fait rien et le panneau explique ces étapes.

## Utilisation

| Où | Action |
| --- | --- |
| Clic droit sur un membre | « Préparer une sanction », « Surveiller » ou « Ne plus surveiller » |
| Clic droit sur un message | « Préparer une sanction », « Capturer comme preuve » |
| Barre de message, `/modsight` | Ouvre le panneau : Surveillés, En vocal, Preuves, Sanctions, Réglages |

Dans la fenêtre de sanction :
- **Insérer dans #salon** ouvre le salon de sanction et y écrit la commande, sans l'envoyer.
- **Copier la commande** et **Copier le rapport** copient le texte dans le presse-papier.
- **📸 Capturer automatiquement les preuves** : au premier « Insérer » ou « Copier », ModSight capture le message d'origine avec son contexte (ou, sans message d'origine, le dernier message du membre dans le salon ouvert). La preuve est cochée, rattachée à la sanction et envoyée au salon des preuves s'il est configuré. La case est cochée d'office pour les motifs réglés ainsi.
- Chaque ouverture de la fenêtre crée une seule entrée « en attente » dans l'historique. Passe-la en « Validée » ou « Refusée » dans l'onglet Sanctions. La récidive ne compte que les sanctions validées.

## Actions et motifs à paliers

- Une **action** est un type de sanction du bot : Note, Warn, Mute, Forclos, Ban. Sa commande (texte ou slash) se règle une seule fois.
- Un **motif** suit le guide de sanction. Il contient des **paliers** (1re fois, 2e fois…), chacun avec une action, une durée et une consigne facultative. Il peut aussi avoir une règle de **récidive** : une action, et un nombre de jours ajoutés à chaque nouvelle fois.
- Dans la fenêtre de sanction, ModSight propose le palier ★ d'après le nombre de sanctions **validées** pour ce motif et ce membre. Tu peux choisir un autre palier, ou changer la durée.
- Un palier « Consigne seule » n'a pas de commande. Il affiche la consigne, et « Copier le rapport » garde une trace.

### Importer des motifs

Un fichier de motifs se charge par panneau → Réglages → Sauvegarde → **Importer un JSON**. S'il ne contient que des motifs, il remplace uniquement les motifs ; les actions, les réglages et les données ne changent pas. Format :

```json
{
    "modsight": 1,
    "config": {
        "categories": [
            {
                "id": "spam", "name": "Spam", "emoji": "🔁", "color": "#f0b232", "reason": "Spam",
                "hint": "Consigne affichée au modérateur (facultatif)",
                "steps": [{ "action": "warn" }, { "action": "mute", "duration": "1h" }, { "action": "mute", "duration": "3j" }],
                "repeat": { "action": "mute", "addDays": 3 },
                "autoCapture": true
            }
        ]
    }
}
```

`autoCapture` (facultatif) coche d'office la capture automatique des preuves. `action` reprend l'ID d'une action (`note`, `warn`, `mute`, `forclos`, `ban` par défaut). Une chaîne vide en fait une consigne sans commande, avec un champ `note`. Les durées s'écrivent comme les attend le bot, par exemple `1h` ou `3j` pour DraftBot.

## Commandes slash (DraftBot…)

Chaque action peut utiliser soit une commande texte (bot à préfixe, comme `+ban`), soit une commande slash.

Réglage, une fois par action :
1. Dans un salon du serveur, tape « / » dans la barre de message. Discord charge alors les commandes des bots ; ModSight ne fait aucun appel de son côté.
2. Panneau → Réglages → Actions du bot → ouvre l'action → « Commande slash », puis cherche la commande (par exemple `ban`) et choisis celle de DraftBot.
3. Pour chaque option, indique un modèle de valeur (`{id}`, `{raison}`, `{durée}`…) ou choisis une valeur dans la liste. ModSight propose des valeurs d'office pour le membre, la raison et la durée.

Utilisation : dans la fenêtre de sanction, **Insérer dans #salon** ouvre le salon de sanction et colle `/ban` dans la barre de message, avec les champs remplis. Rien n'est envoyé : vérifie, puis appuie sur Entrée.

La barre de message du salon doit être **vide**. Sinon, ModSight ne colle rien et te prévient. La commande est aussi copiée dans le presse-papier : si le collage automatique échoue, vide la barre et colle (Ctrl+V, ou Cmd+V sur Mac).

Si la barre n'est pas vide, ou si Discord n'a pas les commandes en mémoire, le collage donne seulement le texte de la commande.

## Journal vers un salon (webhook)

ModSight peut recopier les évènements des membres surveillés dans des salons de ton choix, sur n'importe quel serveur, comme un journal de sécurité :
- les messages des surveillés, avec le lien du message et les pièces jointes ;
- leurs messages supprimés ;
- le vocal : arrivée, changement de salon, départ ;
- les changements de pseudo, arrivées et départs du serveur ;
- les ajouts et retraits de la liste de surveillance ;
- les sanctions validées ou refusées, avec le modérateur ;
- les preuves capturées, pour les sauvegarder.

Chaque type d'évènement peut aller dans son propre salon (par exemple un salon pour le vocal, un pour les messages, un pour les preuves). Sinon, il va dans le salon par défaut.

Réglage :
1. Dans chaque salon voulu : Modifier le salon → Intégrations → Webhooks → Nouveau webhook → Copier l'URL du webhook.
2. Panneau → Réglages → Journal vers un salon : colle l'URL du salon par défaut, et celle d'un salon dédié pour les types que tu veux séparer (« changer de salon »). « Tester » envoie un message d'essai.
3. Active ou coupe chaque type d'évènement.

### Un fil par membre

Coche « 🧵 Un fil par membre surveillé » sous l'URL d'un salon pour que chaque surveillé ait son propre fil dans ce salon : messages, vocal, preuves, sanctions… tout son historique au même endroit. Le salon doit être un **salon forum** : Discord ne laisse un webhook créer des fils que dans un forum.

- Le fil s'appelle « Pseudo · ID » et se crée au premier évènement du membre. ModSight retient en local quel fil correspond à quel membre.
- Si le fil est supprimé, archivé ou verrouillé, un nouveau fil est créé au prochain évènement.
- Un changement de pseudo ne renomme pas le fil (un webhook n'en a pas le droit) : l'ID du titre reste fiable.
- Changer l'URL du webhook fait repartir de nouveaux fils.

### Salon des preuves

Chaque preuve envoyée contient :
- l'**ID du membre** en texte : chercher l'ID dans le salon retrouve toutes ses preuves ;
- le message visé, le salon et le lien ;
- la transcription complète avec le contexte, dans un fichier `.txt` ;
- les pièces jointes stockées, dans la limite de 10 Mo par envoi (les autres restent sous forme de lien).

Une preuve part au moment de sa capture (clic droit → « Capturer comme preuve »), quand un surveillé supprime un message, lors d'une capture automatique de sanction, ou avec « Envoyer au salon » dans l'onglet Preuves (même si l'envoi automatique des preuves est coupé).

### Sécurité

C'est le webhook qui écrit dans le salon, pas ton compte : ce n'est pas un selfbot. Les mentions contenues dans les messages recopiés ne notifient personne. Les envois sont regroupés et espacés pour respecter les limites de Discord, salon par salon. Si Discord est fermé ou rechargé, les évènements pas encore envoyés sont perdus.

Garde les URL des webhooks secrètes : toute personne qui en a une peut écrire dans le salon. Elles ne sont pas incluses dans l'export JSON.

## App ModSight Desktop (overlay)

[ModSight Desktop](https://github.com/Delta-001/ModSight-Desktop) est une petite app (Mac et Windows) qui reste au premier plan sous forme de pastille. Glisse un message, un avatar ou un membre de la liste depuis Discord sur la pastille : elle s'ouvre avec la fiche du membre, la préparation de sanction, son historique et ses preuves.

Pour la relier à Discord : Réglages Discord → Vencord → Plugins → ModSight → **Pont local pour l'app ModSight Desktop**. Ce pont :
- n'écoute que sur `127.0.0.1` (jamais sur le réseau), avec un jeton aléatoire écrit dans le dossier de données de l'utilisateur (`ModSight/bridge.json`), relu par l'app ;
- refuse toute requête venant d'une page web ;
- ne fait aucun appel à l'API Discord : il lit ce que Discord a déjà en mémoire et les données ModSight. « Insérer » colle la commande dans #sanction comme la fenêtre de sanction, et c'est toujours toi qui appuies sur Entrée ;
- est désactivé par défaut : rien n'écoute tant que l'option est coupée.

Le bouton **💬 Messages** de l'app ouvre la Mod View de Discord sur l'historique des messages du membre (il faut les droits de modération sur le serveur).

## Variables des modèles

Elles sont utilisables dans les commandes des actions et dans le modèle de rapport.

| Variable | Contenu |
| --- | --- |
| `{id}` | ID du membre |
| `{mention}` | Mention du membre (`<@id>`) |
| `{pseudo}` | Pseudo sur le serveur |
| `{durée}` | Durée du palier, ou celle saisie à la main |
| `{raison}` | Raison |
| `{preuves}` | Liens du message d'origine et des preuves cochées |
| `{message}` | Lien du message d'origine |
| `{salon}` | Salon du message d'origine (`<#id>`) |
| `{catégorie}` | Nom du motif |
| `{action}` | Action du palier (Warn, Mute…) |
| `{niveau}` | Numéro de l'infraction pour ce motif (1, 2, 3…) |
| `{commande}` | Commande finale (dans le rapport uniquement) |
| `{récidive}` | Nombre de sanctions validées avant celle-ci, tous motifs confondus |
| `{date}` | Date du jour |

Une variable vide est retirée et les espaces en double sont nettoyés. Exemple : `+mute {id} {durée} {raison}` sans durée donne `+mute 123 Spam`.

## Limites connues

- **Commandes slash** : « Insérer » remplace le contenu de ton presse-papier par la commande. Les options à autocomplétion sont ignorées par Discord au collage : remplis-les à la main. Ce collage pré-rempli repose sur un comportement interne de Discord, qu'une mise à jour pourrait changer.
- **Pièces jointes** : elles sont téléchargées au moment de la capture, depuis `cdn.discordapp.com` et `media.discordapp.net` uniquement, dans la limite de taille fixée dans les réglages. Au-delà, ou si le téléchargement échoue, seul le lien est gardé, et il finit par expirer. Pour un message supprimé enregistré automatiquement, le téléchargement a lieu après la suppression et peut échouer.
- **Évènements de membres** : sur un gros serveur, Discord n'envoie pas toujours au client les changements de pseudo, les arrivées et les départs. Ces notifications peuvent donc manquer.
- **Messages supprimés** : seuls les 200 derniers messages des membres surveillés sont gardés en mémoire, jusqu'au redémarrage de Discord.
- **Export** : le fichier JSON contient les pièces jointes en base64 et peut être volumineux. L'import remplace toutes les données actuelles, après une confirmation.
