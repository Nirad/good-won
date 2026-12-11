# Good won sur Cloudflare Workers

Portage de `../api/admin.py` (Vercel Python) en JavaScript Worker
(`src/index.js`), même contrat, frontend inchangé
(`public/index.html` = copie octet pour octet de `../index.html`,
`public/data.json` = repli photo figée seulement).

- `GET /api/admin?action=snapshot` : snapshot live construit côté serveur
  depuis VoIP.ms, réponse assainie, CORS `*`, cache mémoire 60 s,
  appels API en parallèle, heure America/Toronto (EST/EDT gérés).
- `GET /api/admin` : statut de config (noms des variables manquantes seulement).
- `POST /api/admin` : vraie admin (ip, status, cdr, set_sms, set_routing,
  set_pop, send_sms), mot de passe admin requis, actions allowlistées
  seulement, livraison SMS relue côté serveur avant écriture.
- Identifiants : secrets Worker seulement. Rien dans le code ni la page.

## Tests locaux (hors-ligne, fetch mocké)

```sh
cd cloudflare
node --test test/worker.test.mjs   # 11 tests
```

## Déploiement — étapes, dans l'ordre

1. Créer/connecter **ton** compte Cloudflare, puis installer wrangler et se connecter :
   `npm i -g wrangler && wrangler login`
2. Rafraîchir la copie du frontend si elle a bougé depuis :
   `cp ../index.html public/index.html` (ne copie `../data.json` que si tu acceptes de publier ces données : numéros, solde, logs)
3. Mettre le compte SIP dans `wrangler.toml` (`VOIPMS_SIP_ACCOUNT`),
   puis les secrets, un par un, jamais dans le chat ni dans git :
   `wrangler secret put VOIPMS_API_USERNAME`
   `wrangler secret put VOIPMS_API_PASSWORD`
   `wrangler secret put ADMIN_PASSWORD`
4. Déployer : `wrangler deploy` → URL `https://good-won.<compte>.workers.dev`
5. Vérifier : `curl https://good-won.<compte>.workers.dev/api/admin?action=snapshot`
   → `status:"ok"` et `measuredAt` frais. Si `ip_not_enabled`, voir ci-dessous.
6. Ouvrir l'URL, confirmer photo fraîche + ligne enregistrée, garder
   Vercel en place tant que Cloudflare n'est pas prouvé.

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
