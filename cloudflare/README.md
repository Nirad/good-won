# ⛔ ARCHIVÉ — Worker supprimé le 2026-12-11, NE PAS REDÉPLOYER

Le Worker Cloudflare `good-won` a été **supprimé** le 2026-12-11
(l'adresse `good-won.miljours.workers.dev` répond 404). Verdict
technique prouvé des deux bords : les Workers Cloudflare sortent
uniquement en **IPv6** (`2a06:98c0:3600::103`, mesuré par sonde et
confirmé par le `getIP` de VoIP.ms), tandis que la liste blanche de
l'API VoIP.ms n'accepte **que des adresses IPv4** — impasse de
protocoles, aucun réglage ne peut la contourner. **Vercel
(https://good-one-live.vercel.app/) est le seul hébergeur live de
Good won.** Ce dossier n'est conservé que comme référence historique;
tout le texte ci-dessous décrit un déploiement qui n'existe plus.

---

# Good won sur Cloudflare Workers

Portage de `../api/admin.py` (Vercel Python) en JavaScript Worker
(`src/index.js`), même contrat, frontend inchangé
(`public/index.html` = copie octet pour octet de `../index.html`,
`public/data.json` = repli photo figée seulement).

- **URL** : https://good-won.miljours.workers.dev/
- **Version déployée** : `f711e487-088a-4795-97ef-fd83af5c4b00`,
  2026-12-11 15:50 UTC (frontend du commit `e6778c14`, Appels publics).
- `GET /api/admin?action=snapshot` et `GET /api/snapshot` : snapshot live
  construit côté serveur depuis VoIP.ms, réponse assainie, CORS `*`,
  cache mémoire 60 s, appels API en parallèle, heure America/Toronto
  (EST/EDT gérés).
- `GET /api/admin` : statut de config (noms des variables manquantes seulement).
- `POST /api/admin` :
  - `public_calls` **sans mot de passe** : appels filtrés
    (direction/statut/recherche, période today/7d/30d ou from/to plafonnés
    à 31 jours avec `rangeCapped`, pagination bornée,
    `totalMinutes`/`totalCost` sur tout le jeu filtré, export CSV plafonné
    à 5 000 lignes signalé par `truncated`).
  - Actions admin, mot de passe requis, allowlistées seulement :
    `status`, `ip`, `ip_status`, `cdr`, `calls` (même moteur que
    `public_calls`), `sms` (Lot B : fenêtre 1-90 jours, plafond 2 000
    signalé), `sms_history`, `set_sms`, `set_routing`, `set_pop`,
    `send_sms`, `voicemails`, `voicemail_messages`, `voicemail_mark`,
    `voicemail_delete_all` (confirmation = numéro de boîte), `recordings`,
    `transactions`, `directory`. Livraison SMS relue côté serveur avant
    écriture.
- **Écart connu** : `tableau_get`/`tableau_set` répondent
  `503 storage_not_configured` — la persistance du tableau utilise le Blob
  store de Vercel, sans équivalent branché ici. Corps POST plafonné à
  16 384 octets (65 536 côté Python).
- Identifiants : variables/secrets Worker seulement. Rien dans le code
  ni la page.

## Configuration en place

Variables ordinaires (voir `[vars]` dans `wrangler.toml`) :

- `VOIPMS_API_USERNAME` = `jmmiljours@hotmail.com` (identifiant public,
  pas un secret)
- `VOIPMS_SIP_ACCOUNT` = `589344`

**Secrets restants à entrer par Jean-Martin lui-même** dans le tableau de
bord Cloudflare (Workers & Pages → good-won → Settings → Variables and
Secrets), jamais dans le chat ni dans git :

- `VOIPMS_API_PASSWORD` — le mot de passe API VoIP.ms
- `ADMIN_PASSWORD` — le mot de passe admin du tableau

Tant qu'ils manquent, l'API répond `not_configured` (avec `missing:
["VOIPMS_API_PASSWORD","ADMIN_PASSWORD"]` sur `GET /api/admin`), aucun
appel VoIP.ms n'est tenté et le tableau affiche son repli figé.

## Tests locaux (hors-ligne, fetch mocké)

```sh
cd cloudflare
node --test test/worker.test.mjs   # 25 tests
```

## Déploiement — par l'API Cloudflare (connecteur Muse, sans wrangler)

Le déploiement réel passe par l'API, en 3 temps (Direct Upload) :

1. **Assets** : hash de chaque fichier =
   `sha256(base64(contenu) + extension)` hex tronqué à 32 caractères.
   `POST /accounts/{id}/workers/scripts/good-won/assets-upload-session`
   avec le manifeste complet → JWT de session + buckets à uploader.
   Puis `POST /accounts/{id}/workers/assets/upload?base64=true` par
   bucket, en multipart (part nommée par le hash, contenu base64,
   Content-Type du fichier), en-tête `Authorization: Bearer <JWT session>`
   — le dernier bucket retourne le JWT de complétion.
2. **Script** : `PUT /accounts/{id}/workers/scripts/good-won` en
   multipart : part `metadata` (JSON : `main_module: "worker.js"`,
   `compatibility_date`, `assets: {jwt: <complétion>, config:
   {run_worker_first: true}}`, bindings `ASSETS` + les 2 vars ordinaires)
   et part `worker.js` (type `application/javascript+module`) = le
   contenu de `src/index.js`. Ne jamais inclure les secrets dans les
   bindings d'un déploiement.
3. **Vérifier** : `GET /` = 200 et octet pour octet le frontend attendu,
   `GET /api/admin` = `missing` exact, `GET /api/snapshot`.

Pièges rencontrés (2026-12-11) via le connecteur `cloudflare execute` :
un argument CLI ne peut pas dépasser ~128 Ko, donc le HTML (194 Ko en
base64) ne passe pas en ligne — l'astuce : embarquer le gzip en base64
(~60 Ko) dans le code exécuté et décompresser côté sandbox
(`DecompressionStream("gzip")`), en revérifiant le hash avant l'upload.
Le `fetch` externe du sandbox répond 403 (GitHub raw, jsDelivr) : ne pas
compter dessus pour récupérer les fichiers.

Alternative manuelle : `wrangler deploy` après `wrangler login`, avec les
secrets posés par `wrangler secret put` (voir `wrangler.toml`).

## ⚠ Risque principal : allowlist IP VoIP.ms

L'API VoIP.ms refuse les IP de sortie non autorisées. Sur Vercel, de gros
blocs AWS ont été autorisés en wildcards. **Cloudflare Workers sort depuis
un egress très distribué, sans IP fixe** : l'IP vue par VoIP.ms peut changer
d'une requête à l'autre. Concrètement :

- Le premier appel risque `ip_not_enabled`. L'action admin `ip`
  (`getIP`) donne l'IP de sortie du moment, mais l'autoriser ne garantit
  pas la suivante.
- Il faudra peut-être autoriser de larges plages Cloudflare dans le
  portail VoIP.ms — plus large = moins de restriction réelle sur le mot
  de passe API. C'est un compromis de sécurité à décider en connaissance
  de cause, pas un détail.
- Tant que ce point n'est pas prouvé stable en vrai, ne pas couper Vercel.

Autres limites connues : plan gratuit Workers 100 000 requêtes/jour
(largement assez ici), CPU par requête à valider sur un gros CDR,
cache snapshot par isolate (60 s, comme la version Python).
