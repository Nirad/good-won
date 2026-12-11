# Good won — déploiement : les trois canaux et le manifeste

## La source de vérité : `deploy-manifest.json`

Depuis le 2026-12-11 (dette D1), la liste des fichiers déployables
vit à un seul endroit : **`deploy-manifest.json`**, à la racine du
repo. Chaque fichier servi y est listé avec ses canaux :

| Canal | Mécanisme | Périmètre |
|---|---|---|
| `vercel` | Push Git sur `main` → Vercel déploie tout le repo (projet `good-one-live`) | Tous les fichiers du manifeste |
| `script` | `deploy_vercel.py` (canal manuel de secours, via le connecteur Vercel) | Sous-ensemble marqué `script`, lu depuis le manifeste (repli sur la liste historique si le manifeste est absent) |
| `pages` | GitHub Pages depuis la branche `gh-pages` (repli rapide), alimenté par le cron de synchro aux 30 min | **Seulement `index.html`, `admin.js`, `phone.js`, `data.json`** — c'est tout ce que le cron sait pousser |

Le test `test_deploy_parity.py` (classe `ManifestParityTest`) vérifie
à chaque run que le manifeste et le repo coïncident : fichier servi
hors manifeste = échec, fichier du manifeste disparu = échec, canal
`pages` revendiqué hors du périmètre du cron = échec.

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
   synchro ne connaît que `index.html`, `admin.js`, `phone.js` et `data.json`.
   Il faut faire mettre le cron à jour — **à demander à
   Jean-Martin**, jamais modifier un cron en passant. Tant que le
   cron n'est pas à jour, NE PAS marquer le fichier `pages` au
   manifeste : le test de parité échouera exprès pour le rappeler.
6. Si le fichier doit partir par le canal de secours
   `deploy_vercel.py`, lui donner aussi le canal `script` : sa liste
   `FILES` suit le manifeste automatiquement, aucun code à toucher.

## Écarts connus (assumés, documentés au manifeste)

- `sw.js` et `manifest.webmanifest` sont servis par Vercel mais
  **absents de gh-pages** : le repli Pages fonctionne sans la couche
  PWA (pas de service worker, pas d'installation), le frontend et les
  données y sont complets.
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
