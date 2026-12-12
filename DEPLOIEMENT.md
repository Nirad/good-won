# Good won — déploiement : les trois canaux et le manifeste

## La source de vérité : `deploy-manifest.json`

Depuis le 2026-12-11 (dette D1), la liste des fichiers déployables
vit à un seul endroit : **`deploy-manifest.json`**, à la racine du
repo. Chaque fichier servi y est listé avec ses canaux :

| Canal | Mécanisme | Périmètre |
|---|---|---|
| `vercel` | Push Git sur `main` → Vercel déploie tout le repo (projet `good-one-live`) | Tous les fichiers du manifeste |
| `script` | `deploy_vercel.py` (canal manuel de secours, via le connecteur Vercel) | Sous-ensemble marqué `script`, lu depuis le manifeste (repli sur la liste historique si le manifeste est absent) |
| `pages` | GitHub Pages depuis la branche `gh-pages` (repli rapide), alimenté par le cron de synchro aux 30 min | **Seulement `index.html`, `admin.js`, `phone.js`, `sw.js`, `manifest.webmanifest`, `data.json`** — c'est tout ce que le cron sait pousser |

Le test `test_deploy_parity.py` (classe `ManifestParityTest`) vérifie
à chaque run que le manifeste et le repo coïncident : fichier servi
hors manifeste = échec, fichier du manifeste disparu = échec, canal
`pages` revendiqué hors du périmètre du cron = échec.

## Le canal `script` en détail (réparé le 2026-12-11)

`deploy_vercel.py` choisit tout seul : si le payload inline tient en
un argument CLI, il part comme avant; sinon, le **canal par
fichiers** prend le relais — un `upload_file` par fichier, puis un
`create_deployment` qui référence les uploads par `{file, sha,
size}`. Un seul fichier peut voyager **inliné** dans
l'appel `create_deployment` : celui trop gros pour un upload
(aujourd'hui `index.html` seul). Chaque appel est planifié contre
une cible de **120 Ko** (marge sous la limite dure de ~130 Ko par
argument CLI).

Panne du 2026-12-11, à ne pas revivre : quand `phone.js` a passé
98 Ko, son argument d'upload base64 a dépassé la limite dure; le
plan l'a donc inliné **avec** `index.html` — ~205 Ko d'argument,
canal mort. Réparation : les modules JS dont la forme brute
dépasserait la cible sont **minifiés à l'envoi** (transpileur Bun,
commentaires et espaces seulement — aucune réécriture de syntaxe,
les sources du repo ne changent pas), donc `phone.js` voyage de
nouveau par son propre upload. Et le planificateur **refuse**
(`plan_files_channel` retourne None, déploiement abandonné) plutôt
que d'émettre un appel trop gros : si deux fichiers deviennent un
jour trop gros pour un upload chacun, le canal se déclarera
indisponible au lieu de dégrader la structure déployée.
`test_deploy_parity.py` (classes `ChannelParityTest` et
`FilesChannelPlanTest`) prouve tout ça hors-ligne : parité des
contenus entre canaux, chaque appel ≤ 120 Ko sur les fichiers
actuels, et refus sur fichiers synthétiques trop gros.

## Pourquoi un manifeste (les incidents du 2026-12-11)

Trois canaux, trois listes de fichiers séparées — le même jour :
`admin.js` absent de gh-pages après son extraction (Pages servait un
frontend dont le module Admin ne pouvait pas charger), et
`deploy_vercel.py` local divergent de sa version distante
(34 Ko contre 26 Ko). Le manifeste tue cette classe de dérive : un
seul endroit à mettre à jour, un test qui crie si on oublie.

## Ajouter un nouveau fichier servi — procédure exacte

1. Créer le fichier dans le repo.
2. L'ajouter à `deploy-manifest.json` avec ses canaux et son rôle.
3. Lancer `python3 -m unittest test_deploy_parity` (et les autres
   suites) : tout doit être vert avant de pousser.
4. Pousser sur `main` (un commit regroupé, via le connecteur GitHub).
   Le canal Vercel est couvert automatiquement.
5. **Si le fichier doit aussi vivre sur GitHub Pages** : le cron de
   synchro ne connaît que `index.html`, `admin.js`, `phone.js`,
   `sw.js`, `manifest.webmanifest` et `data.json`.
   Il faut faire mettre le cron à jour — **à demander à
   Jean-Martin**, jamais modifier un cron en passant. Tant que le
   cron n'est pas à jour, NE PAS marquer le fichier `pages` au
   manifeste : le test de parité échouera exprès pour le rappeler.
6. Si le fichier doit partir par le canal de secours
   `deploy_vercel.py`, lui donner aussi le canal `script` : sa liste
   `FILES` suit le manifeste automatiquement, aucun code à toucher.

## Écarts connus (assumés, documentés au manifeste)

- ~~`sw.js` et `manifest.webmanifest` absents de gh-pages~~ :
  **soldé le 2026-12-11** (approbation de Jean-Martin). Le cron de
  synchro les pousse dans le même commit regroupé que le reste du
  frontend — coût quota nul depuis Q1+Q2. Les deux canaux servent
  désormais la même couche PWA.
- Les icônes PWA (`icon-*.png`) sont servies en production par la
  fonction `api/icon.py` (rewrites dans `vercel.json`) : les PNG
  sources vivent au repo mais ne sont pas poussés par le connecteur
  GitHub (binaires).
- `api/data.py` et `api/icon.py` ne partent pas par le canal
  `script` : `deploy_vercel.py` reste un secours pour le cœur
  (frontend + fonction admin), pas une réplique du déploiement Git.

## Hygiène quota (rappel)

Le quota Vercel Hobby est de 100 créations de déploiements / 24 h,
partagé entre tous les canaux. Commits regroupés, **aucun commit
vide**, aucun déploiement par l'API pour « relancer » un push Git :
le déclencheur Git travaille tout seul, il faut juste lui laisser
quelques minutes.

## Discipline de déploiement (T1 + T2, formalisée le 2026-12-11)

Le 2026-12-11, la saturation a été prouvée par les trois portes :
API (402 `api-deployments-young-hobby-team-24h`), file Git (aucun
déploiement créé pour les pushs de 16 h 08 et ~16 h 33, encore
absents 40+ min plus tard) et bouton « Create Deployment » du
dashboard (même erreur). Seuls les **Redeploy** d'un déploiement
existant passent — ils ne créent rien, mais ils reconstruisent le
commit d'origine : un Redeploy ne livre **jamais** de code nouveau.

### T1 — Rituel de sortie de saturation

Les pushs faits pendant la saturation semblent **perdus, pas mis en
file**. Quand le compteur repasse au vert, dans cet ordre :

1. Lire le compteur (voir T2) et confirmer qu'il reste de la place.
2. Vérifier que le HEAD de `main` a un déploiement READY
   (liste des déploiements du projet, `meta.githubCommitSha`).
3. Si oui : rien à faire, la file a fini par passer.
4. Si non : le prochain **vrai** changement regroupé sert de
   déclencheur — on attend un vrai commit, on ne force rien.
5. **Dernier recours seulement** : si aucun vrai changement n'est en
   vue et que le code en attente est urgent, un push vide de relance
   (`--allow-empty`) sur `main`, documenté comme tel dans le message
   de commit (« relance déploiement — rituel T1 »). C'est l'unique
   exception à la règle « aucun commit vide », et elle coûte une
   création : jamais pendant que le compteur est sous la réserve.

### T2 — Budget de créations par source, réserve dure de 25

- Plafond équipe : 100 créations / 24 h (fenêtre glissante).
- Cibles par source : synchro Pages ≤ ~15/jour (à mesurer sur
  7 jours, régime post-Q1+Q2), pushs de code le reste.
- **Réserve dure : 25 créations toujours intactes** pour les
  correctifs urgents. Compteur < 25 restant → seuls les correctifs
  shipent, les phases attendent.
- Le compteur se lit **avant** chaque train de pushs, jamais après
  le 402. Lecture : API Vercel (helper `custom.vercel`,
  `GET /v6/deployments?teamId=…&limit=100`), compter les créations
  des dernières 24 h; le solde estimé = 100 − ce compte.
- L'état du compteur vit dans
  `~/workspace/goals/good-one-live-a/hidden_files/deploy-budget-state.json`
  (dernière lecture, par source, réserve) : le mettre à jour à
  chaque lecture faite dans le cadre d'un train de pushs.

## Chien de garde fraîcheur (R1, en place depuis le 2026-12-11)

Le job aux 2 minutes est le point de défaillance unique de la
chaîne de photos (photo Muse, synchro dev, keep-warm, alerte A2).
Le cron indépendant **`good-won-photo-watchdog`** (aux 5 minutes,
même canal d'alerte que A2) le surveille de l'extérieur : il lit
seulement le `measuredAt` de `data.json` dans le repo. Photo plus
vieille que 10 minutes → **un** message d'alerte; retour à la
fraîcheur → **un** message de retour avec la durée du trou; jamais
de spam (patron A2, état dans
`~/workspace/goals/good-one-live-a/hidden_files/photo-watchdog-state.json`).
Il ne répare rien et ne partage ni le cron ni la chaîne d'appels
du job surveillé.

### Règle de décision Pro (T4, écrite à froid — pas une recommandation)

Jean-Martin a refusé le Pro (20 $ USD/mois) deux fois; la décision
lui appartient. Le Pro devient mathématiquement défendable si l'un
de ces seuils **mesurés** est atteint : (a) ≥ 2 journées de
livraison bloquée par quota dans un mois malgré T2 respecté;
(b) créations soutenues > 80/jour sur 7 jours après discipline;
(c) une livraison urgente (sécurité) bloquée par le mur. En deçà,
Hobby + discipline suffit (régime courant visé : 25-55/jour).
