# Good won — tableau de bord VoIP.ms

Dashboard VoIP.ms self-hostable : frontend statique, snapshot live
construit côté serveur, vraie admin du compte, logs détaillés.
Local : **Python 3 stdlib seulement**, aucune dépendance.
Hébergements prévus : local/Docker, Vercel (`api/admin.py`),
Cloudflare Workers (`cloudflare/`, voir son README).

## Contenu

| Fichier | Rôle |
|---|---|
| `index.html` | Frontend complet (bleu nuit, 6 onglets Aperçu / Appels / Numéros / Historique / Santé / Admin). Lit d'abord `GET /api/admin?action=snapshot`, repli `data.json`. Aucune donnée personnelle embarquée. |
| `autorun.py` | **Phase 2 autorun** : boucle aux 2 min, appelle l'API VoIP.ms (enregistrement, solde, DID, CDR du jour), écrit `data.json`. |
| `server.py` | Serveur local simple (`http.server`) qui sert le dashboard + `data.json` sans cache. |
| `run.sh` | Lance autorun + serveur ensemble (desktop / Termux). |
| `data.example.json` | Exemple du format de `data.json` (données fictives). |
| `.env.example` | Variables d'environnement à définir (placeholders seulement). |
| `test_autorun.py` | Tests hors-ligne du calcul CDR. |
| `build_snapshot_payload.py` | Construit le payload `importsnapshot` (Good one) depuis les réponses API brutes, types garantis du premier coup. |
| `test_build_snapshot_payload.py` | Tests hors-ligne du payload (cas tordus : disposition `0`, durées en string, champs manquants). |
| `test_deploy_parity.py` | Garde-fou : le canal par fichiers de `deploy_vercel.py` doit déployer exactement la même structure que le canal inline (même liste de fichiers, même `vercel.json`, fonction `api/admin.py` routée à l'identique, aucun split `app.css`/`app.js`). |
| `Dockerfile` / `Procfile` | Démarrage prêt pour un hébergeur public (Docker ou plateforme type Render/Railway/Fly). |
| `api/admin.py` | Fonction serveur Vercel : snapshot live public assaini (CORS `*`, cache 60 s) + vraie admin POST protégée par `ADMIN_PASSWORD`. Identifiants en variables d'environnement seulement. |
| `api/autorun.py`, `api/data.py` | Variantes serveur du polling / des données. |
| `deploy_vercel.py` | Déploiement Vercel via le connecteur Muse (minification à l'envoi, sources intactes). Spécifique à cet environnement. |
| `sync_dev_data.py` | Synchronise un snapshot JSON vers `data.json` local. |
| `cloudflare/` | Portage Cloudflare Workers (`src/index.js`, frontend dans `public/`, tests Node). Voir `cloudflare/README.md`. |
| `test_*.py`, `cloudflare/test/` | Tests hors-ligne Python et Worker (fixtures fictives `555` / `example.invalid`). |

## Nouveautés du dashboard

- **Appels** : recherche texte + filtres statut/direction dans le journal,
  avec compteur, minutes et coût des appels affichés, bouton de
  réinitialisation et **export CSV des appels affichés** (le masquage
  des numéros est respecté dans le fichier si activé).
- **Numéros** : stats par numéro (appels, répondus, minutes, coût)
  calculées sur le journal affiché — les appels non rattachés à un DID
  sont regroupés sous « Autre / non rattaché », rien n'est inventé.
  Le détail d'un numéro montre aussi son activité au journal.
- **Aperçu** : badge de fraîcheur en direct (heure de mesure + âge en
  secondes/minutes, mis à jour chaque seconde ; il passe en ambre quand
  la photo dépasse le seuil d'âge). Jamais « live » sans l'heure.
- **Aperçu** : prévision simple du solde (jours restants au rythme du
  coût déjà accumulé aujourd'hui, hors frais mensuels des numéros ;
  pas calculable si le coût du jour est à 0 $).

## ⚠ Sécurité — lis ça avant tout

- Le **mot de passe API VoIP.ms donne un accès large au compte** (pas juste la lecture).
  Il vit **uniquement dans les variables d'environnement** de ta machine.
  Jamais dans le code, jamais dans `index.html`, jamais commité dans git.
- Active l'API dans le portail VoIP.ms et **restreins les IP autorisées**
  (ton IP publique, ou un range temporaire que tu retires après).
- `data.json` contient tes numéros, ton solde et tes logs d'appels.
  Le serveur écoute par défaut sur `127.0.0.1` (cette machine seulement).
  Si tu l'exposes sur ton réseau (`--host 0.0.0.0`), n'importe qui sur le
  réseau peut voir ces données. En host public, **quiconque a le lien voit
  numéros, solde et logs** : ne le fais que si c'est voulu.
- `.gitignore` exclut déjà `.env` et `data.json`. Vérifie avant tout `git push`.

## Configuration

Crée un mot de passe API dans le portail VoIP.ms (API → mot de passe API,
activer, IP autorisées), puis définis :

```sh
export VOIPMS_API_USERNAME="ton-courriel@exemple.com"
export VOIPMS_API_PASSWORD="ton-mot-de-passe-api"
export VOIPMS_SIP_ACCOUNT="123456"        # ton compte SIP principal
export VOIPMS_POLL_SECONDS="120"          # optionnel, défaut 120
```

## Desktop (Linux / macOS / Windows)

```sh
cd voipms-dashboard-repo
# définis les variables ci-dessus, puis :
./run.sh
# ouvre http://127.0.0.1:8080/
```

Ou séparément :

```sh
python3 autorun.py            # boucle phase 2 (Ctrl+C pour arrêter)
python3 autorun.py --once     # une seule mesure
python3 server.py             # http://127.0.0.1:8080/
python3 server.py --port 9000 # autre port
```

Sans identifiants, `autorun.py --once` écrit un `data.json` avec
`status: not_configured` et sort proprement (aucun appel réseau) —
le dashboard affiche alors un avertissement clair.

## Android / Termux

1. Installe Termux (F-Droid recommandé), puis :
   ```sh
   pkg update && pkg install python git
   ```
2. Récupère le repo (zip décompressé ou `git clone`), puis :
   ```sh
   cd voipms-dashboard-repo
   export VOIPMS_API_USERNAME="ton-courriel@exemple.com"
   export VOIPMS_API_PASSWORD="ton-mot-de-passe-api"
   export VOIPMS_SIP_ACCOUNT="123456"
   ./run.sh
   ```
3. Ouvre `http://127.0.0.1:8080/` dans le navigateur du cell.
4. Pour que ça roule écran éteint : `termux-wake-lock` (paquet `termux-api`)
   et mets Termux en batterie « sans restriction » dans Android.
   Sans ça, Android peut tuer la boucle — le dashboard montrera
   simplement une mesure plus vieille, rien ne casse.

> Astuce : mets les `export` dans `~/.bashrc` de Termux pour ne pas les
> retaper. C'est ton cell, ton fichier — ne partage pas ce fichier.

## Host public live (Docker / plateforme)

Le paquet est prêt à déployer tel quel. Sur l'hébergeur, définis seulement
ces variables d'environnement (jamais dans le code) :

```sh
VOIPMS_API_USERNAME=ton-courriel@exemple.com
VOIPMS_API_PASSWORD=ton-mot-de-passe-api
VOIPMS_SIP_ACCOUNT=123456
VOIPMS_POLL_SECONDS=120
HOST=0.0.0.0
# PORT est fourni par la plupart des plateformes; défaut local : 8080
```

- Docker : `docker build -t voipms-dashboard .` puis
  `docker run --env-file .env -p 8080:8080 voipms-dashboard`
  (ton `.env` local, jamais commité).
- Plateforme sans Docker : commande de démarrage `./run.sh`
  (le `Procfile` la déclare déjà), avec `HOST=0.0.0.0`.
- Santé : `GET /health` répond `{"ok": true, ...}`.
- **IP autorisées VoIP.ms** : l'API refuse les IP non autorisées. Ajoute
  l'IP de sortie de ton hébergeur dans le portail VoIP.ms, sinon
  `autorun.py` gardera la dernière bonne mesure et le dashboard vieillira.
- Le dashboard se rafraîchit aux 2 min côté serveur, et la page relit
  `data.json` aux 30 s. C'est du live par snapshots, pas un flux continu.

## Comment ça marche

```
VoIP.ms API ──(autorun.py, aux 2 min)──> data.json ──(server.py)──> index.html (relit aux 30 s)
```

Pas un flux en direct : ça avance photo par photo, comme la version hébergée.
Le mot de passe API ne quitte jamais ta machine.

## Cache edge de `/api/snapshot` (A3 — vérifié le 2026-12-11)

La fonction pose `Cache-Control: public, s-maxage=30,
stale-while-revalidate=120` sur le snapshot public (et `vercel.json`
déclare le même en-tête pour la route réécrite). **Vercel consomme
`s-maxage` et `stale-while-revalidate` à l'interne et réécrit
l'en-tête visible par le client en `Cache-Control: public` tout
court** : juger le cache sur l'en-tête affiché mène à un faux
diagnostic d'échec. La preuve que l'edge absorbe bien les snapshots :
`X-Vercel-Cache: HIT`/`STALE` et `Age` croissant observés en prod sur
plusieurs PoP (iad1, sfo1, cle1), avec revalidation en arrière-plan.
C'est le comportement normal de la plateforme, pas un levier manquant
côté code.

## Persistance serveur — historique et Admin « Tableau »

Deux pouvoirs ajoutés le 2026-12-11 :

- **Historique dans le snapshot live** : `api/admin.py` lit l'historique
  complet depuis le `data.json` servi par GitHub Pages (le magasin
  persistant, alimenté aux 2 minutes) et l'inclut dans la réponse
  `?action=snapshot` (cache 120 s). Le frontend n'a plus besoin de
  fusionner la source GitHub lui-même. Variable optionnelle :
  `GOODWON_HISTORY_URL` pour changer la source.
- **Admin « Tableau » partagé entre appareils** : les actions
  `tableau_get` / `tableau_set` de `api/admin.py` (protégées par le mot
  de passe admin) lisent/écrivent `good-won/tableau.json` dans un
  **Vercel Blob** store : masquage, seuils, notes par numéro, journal
  d'audit, intervalle de rafraîchissement. Le haché du NIP n'est jamais
  synchronisé. **Activation (un seul geste, dans Vercel)** : projet
  `good-one-live` → onglet **Storage** → **Create** → **Blob** → créer
  le store et le **lier au projet** (Production) → redéployer. Vercel
  injecte alors `BLOB_READ_WRITE_TOKEN` tout seul. Sans ce token,
  l'endpoint répond `503 storage_not_configured` et le tableau garde
  son comportement local actuel (localStorage), sans erreur affichée.

## Admin VoIP.ms — `getSubAccounts` et `no_account`

L'action `status` de `api/admin.py` appelle `getSubAccounts` **sans
paramètre** : c'est la forme documentée pour récupérer tous les
sous-comptes (le paramètre optionnel `account` ne sert qu'à en cibler un
précis). Ce n'est donc pas un bug d'appel. Quand le compte n'a que le
compte SIP principal et aucun sous-compte, VoIP.ms répond
`status: "no_account"` au lieu de `success` + liste vide — observé en
production pendant que `getBalance`, `getDIDsInfo` et
`getRegistrationStatus` réussissaient avec les mêmes identifiants et la
même IP autorisée, ce qui exclut un problème d'auth/allowlist.
`api/admin.py` normalise ce seul cas en état vide propre
(`ok: true, empty: true, subaccounts: []`) et le front affiche
« Aucun sous-compte (compte principal seulement) — état normal, pas une
erreur ». Tout autre statut (ex. `ip_not_enabled`) reste une erreur.
Note : la référence API complète de VoIP.ms est derrière le portail
client; le code `no_account` lui-même n'est pas dans la doc publique —
la cause ci-dessus est établie par l'appel documenté + l'observation
en production, pas par une page publique citant ce code.

## Payload `importsnapshot`

Ne recopie **jamais les lignes CDR à la main** dans un payload
`importsnapshot` : les types cassent (`disposition: 0` numérique au lieu
d'une string, `durationSeconds` en string, destination numérique).

À la place, dépose les réponses API brutes dans un JSON, lance le
script, et passe sa sortie **telle quelle** à `importsnapshot` :

```json
{
  "measuredAt": "2026-12-10T19:30:00-05:00",
  "account": "123456",
  "outgoingTested": true,
  "registration": { "...": "réponse getRegistrationStatus" },
  "balance":      { "...": "réponse getBalance" },
  "dids":         { "...": "réponse getDIDsInfo" },
  "cdr":          { "...": "réponse getCDR du jour" }
}
```

```sh
python3 build_snapshot_payload.py raw.json > payload.json
# puis : importsnapshot avec le contenu exact de payload.json, sans retouche
```

Garanties de la sortie (vérifiées par le script lui-même avant émission) :

- `recentCalls` : max 50, plus récents d'abord; tous les champs sont des
  strings sauf `durationSeconds` (int ≥ 0) et `total` (float), quelle que
  soit la forme d'entrée (string, float, négatif, absent, garbage).
- `disposition` : toujours une string parmi `ANSWERED` / `NO ANSWER` /
  `BUSY` / `FAILED`. Toute valeur numérique (`0`, `1`, `"0"`...), absente
  ou inconnue devient `FAILED` (valeurs réelles observées sur le compte :
  `ANSWERED`, `NO ANSWER`, `FAILED`).
- Agrégats CDR (`cdrCallsToday`, `cdrAnswered`, `cdrNoAnswer`,
  `cdrFailed`, `cdrInbound`, `cdrOutbound`, `cdrMinutes`, `cdrCostCad`)
  calculés sur **toutes** les lignes du jour, pas seulement les 50 affichées.
- Numéros DID formatés `514-555-0100`, `pop` en int, solde en float,
  booléens en vrais booléens.
- Une section API en erreur (`status` ≠ `success`, ex. `ip_not_enabled`)
  fait échouer le script avec un message clair : aucun payload n'est émis,
  donc aucun snapshot faux n'est importé. Une section simplement absente
  donne des valeurs par défaut neutres.
- `twofaStatus` et `smsChannels` par DID, et `outgoingTested`, sont repris
  de l'entrée s'ils y sont (défauts : `unknown`, `SIP + courriel` si SMS
  actif, `false`) — le script n'invente pas un statut 2FA.

Le script est en lecture seule : aucun credential lu, `data.json` et
`index.html` intacts, aucun cron modifié.

## Tests

```sh
python3 -m py_compile autorun.py server.py build_snapshot_payload.py api/admin.py
python3 -m unittest test_autorun test_admin test_build_snapshot_payload test_deploy_parity -v
node --test cloudflare/test/worker.test.mjs
python3 autorun.py --once   # sans identifiants : doit sortir proprement
```

## GitHub

Repo préparé propre : aucun credential, aucune donnée réelle suivie
(`.env*`, `data.json` racine et snapshots sont dans `.gitignore`;
`cloudflare/public/data.json` est l'exemple fictif). Rien n'est poussé
automatiquement : crée ton repo GitHub, puis :

```sh
git remote add origin https://github.com/<ton-compte>/<ton-repo>.git
git status        # confirme : pas de .env, pas de data.json réel
git push -u origin main
```

Variables à définir chez l'hébergeur (jamais dans git) :
`VOIPMS_API_USERNAME`, `VOIPMS_API_PASSWORD`, `VOIPMS_SIP_ACCOUNT`,
et `ADMIN_PASSWORD` pour l'admin en ligne.

## Admin en ligne = compte + tableau

L'onglet Admin ouvre un hub en deux groupes étiquetés :

- **Compte VoIP.ms — serveur** (`#/admin/voipms`) : vraie admin du compte
  via `/api/admin` (routage, SMS, POP, sous-comptes, CDR live), mot de
  passe admin en sessionStorage seulement.
- **Tableau — admin locale (ce navigateur)** : même admin locale que
  l'espace Good won, portée côté client (localStorage/sessionStorage,
  aucun credential nouveau) : masquage numéros/solde/coûts/SIP, verrou
  NIP haché SHA-256 (session seulement, pas une sécurité serveur),
  notes par numéro, exports CSV/JSON, diagnostics (fraîcheur, pipeline,
  payload), analyse des appels, alertes locales, import local,
  journal d'audit local, comparaison de photos.

Photos locales : chaque mesure vue par le navigateur est gardée
localement (`goodone.photos`, 200 max, valeurs mesurées seulement)
pour comparer pour vrai ; suppression unitaire ou totale dans
Comparaison. Les horodatages d'archive historiques n'ont pas de
valeurs et ne sont pas supprimables — c'est dit dans l'UI.

## Données fraîches sans redéploiement

Le frontend lit d'abord `GET /api/admin?action=snapshot` : la fonction
serveur déjà déployée construit le snapshot en direct depuis VoIP.ms
(identifiants en variables d'environnement Vercel seulement, réponse
assainie, cache mémoire 60 s), dans la même forme que `data.json`.
Repli automatique sur `data.json` si l'endpoint échoue. Une fois ce code
déployé une fois, les données avancent sans redéploiement aux 2 minutes.
Historique et statuts 2FA connus sont conservés côté navigateur depuis
la photo précédente. Vérification :
`curl https://<ton-projet>.vercel.app/api/admin?action=snapshot`
→ `status:"ok"` et `measuredAt` frais.

## Module Téléphone (phone.js)

Le téléphone est un module autonome et débranchable : un seul fichier
(`phone.js`), chargé à la demande, un seul point d'accroche dans
`index.html`. Le retirer ramène le tableau exactement comme avant.
Deux adaptateurs derrière la même interface :

- **Délégué Siperb** (défaut) : ouvre le téléphone web de Siperb et
  affiche l'état réel de la connexion via l'action publique
  `public_phone_state` (liste blanche stricte, aucun secret exposé).
- **Siperb intégré** : un vrai téléphone HTML5 dans le navigateur —
  notre interface (clavier, états d'appel, DTMF, muet) pilotant le
  moteur headless de Siperb en mode Proxy, donc le mot de passe SIP
  du compte ne touche jamais le navigateur. L'amorce
  (`phone_bootstrap`) est protégée par le mot de passe admin du
  tableau : le jeton de session Siperb vaut une clé d'API, il n'est
  remis qu'au navigateur du propriétaire, en mémoire seulement.

Configuration serveur (variables d'environnement Vercel, Production) :
`SIPERB_PAT` (jeton d'accès personnel Siperb) et `SIPERB_DEVICE_TOKEN`
(appareil de type Script en mode Proxy). Aucun secret dans le code,
la page ou le dépôt.
