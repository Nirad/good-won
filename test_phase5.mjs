// Tests Phase 5 — correctifs de la visite prod du 2026-12-11,
// P5-1 « Jamais blanc », P5-2 « Tout vérifier » (module checkup.js),
// P5-3 « Mes gens », synchro maligne, extraction views.js.
// Patron des suites existantes : tranches extraites + stubs, aucun
// vrai DOM. Lancer : node --test test_phase5.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const checkupSrc = readFileSync(new URL("./checkup.js", import.meta.url), "utf8");
const viewsSrc = readFileSync(new URL("./views.js", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
const parseDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const slice = (src, from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction impossible : " + from);
  return src.slice(a, b);
};

/* ============ Structure : budget, un bloc, retrait propre ============ */
test("budget payload : index.html sous le seuil d'échec de 126 100 octets", () => {
  const n = Buffer.byteLength(html, "utf8");
  assert.ok(n < 126100, "index.html fait " + n + " octets (>= 126 100 : extraction requise)");
  assert.ok(n < 130000, "index.html fait " + n + " octets (>= plafond 130 000)");
  assert.equal((html.match(/<script>/g) || []).length, 1, "un seul bloc <script> inline");
});

test("retrait : aucune trace du téléphone ni de « Tout vérifier » hors zone marquée", () => {
  let stripped = script.replace(/\/\* PHONE-HOOK-BEGIN[\s\S]*?\/\* PHONE-HOOK-END \*\//, "");
  stripped = stripped.split("\n").filter((l) => !l.includes("/*phone-hook*/")).join("\n");
  for (const m of ["Téléphone", "public_phone_state", "checkAll", "checkHTML", "data-check-all"])
    assert.ok(!stripped.includes(m), "trace après retrait : " + m);
  assert.ok(script.includes('id="checkup-slot"'), "emplacement du module absent du héros");
  assert.ok(script.includes("[data-checkup]"), "gestionnaire du module absent");
  assert.ok(script.includes("function ensureCheckup"), "chargeur du module absent");
  assert.ok(checkupSrc.includes("public_phone_state"), "le diagnostic téléphone doit vivre dans checkup.js");
  assert.ok(checkupSrc.includes("window.GWCheckup="), "export GWCheckup absent de checkup.js");
});

/* ============ Correctif 1 : taux répondu cohérent ============ */
const statsCode = slice(script, "const dayKeyOf=", "function segPeriod");
function makeStats() {
  const measuredPhotos = (ps) => ps.filter((p) => !p.archive);
  return new Function("measuredPhotos", "parseDate", statsCode + ";return stats")(
    measuredPhotos, parseDate);
}
const P = (measuredAt, calls, answered, balance = 9.4) =>
  ({ measuredAt, balance, calls, answered, registered: true, archive: false });

test("correctif 1 : un jour sans champ answered ne plombe plus le taux (le 17,19 %)", () => {
  const stats = makeStats();
  const ps = [
    P("2026-12-10T08:00:00-05:00", 51, null, 9.45), // photo au max d'appels, answered inconnu
    P("2026-12-10T20:00:00-05:00", 40, 30, 9.42),  // même jour, answered connu
    P("2026-12-11T08:00:00-05:00", 13, 11, 9.35),  // le jour du CDR : 11/13
  ];
  const s = stats(ps);
  // Jour 10 : la photo retenue est celle avec answered connu (40 appels, 30 répondus).
  // Total : (30 + 11) / (40 + 13) = 41/53 ≈ 77,36 % — jamais 11/64 = 17,19 %.
  assert.ok(Math.abs(s.rate - 41 / 53 * 100) < 0.01, "taux inattendu : " + s.rate);
  const dayOnly = stats(ps.slice(2));
  assert.ok(Math.abs(dayOnly.rate - 11 / 13 * 100) < 0.01, "le jour seul doit donner 84,62 % : " + dayOnly.rate);
});

test("correctif 3 : solde premier → dernier relevé, delta = dernier − premier", () => {
  const stats = makeStats();
  const s = stats([
    P("2026-12-11T08:00:00-05:00", 3, 2, 9.45),
    P("2026-12-11T12:00:00-05:00", 8, 6, 9.40),
    P("2026-12-11T18:00:00-05:00", 13, 11, 9.35),
  ]);
  assert.equal(s.firstBal, 9.45);
  assert.equal(s.lastBal, 9.35);
  assert.ok(Math.abs(s.delta - -0.10) < 1e-9, "delta incohérent : " + s.delta);
  assert.ok(script.includes('money(s.firstBal)+" → "+money(s.lastBal)'), "la carte Solde doit afficher premier → dernier");
  assert.ok(script.includes("premier → dernier relevé · delta"), "étiquette de la carte Solde absente");
});

/* ============ Correctif 2 : catégories CDR exclusives ============ */
test("correctif 2 : occupés séparés des échoués, la somme retombe sur le total", () => {
  const code = slice(script, "const bar=(l,v,col)", "+'<div class=\"stats\">'");
  const c = { total: 13, answered: 11, noAnswer: 0, busy: 2, failed: 2 };
  const mk = new Function("c", "SC", "M12", "esc",
    "let h=\"\";\n" + code + ";return{busyN,failExcl,h}");
  const r = mk(c, '<section class="card"><h2>', 'class="muted" style="font-size:12px', esc);
  assert.equal(r.busyN, 2);
  assert.equal(r.failExcl, 0, "les 2 échecs du CDR sont les 2 occupés : 0 échoué hors occupés");
  assert.equal(c.answered + c.noAnswer + r.busyN + r.failExcl, c.total, "les catégories doivent s'additionner au total");
  assert.ok(r.h.includes("Échoués (hors occupés)"), "étiquette honnête absente");
  assert.ok(r.h.includes("Le CDR compte les occupés dans les échecs (2)"), "note explicative absente");
});

/* ============ Correctif 4 : bases des estimations étiquetées ============ */
test("correctif 4 : chaque estimation de jours de solde nomme sa base", () => {
  const code = slice(script, "function balanceForecast", "function stats(");
  const state = { data: { balance: 9.35, cdr: { cost: 0.036 } }, thresholds: { balance: 5 } };
  const fc = new Function("state", "money4", "nf",
    code + ";return forecastText")(
    state, (v) => Number(v).toFixed(4) + " $", { format: (v) => String(Math.round(v)) });
  const txt = fc();
  assert.ok(txt.includes("base : coût du jour"), "base du rythme du jour absente : " + txt);
  const sante = slice(script, "function viewSante()", "function csvCell");
  assert.ok(sante.includes("base : moyenne par jour relevé"), "base de la moyenne absente de Santé");
});

/* ============ Correctif 5 : tableaux mobiles sans débordement ============ */
test("correctif 5 : les deux tableaux utilisent les colonnes resserrées (.fit)", () => {
  assert.ok(html.includes(".minitable.fit{min-width:0}"), "règle CSS .fit absente");
  const numeros = slice(script, "Stats par numéro", "function viewDetail");
  assert.ok(numeros.includes('class="minitable fit"'), "tableau Stats par numéro non resserré");
  const qc = slice(script, "function healthQcHTML", "/* --- Phase 3 (S1)");
  assert.ok(qc.includes('class="minitable fit"'), "tableau Qualité × coût non resserré");
});

/* ============ Correctif 6 : avertissement liste blanche honnête ============ */
function makeQc(state) {
  const consts = slice(script, "const SEC=", "function statsBlock");
  const qcCode = consts + "\n" + slice(script, "async function loadHealthQc", "/* --- Phase 3 (S1)");
  return new Function(
    "state", "publicAction", "render", "esc", "pct", "nf", "money4", "maskNum",
    qcCode + ";return {loadHealthQc,healthQcHTML,hqcDest}"
  )(state, async () => null, () => {}, esc, (v) => v + " %", { format: (v) => String(v) },
    (v) => Number(v).toFixed(4) + " $", (v) => String(v));
}
test("correctif 6 : ip_not_enabled = IP de sortie du serveur, pas du navigateur", () => {
  const st = { hqcD: { periodDays: 30, from: "2026-11-11", to: "2026-12-11", count: 0,
      destinations: [], stale: true, staleReason: "ip_not_enabled", cacheAgeSeconds: 120 },
    hqcE: "", hqcL: false };
  const out = makeQc(st).healthQcHTML();
  assert.ok(out.includes("IP de sortie du serveur"), "reformulation honnête absente : " + out);
  assert.ok(out.includes("ip_not_enabled"), "le code d'erreur doit rester visible");
  assert.ok(!out.includes("IP de ton navigateur"), "l'ancien message faux ne doit pas revenir");
});

/* ============ Correctif 7 : carnet vide ≠ aucune chute connue ============ */
const dropsCode = slice(script, "function dropLogHTML", "const GUIDE_ITEMS");
function makeDrops(uptimeStub) {
  const dayLabel = () => "11 déc.";
  const hm = () => "17 h 42";
  const fmtDur = (ms) => Math.round(ms / 60000) + " min";
  return new Function("SC", "ES", "M13", "esc", "dayLabel", "hm", "fmtDur", "parseDate", "uptime",
    dropsCode + ";return {dropLogHTML}")(
    '<section class="card"><h2>', "</section>", 'class="muted" style="font-size:13px',
    esc, dayLabel, hm, fmtDur, parseDate, uptimeStub);
}
test("correctif 7 : carnet local vide mais chute serveur connue = le texte le dit", () => {
  const withServer = makeDrops(() => ({ l: { t: "2026-12-11T17:42:05-05:00", d: 17 * 60000 } }));
  const out = withServer.dropLogHTML([]);
  assert.ok(out.includes("Aucune chute au carnet de ce navigateur"), "mention du carnet local absente");
  assert.ok(out.includes("Dernière chute connue du serveur"), "mention de la chute serveur absente : " + out);
  const sansServeur = makeDrops(() => null);
  assert.ok(sansServeur.dropLogHTML([]).includes("Aucune chute connue"), "repli honnête sans donnée serveur");
  const sansUptime = makeDrops(undefined);
  assert.ok(sansUptime.dropLogHTML([]).includes("Aucune chute connue"), "sans uptime disponible, pas de plantage");
});

/* ============ Correctif 8 + P5-1 : fraîcheur lisible, jamais blanc ============ */
const freshCode = slice(script, "function photoAgeSec()", "/* */");
function makeFresh(state) {
  const hm = (d) => d ? d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") : "—";
  const hms = (d) => d ? hm(d) + " min " + String(d.getSeconds()).padStart(2, "0") + " s" : "—";
  const hmOf = (s) => hm(parseDate(s)), hmsOf = (s) => hms(parseDate(s));
  return new Function("state", "parseDate", "esc", "hms", "hmOf", "hmsOf",
    freshCode + ";return{photoStale,headerStatus,freshBadgeText}")(
    state, parseDate, esc, hms, hmOf, hmsOf);
}
const iso = (secAgo) => new Date(Date.now() - secAgo * 1000).toISOString();
test("P5-1 : l'état local hydraté est étiqueté « Photo locale / copie locale »", () => {
  const f = makeFresh({ data: { measuredAt: iso(60), account: { registered: true } },
    thresholds: { balance: 5, age: 5, rate: 20 }, error: false, fromCache: true });
  assert.equal(f.headerStatus(), "Photo locale");
  assert.ok(f.freshBadgeText().includes("copie locale, en attente du réseau"), f.freshBadgeText());
  const live = makeFresh({ data: { measuredAt: iso(60), account: { registered: true } },
    thresholds: { balance: 5, age: 5, rate: 20 }, error: false, fromCache: false });
  assert.equal(live.headerStatus(), "En ligne");
  assert.ok(!live.freshBadgeText().includes("Photo mesurée à"), "pastille courte : pas de « mesurée à HH:MM:SS »");
  assert.ok(script.includes("hydrateCachedSnapshot()){state.fromCache=true"), "hydratation étiquetée absente de l'init");
  assert.ok(script.includes('cd.style.fontFamily="inherit"'), "correctif 8 : la ligne d'attente ne doit plus être en monospace coupée");
});

/* ============ Synchro maligne ============ */
const syncCode = slice(script, "function firstSuccess", "function fieldVal");
function makeSync() {
  const timers = new Map();
  let nextId = 1;
  const fakeSetTimeout = (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; };
  const fakeClearTimeout = (id) => { timers.delete(id); };
  const doc = { hidden: false, addEventListener() {} };
  const state = { data: null, imported: false, loading: false, error: false,
    refreshSec: 30, lastError: "", cF: { q: "banque", direction: "all", status: "all", period: "today" } };
  let renders = 0, srcMode = { kind: "ok", fixture: null };
  const fetchSnapshot = () => srcMode.kind === "ok"
    ? Promise.resolve(srcMode.fixture) : Promise.reject(new Error("réseau coupé"));
  const api = new Function(
    "state", "fetchSnapshot", "render", "noteReg", "recordPhoto", "cacheSnapshot",
    "location", "document", "setTimeout", "clearTimeout",
    syncCode + ";return{load,startRefreshTimer,onVisibility,syncDelay,fails:()=>syncFails,timer:()=>refreshTimer}"
  )(state, fetchSnapshot, () => { renders++; }, () => {}, () => {}, () => {},
    { hostname: "good-one-live.vercel.app" }, doc, fakeSetTimeout, fakeClearTimeout);
  return { api, state, timers, doc, renders: () => renders,
    setSrc: (kind, fixture) => { srcMode = { kind, fixture }; } };
}
const photo = (t, bal) => ({ measuredAt: t, balance: bal, account: { registered: true }, dids: [], cdr: { total: 0 } });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test("synchro : photo inchangée = aucun re-rendu, filtres intacts; photo neuve = un re-rendu", async () => {
  const s = makeSync();
  s.setSrc("ok", photo("2026-12-11T18:00:00-05:00", 9.35));
  await s.api.load(); await flush();
  assert.equal(s.state.data.measuredAt, "2026-12-11T18:00:00-05:00");
  const r1 = s.renders();
  assert.ok(r1 >= 1, "premier chargement rendu");
  assert.ok(s.state.lastOk instanceof Date, "lastOk posé après succès");
  await s.api.load(); await flush();
  assert.equal(s.renders(), r1, "même measuredAt : aucun re-rendu");
  assert.deepEqual(s.state.cF, { q: "banque", direction: "all", status: "all", period: "today" },
    "les filtres Appels survivent à la synchro");
  s.setSrc("ok", photo("2026-12-11T18:02:00-05:00", 9.34));
  await s.api.load(); await flush();
  assert.equal(s.renders(), r1 + 1, "measuredAt avancé : exactement un re-rendu de plus");
  assert.equal(s.state.data.balance, 9.34);
});

test("synchro : échec = dernier état conservé et daté, backoff ×2 plafonné, retour à la normale", async () => {
  const s = makeSync();
  s.setSrc("ok", photo("2026-12-11T18:00:00-05:00", 9.35));
  await s.api.load(); await flush();
  assert.equal(s.api.syncDelay(), 30);
  s.setSrc("err");
  await s.api.load(); await flush();
  assert.equal(s.state.error, true);
  assert.equal(s.state.data.measuredAt, "2026-12-11T18:00:00-05:00", "l'état connu est conservé en échec");
  assert.equal(s.api.fails(), 1);
  assert.equal(s.api.syncDelay(), 60, "backoff ×2 après 1 échec");
  await s.api.load(); await flush();
  assert.equal(s.api.syncDelay(), 120, "backoff ×4 après 2 échecs");
  await s.api.load(); await s.api.load(); await s.api.load(); await flush();
  assert.equal(s.api.syncDelay(), 300, "backoff plafonné à 300 s");
  s.setSrc("ok", photo("2026-12-11T18:00:00-05:00", 9.35));
  await s.api.load(); await flush();
  assert.equal(s.state.error, false);
  assert.equal(s.api.fails(), 0, "un succès réinitialise le backoff");
  assert.equal(s.api.syncDelay(), 30);
});

test("synchro : page cachée = pause; retour = reprise immédiate", async () => {
  const s = makeSync();
  s.setSrc("ok", photo("2026-12-11T18:00:00-05:00", 9.35));
  await s.api.load(); await flush();
  s.api.startRefreshTimer();
  assert.ok(s.api.timer() != null, "minuteur armé page visible");
  const armed = [...s.timers.values()][0];
  assert.equal(armed.ms, 30000, "délai = intervalle réglé (30 s)");
  s.doc.hidden = true;
  s.api.onVisibility();
  assert.equal(s.api.timer(), null, "page cachée : minuteur coupé");
  s.doc.hidden = false;
  const before = s.renders();
  s.api.onVisibility(); await flush();
  assert.ok(s.api.timer() != null, "retour visible : minuteur réarmé");
  assert.ok(s.renders() >= before, "retour visible : rechargement déclenché sans perte d'état");
  assert.equal(s.state.data.measuredAt, "2026-12-11T18:00:00-05:00");
  assert.ok(script.includes("Pas de WS/SSE"), "le choix sans WebSocket/SSE doit être documenté dans le code");
  assert.ok(script.includes('id="sync-text"') || script.includes("syncLineHTML()"), "indicateur de synchro présent dans le héros");
});

/* ============ P5-2 : « Tout vérifier » (module checkup.js) ============ */
test("P5-2 : verdicts en phrases par système, rendus dans l'emplacement du héros", async () => {
  const slot = { innerHTML: "" };
  const win = {};
  const state = { data: { account: { registered: true }, measuredAt: "2026-12-11T18:00:00-05:00", balance: 9.35 },
    error: false, thresholds: { balance: 5 } };
  const api = new Function(
    "window", "document", "state", "load", "publicAction", "regLineOf", "downSince",
    "photoStale", "ageText", "hmsOf", "hms", "money", "esc",
    checkupSrc + ";return window.GWCheckup"
  )(win, { getElementById: () => slot }, state, async () => {},
    async () => ({ configured: true, connectionEnabled: true, phoneOpen: true }),
    () => "ca.voip.ms · POP 105 · UDP", () => null, () => false,
    () => "il y a 1 min", () => "18 h 00 min 00 s", () => "18 h 00",
    (v) => Number(v).toFixed(2).replace(".", ",") + " $", esc);
  assert.equal(typeof api.run, "function");
  assert.equal(typeof api.mount, "function");
  await api.run();
  for (const frag of ["Site : joint en", "Ligne : enregistrée", "Données : photo de",
    "Solde : 9,35", "Téléphone : prêt, connexion active"])
    assert.ok(slot.innerHTML.includes(frag), "verdict absent : " + frag + " — " + slot.innerHTML);
  assert.equal((slot.innerHTML.match(/class="pill /g) || []).length, 5, "cinq verdicts affichés");
});

/* ============ P5-3 : « Mes gens » ============ */
const peopleCode = slice(script, "const peopleMap", "function callOther");
function makePeople(initial) {
  const store = {};
  const win = {};
  const state = { people: initial };
  const api = new Function("state", "window", "lsSet", "LS_PEOPLE", "prompt", "render",
    peopleCode + ";return{mesGensName,namePrompt,peopleMap}")(
    state, win, (k, v) => { store[k] = v; }, "goodone.people",
    () => null, () => {});
  return { api, state, win, store };
}
test("P5-3 : mesGensName résout 10 et 11 chiffres, GWMesGens exposé en lecture", () => {
  const { api, win } = makePeople({ "5145551234": "Maman" });
  assert.equal(api.mesGensName("5145551234"), "Maman");
  assert.equal(api.mesGensName("15145551234"), "Maman", "le préfixe 1 doit retomber sur la clé à 10 chiffres");
  assert.equal(api.mesGensName("4385559999"), "");
  assert.equal(api.mesGensName(""), "");
  assert.deepEqual(win.GWMesGens, { "5145551234": "Maman" }, "le global lu par le module téléphone");
});

test("P5-3 : nommer et effacer un numéro persiste dans goodone.people", () => {
  const store = {};
  const win = {};
  const state = { people: {} };
  let answer = "  Bob  ";
  const api = new Function("state", "window", "lsSet", "LS_PEOPLE", "prompt", "render",
    peopleCode + ";return{mesGensName,namePrompt}")(
    state, win, (k, v) => { store[k] = v; }, "goodone.people", () => answer, () => {});
  api.namePrompt("5145551234");
  assert.equal(api.mesGensName("5145551234"), "Bob", "le nom est rogné et actif tout de suite");
  assert.deepEqual(JSON.parse(store["goodone.people"]), { "5145551234": "Bob" });
  assert.deepEqual(win.GWMesGens, { "5145551234": "Bob" }, "GWMesGens suit les mises à jour");
  answer = "";
  api.namePrompt("5145551234");
  assert.equal(api.mesGensName("5145551234"), "", "nom vide = effacé");
  answer = null; // annulation : aucun changement
  api.namePrompt("5145551234");
  assert.equal(api.mesGensName("5145551234"), "");
});

test("P5-3 : le nom paraît dans les étiquettes d'activité et les lignes d'appels", () => {
  const actCode = slice(script, "function actNumber", "function activitySectionHTML");
  const state = { people: { "5145551234": "Maman" }, mask: false };
  const api = new Function("state", "esc", "maskNum", "window", "lsSet", "LS_PEOPLE", "prompt", "render",
    peopleCode + "\n" + actCode + ";return{actLabel}")(
    state, esc, (n) => n, {}, () => {}, "goodone.people", () => null, () => {});
  const ev = { kind: "call", direction: "inbound", callerid: "15145551234", destination: "8734730882" };
  assert.equal(api.actLabel(ev), "Maman", "l'activité doit afficher le nom, pas le numéro");
  assert.ok(script.includes('data-people="'), "les numéros portent la cible d'appui long");
  assert.ok(script.includes("[data-people]"), "l'appui long est branché");
});

/* ============ views.js : module des vues secondaires ============ */
test("views.js : se parse, expose GWViews, et l'Historique se rend", () => {
  assert.doesNotThrow(() => new Function(viewsSrc), "views.js ne se parse plus");
  const win = {};
  const state = { view: "historique", period: "tout", chart: "solde", mask: false, selected: null };
  const photosList = [
    { measuredAt: "2026-12-11T08:00:00-05:00", balance: 9.45, calls: 3, registered: true },
    { measuredAt: "2026-12-11T18:00:00-05:00", balance: 9.35, calls: 13, registered: true },
  ];
  const api = new Function(
    "window", "state", "esc", "parseDate", "periodPhotos", "measuredPhotos", "statsBlock",
    "archiveCount", "dayKeyOf", "hmOf", "hmsOf", "dayLabel", "money", "nf", "SC", "ES", "M13", "M12", "M14", "MF",
    viewsSrc + ";return window.GWViews"
  )(win, state, esc, parseDate, () => photosList, (ps) => ps, () => "<div>stats</div>",
    () => 0, () => "2026-12-11", (s) => "18 h 00", (s) => "18 h 00 min 00 s", () => "11 déc.", (v) => Number(v).toFixed(2) + " $",
    { format: (v) => String(Math.round(v)) },
    '<section class="card"><h2>', "</section>", 'class="muted" style="font-size:13px',
    'class="muted" style="font-size:12px', 'class="muted" style="font-size:14px',
    'class="mono" style="font-size:');
  assert.equal(typeof api.viewDetail, "function");
  assert.equal(typeof api.viewHistorique, "function");
  assert.equal(typeof api.chartSVG, "function");
  const out = api.viewHistorique();
  assert.ok(out.includes("Historique"), "titre de la vue absent");
  assert.ok(out.includes("Solde sur la période"), "bloc solde absent");
  assert.ok(out.includes("Min 9.35") && out.includes("Max 9.45"), "min/max calculés sur les photos : " + out.slice(0, 300));
  assert.ok(api.chartSVG(photosList, "solde").includes("<svg"), "le graphique SVG doit se rendre depuis le module");
  assert.ok(script.includes("window.GWViews.viewDetail()"), "le crochet Détail délègue au module");
  assert.ok(script.includes("window.GWViews.viewHistorique()"), "le crochet Historique délègue au module");
  assert.ok(script.includes("window.GWViews.chartSVG(allPs,mode)"), "le crochet graphique délègue au module");
});
