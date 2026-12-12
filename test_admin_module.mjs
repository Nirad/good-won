// Tests de la Phase 2 — extraction de l'Admin en module à la demande.
// index.html ne doit contenir qu'un stub de chargement paresseux;
// tout le code Admin vit dans admin.js, téléchargé seulement à la
// première ouverture de l'onglet Admin. Même patron que les autres
// suites : extraction de tranches, stubs, aucun vrai DOM.
// Lancer : node --test test_admin_module.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const mod = readFileSync(new URL("./admin.js", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
const sliceMod = (from, to) => {
  const a = mod.indexOf(from), b = mod.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction module impossible : " + from);
  return mod.slice(a, b);
};

/* --- Structure : stub seulement, aucun code Admin dans la page --- */
test("aucun <script src> statique : le module n'est jamais préchargé", () => {
  assert.ok(!html.includes("<script src"), "balise script externe statique trouvée");
  assert.ok(!/<script[^>]+admin\.js/.test(html), "admin.js référencé par une balise statique");
  assert.equal(html.split("<script>").length - 1, 1, "un seul bloc <script> inline");
});

test("le stub de chargement paresseux est en place", () => {
  assert.ok(script.includes("function ensureAdmin()"), "ensureAdmin absent");
  assert.ok(script.includes('s.src="admin.js"'), "le stub ne charge pas admin.js");
  assert.ok(script.includes("data-admin-retry"), "bouton réessayer absent du stub");
  assert.ok(script.includes("gwAdminFailed"), "état d'échec absent du stub");
});

test("aucune implémentation Admin ne reste dans index.html", () => {
  for (const marker of [
    "function voipmsSection()", "async function voipmsCall(", "function viewAdminImpl",
    "function handleAdminAction", "async function handlePin(", "function voipmsDidRows()",
    "function awsBlock(){", "function adminSubnav(){",
  ]) assert.ok(!script.includes(marker), "reste dans index.html : " + marker);
});

test("le module expose GWAdmin et contient toutes les sections", () => {
  assert.ok(mod.includes("window.GWAdmin={viewAdmin:viewAdminImpl"), "export GWAdmin absent");
  for (const marker of [
    "Compte VoIP.ms</h2>", "Liste blanche IP — API VoIP.ms</h2>", "Alertes locales</h2>",
    "Analyse des appels</h2>", "Comparaison de photos</h2>", "Notes par numéro</h2>",
    "Confidentialité</h2>", "Verrou admin local</h2>", "Exports</h2>",
    "Journal d\\'audit local</h2>", "Diagnostics</h2>", "Données / suppression</h2>",
    "Historique SMS</h2>", "Messagerie vocale</h2>", "Transactions (90 jours)</h2>",
  ]) assert.ok(mod.includes(marker), "section absente du module : " + marker);
});

test("le module se parse sans erreur", () => {
  assert.doesNotThrow(() => new Function(mod), "admin.js ne se parse plus");
});

/* --- Comportement paresseux : rien avant l'ouverture de l'onglet --- */
function makeLoader() {
  const stub = script.slice(
    script.indexOf("let gwAdminPromise"),
    script.indexOf("/* 9. Render")
  );
  const scripts = [];
  const win = {};
  const doc = {
    createElement: () => {
      const el = { src: "", async: false, onload: null, onerror: null };
      scripts.push(el);
      return el;
    },
    head: { appendChild: () => {} },
    documentElement: { appendChild: () => {} },
  };
  let renders = 0;
  const state = { view: "admin" };
  const api = new Function(
    "window", "document", "state", "render",
    stub + ";return {ensureAdmin, viewAdmin}"
  )(win, doc, state, () => { renders++; });
  return { api, scripts, win, renders: () => renders };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

test("paresseux : aucun téléchargement avant la première vue Admin", async () => {
  const { api, scripts } = makeLoader();
  assert.equal(scripts.length, 0, "un script a été créé avant tout appel");
  const out = api.viewAdmin();
  assert.ok(out.includes("Chargement de l'administration"), "écran de chargement absent");
  assert.equal(scripts.length, 1, "le module doit être demandé une fois");
  assert.equal(scripts[0].src, "admin.js");
  api.viewAdmin();
  assert.equal(scripts.length, 1, "pas de second téléchargement pendant le chargement");
});

test("échec de chargement : message clair + retry, pas de boucle", async () => {
  const { api, scripts } = makeLoader();
  api.viewAdmin();
  scripts[0].onerror();
  await flush();
  const out = api.viewAdmin();
  assert.ok(out.includes("Module admin non chargé"), "message d'échec absent");
  assert.ok(out.includes("data-admin-retry"), "bouton réessayer absent");
  assert.equal(scripts.length, 1, "relance automatique en boucle");
});

test("après chargement, viewAdmin délègue au module", async () => {
  const { api, scripts, win } = makeLoader();
  api.viewAdmin();
  win.GWAdmin = { viewAdmin: () => "ADMIN-OK" };
  scripts[0].onload();
  await flush();
  assert.equal(api.viewAdmin(), "ADMIN-OK");
});

/* --- Rendu des sections par le module (dépendances stubées) --- */
const consts = (() => {
  const a = html.indexOf("const ST=("), b = html.indexOf("\n", html.indexOf("const MT="));
  assert.ok(a >= 0 && b > a, "bloc de constantes introuvable");
  return html.slice(a, b);
})();
const adminSections = html.slice(
  html.indexOf("const ADMIN_SECTIONS="),
  html.indexOf("\n", html.indexOf("const ADMIN_SECTIONS="))
);
const renderCode =
  consts + "\n" + adminSections + "\n" +
  sliceMod("function adminSubnav(){", "function exportData") +
  sliceMod("let smsF=", "\n") + "\n" +
  sliceMod("let awsRanges=", "\n") + "\n" +
  sliceMod("function awsBlock(){", "/* 7c.") +
  sliceMod("function voipmsDidRows(){", "function scrollAdminChip()") +
  ";return viewAdminImpl";

const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const parseDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};
function makeAdmin(state) {
  return new Function(
    "state", "esc", "kv", "icon", "money", "money4", "pct", "nf", "fmtNum",
    "maskNum", "maskAcct", "city", "dur", "parseDate", "hmOf", "hmsOf",
    "dayLabel", "fmtBytes", "statusPill", "callStatusKey", "callOther",
    "filteredCalls", "alertList", "accountHealthLine", "photos",
    "measuredPhotos", "archiveCount", "stats", "dataAgeMin", "ageText",
    "photoStale", "ssGet", "lsJSON", "LS_SMSF",
    renderCode
  )(
    state, esc,
    (k, v) => '<div class="kv">' + k + v + "</div>",
    () => "", (v) => Number(v).toFixed(2) + " $", (v) => Number(v).toFixed(2) + " $",
    (v) => v + " %", { format: (v) => String(Math.round(v)) },
    (n) => String(n || ""), (n) => String(n || ""), (v) => String(v == null ? "" : v),
    () => "Montréal", (s) => "0:00", parseDate,
    () => "13 h 00", () => "13 h 00 min 00 s", () => "jeudi", () => "1 Ko",
    () => '<span class="pill ok">Répondu</span>', () => "answered",
    () => "", () => [],
    () => [{ key: "balance", ok: true, text: "Solde OK" }],
    () => "LIGNE-SANTÉ-DU-COMPTE",
    () => [], (ps) => ps, () => 0, () => ({ disp: 100 }),
    () => 1, () => "photo il y a 1 min", () => false,
    () => null, () => ({}), "goodone.smsF"
  );
}
const baseState = () => ({
  data: null, adminSection: "vue-ensemble", adminMsg: "", pinHash: "",
  pinUnlocked: false, pinMsg: "", mask: false,
  thresholds: { balance: 5, age: 5, rate: 20 }, notes: {}, audit: [],
  adminFilter: { q: "", status: "tout", direction: "tout" }, selectedCall: null,
  compareA: 0, compareB: null, imported: false, importMsg: "", importFileName: "",
  localPhotos: [], storageEst: null, lastFetch: null, lastFetchMs: null,
  lastStatus: null, lastError: "", testResult: "", refreshSec: 30,
  voipms: {
    status: null, cdr: null, msg: "", error: "", missing: [], busy: false,
    egressIp: "", smsHist: null, voicemails: null, vmMessages: null,
    recordings: null, transactions: null, directory: null, ipStatus: null,
    ipCheckedAt: 0,
  },
});

test("rendu module : le NIP verrouille avant toute section", () => {
  const st = baseState();
  st.pinHash = "sha256:abc";
  const out = makeAdmin(st)();
  assert.ok(out.includes("Verrou admin local"), "écran NIP absent");
  assert.ok(out.includes("pin-unlock"), "champ NIP absent");
  assert.ok(!out.includes("Vue d'ensemble admin"), "sections visibles malgré le verrou");
});

test("rendu module : sans données, message honnête + sous-navigation", () => {
  const out = makeAdmin(baseState())();
  assert.ok(out.includes("Aucune donnée chargée"), "message sans-données absent");
  assert.ok(out.includes("Compte VoIP.ms"), "puce de section absente");
});

test("rendu module : le hub montre la ligne Santé du compte (P6)", () => {
  const st = baseState();
  st.data = {
    measuredAt: "2026-12-11T13:00:00-05:00", balance: 9.3865, status: "ok",
    account: { registered: true },
    dids: [{ number: "4388208491", description: "Montreal, QC", smsEnabled: true }],
    cdr: { total: 1, answered: 1, inbound: 1, outbound: 0, minutes: 1.13, cost: 0.018, failed: 0 },
    recentCalls: [],
  };
  const out = makeAdmin(st)();
  assert.ok(out.includes("Vue d'ensemble admin"), "section vue d'ensemble absente");
  assert.ok(out.includes("LIGNE-SANTÉ-DU-COMPTE"), "ligne Santé du compte absente du hub");
  assert.ok(out.includes("Liste blanche IP"), "lien hub Liste blanche absent");
});

test("rendu module : section Compte VoIP.ms accessible sans données photo", () => {
  const st = baseState();
  st.adminSection = "voipms";
  const out = makeAdmin(st)();
  assert.ok(out.includes("Compte VoIP.ms</h2>"), "section Compte VoIP.ms absente");
  assert.ok(out.includes("voipms-password"), "champ mot de passe admin absent");
});

/* --- Système : Archives SMS + Journal du serveur (rendu) --- */
test("rendu module : Système montre Archives SMS et Journal du serveur, dans l'ordre", () => {
  const st = baseState();
  st.adminSection = "systeme";
  const out = makeAdmin(st)();
  for (const marker of [
    "Archives CDR</h2>", "Archives SMS</h2>", "Cache serveur (Redis)</h2>",
    "Journal du serveur</h2>", "Informations</h2>",
    'data-admin="voipms-archive-warm"',
    'data-admin="voipms-sms-archive-warm"', "Archiver les SMS (par mois)",
    'data-admin="voipms-server-log-refresh"', "Actualiser",
    "Les originaux restent chez VoIP.ms",
  ]) assert.ok(out.includes(marker), "marqueur absent de Système : " + marker);
  const ordre = ["Archives CDR</h2>", "Archives SMS</h2>", "Cache serveur (Redis)</h2>", "Journal du serveur</h2>", "Informations</h2>"]
    .map((m) => out.indexOf(m));
  assert.ok(ordre.every((v, i) => v >= 0 && (i === 0 || ordre[i - 1] < v)),
    "ordre des cartes Système incorrect : " + ordre.join(","));
});

/* --- Système : handlers + auto-chargement (voipmsCall stubé) --- */
const sysCode =
  consts + "\n" + adminSections + "\n" +
  'const SS_PWD="goodone.adminPassword";' + "\n" +
  sliceMod("function awsBlock(){", "/* 7c.") +
  sliceMod("function scrollAdminChip()", "/* Envoi SMS programmatique") +
  ";return {systemSection, handleAdminAction, scrollAdminChip}";
function makeSys({ pwd = "secret", results = {}, error = "" } = {}) {
  const state = baseState();
  state.view = "admin";
  state.adminSection = "systeme";
  const calls = [];
  let renders = 0;
  const api = new Function(
    "state", "esc", "kv", "ssGet", "ssSet", "ssDel", "lsSet", "lsDel",
    "render", "fieldVal", "audit", "confirm", "downloadFile", "csvCell",
    "fmtNum", "voipmsCall", "document",
    sysCode
  )(
    state, esc,
    (k, v) => '<div class="kv">' + k + v + "</div>",
    () => pwd, () => {}, () => {}, () => {}, () => {},
    () => { renders++; },
    () => "", () => {}, () => true, () => {}, (c) => String(c),
    (n) => String(n || ""),
    (action) => {
      calls.push(action);
      const r = action in results ? results[action] : null;
      if (r == null && error) state.voipms.error = error;
      return Promise.resolve(r);
    },
    { querySelector: () => null }
  );
  return { api, state, calls, renders: () => renders };
}

test("handler SMS : succès = résumé + cache_info rafraîchi, groupe SMS générique", async () => {
  const { api, calls } = makeSys({
    results: {
      sms_archive_warm: {
        chunks: [{ from: "2026-11-01", to: "2026-11-30", rows: 40 }, { from: "2026-12-01", to: "2026-12-11", rows: 25 }],
        totalRows: 65, days: 30,
      },
      cache_info: {
        groups: [
          { id: "snapshot", label: "Photo du tableau", keys: 1, sizeLabel: "63,6 Ko" },
          { id: "smsarchive", label: "SMS archivés", keys: 2, sizeLabel: "12,3 Ko" },
        ],
        totalKeys: 3, totalSizeLabel: "75,9 Ko", settings: null, region: "yul1", serverTime: "07:00", l1: { calls: 0, cdrrange: 0 },
      },
    },
  });
  api.handleAdminAction("voipms-sms-archive-warm", { dataset: {} });
  await flush(); await flush();
  assert.deepEqual(calls, ["sms_archive_warm", "cache_info"], "chaîne d'appels inattendue");
  const out = api.systemSection();
  assert.ok(out.includes("65 SMS archivés en 2 tranches de mois"), "résumé SMS absent : " + out.slice(0, 400));
  assert.ok(out.includes("gardés 30 jours"), "durée de garde absente du résumé");
  assert.ok(out.includes("SMS archivés"), "groupe « SMS archivés » non rendu par cacheBlock (générique)");
  assert.ok(out.includes("3 clés · 75,9 Ko"), "total du cache absent après rafraîchissement");
});

test("handler SMS : échec = state.voipms.error affiché dans la carte", async () => {
  const { api } = makeSys({ results: {}, error: "Mot de passe admin incorrect." });
  api.handleAdminAction("voipms-sms-archive-warm", { dataset: {} });
  await flush(); await flush();
  const out = api.systemSection();
  assert.ok(out.includes("Mot de passe admin incorrect."), "erreur serveur non affichée pour l'archivage SMS");
});

/* --- Système : Archives transactions (rendu + handler) --- */
test("rendu module : Système montre Archives transactions après Archives SMS", () => {
  const st = baseState();
  st.adminSection = "systeme";
  const out = makeAdmin(st)();
  for (const marker of [
    "Archives transactions</h2>",
    'data-admin="voipms-tx-archive-warm"', "Archiver les transactions (par mois)",
  ]) assert.ok(out.includes(marker), "marqueur absent de Système : " + marker);
  const ordre = ["Archives SMS</h2>", "Archives transactions</h2>", "Cache serveur (Redis)</h2>"]
    .map((m) => out.indexOf(m));
  assert.ok(ordre.every((v, i) => v >= 0 && (i === 0 || ordre[i - 1] < v)),
    "ordre des cartes Système incorrect (transactions) : " + ordre.join(","));
});

test("handler transactions : succès = résumé + cache_info rafraîchi, groupes génériques", async () => {
  const { api, calls } = makeSys({
    results: {
      transactions_archive_warm: {
        chunks: [{ from: "2026-11-01", to: "2026-11-30", rows: 12 }, { from: "2026-12-01", to: "2026-12-11", rows: 5 }],
        totalRows: 17, days: 30,
      },
      cache_info: {
        groups: [
          { id: "snapshot", label: "Photo du tableau", keys: 1, sizeLabel: "63,6 Ko" },
          { id: "txarchive", label: "Transactions archivées", keys: 2, sizeLabel: "4,1 Ko" },
          { id: "recordings", label: "Enregistrements (liste)", keys: 1, sizeLabel: "2,0 Ko" },
          { id: "directory", label: "Répertoire", keys: 1, sizeLabel: "1,2 Ko" },
        ],
        totalKeys: 5, totalSizeLabel: "71,0 Ko", settings: null, region: "yul1", serverTime: "07:00", l1: { calls: 0, cdrrange: 0 },
      },
    },
  });
  api.handleAdminAction("voipms-tx-archive-warm", { dataset: {} });
  await flush(); await flush();
  assert.deepEqual(calls, ["transactions_archive_warm", "cache_info"], "chaîne d'appels inattendue");
  const out = api.systemSection();
  assert.ok(out.includes("17 transactions archivées en 2 tranches de mois"), "résumé transactions absent : " + out.slice(0, 400));
  assert.ok(out.includes("période 2026-11-01 → 2026-12-11"), "période absente du résumé transactions");
  assert.ok(out.includes("gardées 30 jours"), "durée de garde absente du résumé transactions");
  assert.ok(out.includes("Transactions archivées"), "groupe « Transactions archivées » non rendu par cacheBlock (générique)");
  assert.ok(out.includes("Enregistrements (liste)"), "groupe « Enregistrements (liste) » non rendu par cacheBlock (générique)");
  assert.ok(out.includes("Répertoire"), "groupe « Répertoire » non rendu par cacheBlock (générique)");
  assert.ok(out.includes("5 clés · 71,0 Ko"), "total du cache absent après rafraîchissement");
});

test("handler transactions : échec = state.voipms.error affiché dans la carte", async () => {
  const { api } = makeSys({ results: {}, error: "Mot de passe admin incorrect." });
  api.handleAdminAction("voipms-tx-archive-warm", { dataset: {} });
  await flush(); await flush();
  const out = api.systemSection();
  const carteTx = out.slice(out.indexOf("Archives transactions</h2>"), out.indexOf("Cache serveur (Redis)</h2>"));
  assert.ok(carteTx.includes("Mot de passe admin incorrect."), "erreur serveur non affichée pour l'archivage des transactions");
});

test("journal : auto-chargement unique via scrollAdminChip, événements échappés", async () => {
  const { api, calls } = makeSys({
    results: {
      server_log: { events: [{ at: "2026-12-12 07:00:00", kind: "cache_purge", detail: "2 clés <b>supprimées</b>" }] },
      cache_info: null,
    },
  });
  api.scrollAdminChip();
  await flush(); await flush();
  assert.equal(calls.filter((a) => a === "server_log").length, 1, "server_log doit être appelé une fois");
  api.scrollAdminChip();
  await flush();
  assert.equal(calls.filter((a) => a === "server_log").length, 1, "pas de second auto-chargement du journal");
  const out = api.systemSection();
  assert.ok(out.includes("cache_purge"), "type d'événement absent du journal");
  assert.ok(out.includes("&lt;b&gt;supprimées&lt;/b&gt;"), "détail non échappé dans le journal");
  assert.ok(!out.includes("<b>supprimées</b>"), "HTML du serveur injecté tel quel dans le journal");
});

test("journal : échec auto silencieux, échec du bouton affiché", async () => {
  const { api } = makeSys({ results: {}, error: "Erreur 500 : boom" });
  // La carte Journal seule : l'échec du cache, lui, s'affiche dans SA carte
  // (comportement existant) — on isole donc la portion « Journal ».
  const journalDe = (out) => out.slice(out.indexOf("Journal du serveur</h2>"));
  api.scrollAdminChip();
  await flush(); await flush();
  assert.ok(!journalDe(api.systemSection()).includes("Erreur 500"),
    "l'auto-chargement du journal doit rester silencieux");
  api.handleAdminAction("voipms-server-log-refresh", { dataset: {} });
  await flush(); await flush();
  assert.ok(journalDe(api.systemSection()).includes("Erreur 500 : boom"),
    "le bouton Actualiser doit afficher l'erreur du journal");
});

test("journal : sans mot de passe en session, aucun appel automatique", async () => {
  const { api, calls } = makeSys({ pwd: "", results: { server_log: { events: [] } } });
  api.scrollAdminChip();
  await flush();
  assert.equal(calls.length, 0, "aucun appel sans session admin");
  const out = api.systemSection();
  assert.ok(out.includes("Connecte-toi d'abord"), "indice de connexion absent du journal");
});
