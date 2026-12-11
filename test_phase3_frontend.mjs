// Tests de la Phase 3 FRONTEND pour Good won :
// A. fil d'activité unifié (public_activity), B. Santé qualité × coût
// (public_health_qc), S1. disponibilité depuis l'historique LOCAL.
// Contrats RÉELS livrés par l'équipe backend (commits aa2e09fa,
// 88573d19) : voir les en-têtes de section dans index.html.
// Même patron que test_phase1/2 : extraction de tranches, stubs,
// aucun vrai DOM. Lancer : node --test test_phase3_frontend.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const slice = (from, to) => {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction impossible : " + from);
  return html.slice(a, b);
};
const parseDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const consts = (() => {
  const a = html.indexOf("const ST=("), b = html.indexOf("\n", html.indexOf("const MT="));
  assert.ok(a >= 0 && b > a, "bloc de constantes introuvable");
  return html.slice(a, b);
})();
const hmOf = (s) => { const d = parseDate(s); return d ? d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") : "—"; };
const dayLabel = (d) => (d ? "jeudi 11 décembre" : "");
const maskNum = (n) => String(n == null ? "" : n);
const dur = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
const money4 = (v) => Number(v || 0).toFixed(4) + " $";
const pct = (v) => v + " %";
const nf = { format: (v) => String(v) };

/* ============ Voie publique générique ============ */
const pubCode = slice("async function publicAction", "let activityLoadInFlight");
function makePub(fetchImpl) {
  return new Function("fetch", pubCode + ";return {publicAction}")(fetchImpl);
}

test("publicAction : enveloppe ok → result, action exacte, aucun mot de passe", async () => {
  let seen = null;
  const api = makePub(async (url, opts) => {
    seen = { url, opts };
    return { ok: true, json: async () => ({ ok: true, action: "public_activity", result: { events: [] } }) };
  });
  const res = await api.publicAction("public_activity", {});
  assert.deepEqual(res, { events: [] });
  const body = JSON.parse(seen.opts.body);
  assert.equal(body.action, "public_activity");
  assert.ok(!("X-Admin-Password" in (seen.opts.headers || {})), "aucun mot de passe envoyé");
});

test("publicAction : 502 {ok:false} et rejet réseau → null (jamais de données inventées)", async () => {
  const a502 = makePub(async () => ({ ok: false, status: 502, json: async () => ({ ok: false, error: "voipms_error" }) }));
  assert.equal(await a502.publicAction("public_activity", {}), null);
  const aOff = makePub(async () => { throw new Error("offline"); });
  assert.equal(await aOff.publicAction("public_health_qc", {}), null);
});

/* ============ A. Fil d'activité unifié ============ */
const actCode = consts + "\n" + slice("async function publicAction", "function validateImport");
function makeAct(state, fetchImpl) {
  return new Function(
    "state", "fetch", "render", "esc", "icon", "parseDate", "dayLabel", "hmOf", "maskNum", "dur", "money4", "savedViewsHTML",
    actCode + ";return {loadActivity,activitySectionHTML,activityRowHTML,actNumber,actPill}"
  )(state, fetchImpl, () => {}, esc, () => "", parseDate, dayLabel, hmOf, maskNum, dur, money4, () => "");
}
const actData = {
  periodDays: 7, from: "2026-12-05", to: "2026-12-11", total: 3, count: 3, truncated: false,
  events: [
    { kind: "call", date: "2026-12-11 12:31:00", direction: "inbound", status: "answered", cause: null, callerid: "5145551234", destination: "4388208491", description: "IN Montreal, QC", durationSeconds: 68, total: 0.018 },
    { kind: "call", date: "2026-12-11 11:02:00", direction: "outbound", status: "missed", cause: "Pas de réponse", callerid: "4388208491", destination: "5145559876", description: "Montreal, QC", durationSeconds: 0, total: 0 },
    { kind: "sms", date: "2026-12-11 12:56:47", direction: "inbound", status: "received", cause: null, did: "4388208491" },
  ],
};
const actState = (over) => Object.assign({ actF: { kind: "all" }, actD: null, actL: false, actE: "", views: [] }, over || {});

test("activité : le fil rend appels et SMS du contrat réel (statuts, cause, coût, durée)", () => {
  const out = makeAct(actState({ actD: actData }), async () => { throw new Error("x"); }).activitySectionHTML();
  assert.ok(out.includes("Activité — appels et SMS"), out);
  assert.ok(out.includes("5145551234"), "entrant : le numéro affiché est l'appelant");
  assert.ok(out.includes("Répondu") && out.includes("1:08") && out.includes("0.0180 $"), "durée et coût de l'appel répondu");
  assert.ok(out.includes("IN Montreal, QC"), "description de l'appel");
  assert.ok(out.includes("5145559876"), "sortant : le numéro affiché est la destination");
  assert.ok(out.includes("Sans réponse") && out.includes("Pas de réponse"), "statut manqué + cause en langage clair");
  assert.ok(out.includes('data-act-hist="5145559876"'), "action Historique du numéro sur la ligne sortante");
  assert.ok(out.includes("4388208491") && out.includes("Reçu"), "ligne SMS : DID + statut reçu");
  assert.ok(out.includes("3 événements") && out.includes("du 2026-12-05 au 2026-12-11"), "en-tête de période");
});

test("activité : un SMS ne montre JAMAIS de corps — même si un champ piège existe", () => {
  const piege = {
    kind: "sms", date: "2026-12-11 12:56:47", direction: "outbound", status: "sent", cause: null,
    did: "4388208491", message: "CODE-SECRET-9931", contact: "5145550000", detail: "CODE-SECRET-9931",
  };
  const out = makeAct(actState(), async () => { throw new Error("x"); }).activityRowHTML(piege);
  assert.ok(!out.includes("CODE-SECRET-9931"), "le corps d'un message ne doit jamais s'afficher");
  assert.ok(!out.includes("5145550000"), "un correspondant ne doit jamais s'afficher");
  assert.ok(out.includes("Envoyé") && out.includes("4388208491"), "DID et statut seulement");
  const src = slice("function activityRowHTML", "function activitySectionHTML");
  assert.ok(!src.includes(".message") && !src.includes("ev.contact") && !src.includes("ev.detail"),
    "le rendu SMS ne lit aucun champ de contenu");
});

test("activité : filtres Appels seulement / SMS seulement sur le fil chargé", () => {
  const api = makeAct(actState({ actD: actData }), async () => { throw new Error("x"); });
  const st = actState({ actD: actData, actF: { kind: "sms" } });
  const smsOnly = makeAct(st, async () => { throw new Error("x"); }).activitySectionHTML();
  assert.ok(smsOnly.includes("Reçu") && !smsOnly.includes("Répondu") && !smsOnly.includes("5145551234"), "SMS seulement");
  const callsOnly = makeAct(actState({ actD: actData, actF: { kind: "call" } }), async () => { throw new Error("x"); }).activitySectionHTML();
  assert.ok(callsOnly.includes("Répondu") && !callsOnly.includes("Reçu"), "appels seulement");
  const vide = makeAct(actState({ actD: { ...actData, events: [actData.events[2]] }, actF: { kind: "call" } }), async () => { throw new Error("x"); }).activitySectionHTML();
  assert.ok(vide.includes("Aucun événement pour ce filtre"), "filtre sans résultat = message honnête");
  assert.ok(api.activitySectionHTML().includes('data-act-kind="sms"'), "boutons de filtre présents");
});

test("activité : chargement, repli honnête si l'action manque, copie périmée signalée", () => {
  const charge = makeAct(actState(), async () => { throw new Error("x"); }).activitySectionHTML();
  assert.ok(charge.includes("Chargement…"));
  const absent = makeAct(actState({ actE: "Le fil d'activité n'est pas encore disponible côté serveur. Les appels restent consultables dans la vue Appels ci-dessus." }), async () => { throw new Error("x"); }).activitySectionHTML();
  assert.ok(absent.includes("pas encore disponible côté serveur") && absent.includes("data-act-retry"), "repli discret + réessayer");
  const stale = makeAct(actState({ actD: { ...actData, stale: true, staleReason: "voipms_error", cacheAgeSeconds: 120 } }), async () => { throw new Error("x"); }).activitySectionHTML();
  assert.ok(stale.includes("dernière copie connue"), "repli périmé étiqueté");
  const tronque = makeAct(actState({ actD: { ...actData, truncated: true, total: 812, count: 500 } }), async () => { throw new Error("x"); }).activitySectionHTML();
  assert.ok(tronque.includes("plafonné"), "plafond de 500 signalé");
});

test("activité : loadActivity branche public_activity et gère l'échec sans inventer", async () => {
  const st = actState();
  let seenAction = null;
  const api = makeAct(st, async (url, opts) => {
    seenAction = JSON.parse(opts.body).action;
    return { ok: true, json: async () => ({ ok: true, action: "public_activity", result: actData }) };
  });
  await api.loadActivity();
  assert.equal(seenAction, "public_activity");
  assert.equal(st.actD.total, 3);
  assert.equal(st.actE, "");
  const st2 = actState();
  await makeAct(st2, async () => ({ ok: false, status: 502, json: async () => ({ ok: false, error: "voipms_error" }) })).loadActivity();
  assert.equal(st2.actD, null);
  assert.ok(st2.actE.includes("pas encore disponible"), "échec = message honnête, zéro événement inventé");
});

/* ============ B. Santé qualité × coût ============ */
const qcCode = consts + "\n" + slice("async function loadHealthQc", "/* --- Phase 3 (S1)");
function makeQc(state, pubImpl) {
  return new Function(
    "state", "publicAction", "render", "esc", "pct", "nf", "money4", "maskNum",
    qcCode + ";return {loadHealthQc,healthQcHTML,hqcDest}"
  )(state, pubImpl, () => {}, esc, pct, nf, money4, maskNum);
}
const qcData = {
  periodDays: 30, from: "2026-11-11", to: "2026-12-11", count: 2,
  destinations: [
    { destination: "Montreal, QC", calls: 20, answered: 18, failed: 2, failureRatePct: 10.0, minutes: 31.5, totalCost: 0.62, avgCostPerCall: 0.031, watch: false },
    { destination: "Toronto, ON", calls: 10, answered: 5, failed: 5, failureRatePct: 50.0, minutes: 4.2, totalCost: 0.95, avgCostPerCall: 0.095, watch: true },
  ],
};
const qcState = (over) => Object.assign({ hqcD: null, hqcL: false, hqcE: "" }, over || {});

test("qualité×coût : tableau du contrat réel (destinations, failureRatePct, totalCost, avgCostPerCall)", () => {
  const out = makeQc(qcState({ hqcD: qcData }), async () => null).healthQcHTML();
  assert.ok(out.includes("Qualité × coût — par destination (30 jours)"), out);
  assert.ok(out.includes("Montreal, QC") && out.includes("Toronto, ON"));
  assert.ok(out.includes("10 %") && out.includes("50 %"), "taux d'échec affichés");
  assert.ok(out.includes("0.6200 $") && out.includes("0.9500 $"), "coûts totaux");
  assert.ok(out.includes("0.0950 $"), "coût moyen par appel");
  assert.ok(out.includes("2 destinations") && out.includes("du 2026-11-11 au 2026-12-11"));
});

test("qualité×coût : la ligne watch est mise en évidence avec la phrase claire", () => {
  const out = makeQc(qcState({ hqcD: qcData }), async () => null).healthQcHTML();
  assert.ok(out.includes("À surveiller"), "pastille watch");
  assert.ok(out.includes("rgba(251,113,133,.10)"), "ligne watch surlignée");
  assert.ok(out.includes("échoue souvent (50 % d'échecs) et coûte le plus cher"), "phrase de décision : " + out);
  const rowMtl = out.split("<tr").find((s) => s.includes("Montreal, QC")) || "";
  assert.ok(!rowMtl.includes("À surveiller") && !rowMtl.includes("rgba(251,113,133"), "Montréal n'est pas flaggée");
  const rowTor = out.split("<tr").find((s) => s.includes("Toronto, ON")) || "";
  assert.ok(rowTor.includes("À surveiller"), "Toronto est flaggée dans sa ligne");
});

test("qualité×coût : chargement, repli honnête, vide, loadHealthQc sur « destinations »", async () => {
  const charge = makeQc(qcState(), async () => null).healthQcHTML();
  assert.ok(charge.includes("Chargement…"));
  const absent = makeQc(qcState({ hqcE: "Le croisement qualité × coût n'est pas encore disponible côté serveur." }), async () => null).healthQcHTML();
  assert.ok(absent.includes("pas encore disponible côté serveur") && absent.includes("data-hqc-retry"));
  const vide = makeQc(qcState({ hqcD: { ...qcData, count: 0, destinations: [] } }), async () => null).healthQcHTML();
  assert.ok(vide.includes("Aucune destination sur la période"));
  const st = qcState();
  let seenAction = null;
  await makeQc(st, async (action) => { seenAction = action; return qcData; }).loadHealthQc();
  assert.equal(seenAction, "public_health_qc");
  assert.equal(st.hqcD.destinations.length, 2);
  const st2 = qcState();
  await makeQc(st2, async () => null).loadHealthQc();
  assert.equal(st2.hqcD, null);
  assert.ok(st2.hqcE.includes("pas encore disponible"));
});

/* ============ S1. Disponibilité — historique LOCAL ============ */
const upCode = consts + "\n" + slice("function localSeries", "/* Coûts (Lot B)");
function makeUp(state) {
  return new Function(
    "state", "parseDate", "esc", "pct", "fmtDur", "dayLabel",
    upCode + ";return {localSeries,localUptime,localUptimeHTML}"
  )(state, parseDate, esc, pct,
    (ms) => { const m = Math.max(1, Math.round(ms / 6e4)); return m < 60 ? m + " min" : (m / 60 | 0) + " h " + ("0" + m % 60).slice(-2); },
    dayLabel);
}
const END = "2026-12-11T14:00:00-05:00";
// Photos aux 30 min sur 8 jours; chute A : 2 h dans les dernières
// 24 h (END-5 h → END-3 h); chute B : 1 h il y a 3 jours.
function localSeriesFixture() {
  const end = parseDate(END).getTime();
  const rows = [];
  for (let t = end - 8 * 86400e3; t <= end; t += 30 * 6e4) {
    const ago = end - t;
    const down = (ago <= 5 * 3600e3 && ago > 3 * 3600e3) || (ago <= 73 * 3600e3 && ago > 72 * 3600e3);
    rows.push({ measuredAt: new Date(t).toISOString(), registered: !down, balance: 9.38 });
  }
  return rows;
}

test("dispo locale : calculs 24 h / 7 j sur historique fictif avec chutes connues", () => {
  const rows = localSeriesFixture();
  const st = { localPhotos: rows, data: { measuredAt: rows[rows.length - 1].measuredAt, account: { registered: true } } };
  const api = makeUp(st);
  assert.equal(api.localSeries().length, rows.length, "déduplication photo courante incluse");
  const u = api.localUptime();
  assert.ok(u && u.w24 && u.w7, "les deux fenêtres sont calculables");
  assert.ok(Math.abs(u.w24.p - (22 / 24) * 100) < 0.6, "24 h : 2 h tombées → " + u.w24.p);
  assert.equal(u.w24.f, 1);
  assert.equal(u.w24.d, 2 * 3600e3);
  assert.equal(u.w7.f, 2, "deux chutes en 7 j");
  assert.equal(u.w7.d, 3 * 3600e3, "3 h tombées en 7 j");
  assert.ok(Math.abs(u.w7.p - (165 / 168) * 100) < 0.6, "7 j : " + u.w7.p);
  assert.equal(u.n, rows.length);
  assert.equal(u.since, rows[0].measuredAt);
});

test("dispo locale : historique mince = ce qui est calculable, étiquette de couverture honnête", () => {
  const rows = [
    { measuredAt: "2026-12-11T13:00:00-05:00", registered: true },
    { measuredAt: "2026-12-11T13:30:00-05:00", registered: true },
    { measuredAt: "2026-12-11T14:00:00-05:00", registered: true },
  ];
  const api = makeUp({ localPhotos: rows, data: null });
  const u = api.localUptime();
  assert.ok(u, "assez pour un calcul partiel");
  assert.equal(u.w24, null, "1 h de recul ne fait pas une fenêtre 24 h");
  assert.equal(u.w7, null);
  const out = api.localUptimeHTML();
  assert.ok(out.includes("Calculé sur 3 photos locales depuis le"), "étiquette de couverture : " + out);
  assert.ok(out.includes("Recul insuffisant pour la fenêtre 24 h"), "limite dite, pas cachée");
  assert.ok(out.includes("ce navigateur seulement"));
});

test("dispo locale : aucun historique = message honnête, aucun chiffre", () => {
  const api = makeUp({ localPhotos: [], data: null });
  assert.equal(api.localUptime(), null);
  const out = api.localUptimeHTML();
  assert.ok(out.includes("Pas encore d'historique local"), out);
  assert.ok(!out.includes("100 %") && !out.includes("En ligne · 24 h"), "aucun pourcentage inventé");
});

test("dispo locale : le bloc complet affiche %, chutes et temps tombé", () => {
  const rows = localSeriesFixture();
  const out = makeUp({ localPhotos: rows, data: { measuredAt: rows[rows.length - 1].measuredAt, account: { registered: true } } }).localUptimeHTML();
  assert.ok(out.includes("Disponibilité de la ligne — historique local"), out);
  assert.ok(out.includes("Chutes · 7 j") && out.includes(">2<"), "nombre de chutes");
  assert.ok(out.includes("Temps désenregistré : 24 h 2 h 00 · 7 j 3 h 00"), "durées totales : " + out);
  assert.ok(out.includes("Calculé sur " + rows.length + " photos locales depuis le"));
});

/* ============ Câblage ============ */
test("câblage : segment Appels|Activité, blocs Santé, gestionnaires, vues du fil", () => {
  const appels = slice("function viewAppels()", "function healthOf");
  assert.ok(appels.includes('data-atab="') && appels.includes('["appels","Appels"],["activite","Activité"]'), "segment absent");
  assert.ok(appels.includes("activitySectionHTML()"), "section activité non branchée");
  assert.ok(appels.includes('savedViewsHTML("calls")'), "la vue Appels d'origine est intacte");
  const sante = slice("function viewSante()", "function csvCell");
  assert.ok(sante.includes("healthQcHTML()") && sante.includes("localUptimeHTML()"), "blocs Santé non branchés");
  for (const attr of ["[data-atab]", "[data-act-kind]", "[data-act-hist]", "[data-act-retry]", "[data-hqc-retry]", "[data-aview]", "[data-aview-x]"])
    assert.ok(html.includes(attr), "gestionnaire absent : " + attr);
  assert.ok(html.includes('saveView==="activity"'), "branche d'enregistrement de vue du fil absente");
  assert.ok(html.includes("reloadActivity()") && html.includes("loadHealthQc()"), "déclencheurs de chargement absents du rendu");
});

test("vues sauvegardées : attributs exacts data-aview/data-cview (pas de double préfixe)", () => {
  const fwCode = slice("const SIMPLE_CARDS=", "function callStatusKey");
  const mk = (state) => new Function("state", "esc", fwCode + ";return {savedViewsHTML}")(state, esc);
  const st = { views: [
    { n: "SMS seulement", c: "activity", f: { kind: "sms" } },
    { n: "Manqués", c: "calls", f: {}, s: 20 },
  ] };
  const fw = mk(st);
  const ha = fw.savedViewsHTML("activity");
  assert.ok(ha.includes(' data-aview="0"'), "puce du fil cliquable : " + ha);
  assert.ok(ha.includes('data-save-view="activity"'));
  const hc = fw.savedViewsHTML("calls");
  assert.ok(hc.includes(' data-cview="1"'), "puce Appels cliquable : " + hc);
  assert.ok(!ha.includes("data-data-") && !hc.includes("data-data-"), "double préfixe data- corrigé");
});

test("le bloc <script> entier se parse sans erreur", () => {
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, "bloc script introuvable");
  assert.doesNotThrow(() => new Function(m[1]), "le script ne se parse plus");
  assert.equal((html.match(/<script>/g) || []).length, 1, "index.html garde UN bloc <script> inline");
});
