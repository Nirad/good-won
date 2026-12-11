// Tests de la Phase 2 PRODUIT (frontend) pour Good won :
// fix chutes (dernier état connu), carte SMS publique, Personnaliser,
// recherche Numéros (index.html) + exports CSV, vues SMS, pagination
// SMS, actions rapides (admin.js).
// Même patron que test_phase1.mjs / test_admin_module.mjs :
// extraction de tranches, stubs, aucun vrai DOM.
// Lancer : node --test test_phase2.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const mod = readFileSync(new URL("./admin.js", import.meta.url), "utf8");
const slice = (from, to) => {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction impossible : " + from);
  return html.slice(a, b);
};
const sliceMod = (from, to) => {
  const a = mod.indexOf(from), b = mod.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction module impossible : " + from);
  return mod.slice(a, b);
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

/* ============ Item 1 : fix chutes — dernier état connu ============ */
const regCode = slice("function noteReg", "/* --- 6. Views");
function makeReg(ls, photosList) {
  const store = Object.assign({}, ls);
  const lsGet = (k) => (k in store ? store[k] : null);
  const lsSet = (k, v) => { store[k] = String(v); };
  const lsJSON = (k, fb) => { try { const v = lsGet(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } };
  const photos = () => photosList;
  const measuredPhotos = (ps) => ps.filter((p) => !p.archive);
  return new Function(
    "lsSet", "lsJSON", "LS_LASTREG", "photos", "measuredPhotos", "parseDate",
    regCode + ";return {noteReg,lastRegKnown,downSince,regLineOf}"
  )(lsSet, lsJSON, "goodone.lastReg", photos, measuredPhotos, parseDate);
}

test("chutes : noteReg conserve le dernier état complet, jamais un état tombé", () => {
  const r = makeReg({}, []);
  r.noteReg({ account: { registered: true, server: "ca.voip.ms", pop: "105", protocol: "UDP", clientApp: "Acrobits", registerNext: "2026-12-11 13:56:52" } });
  assert.deepEqual(r.lastRegKnown(), { server: "ca.voip.ms", pop: "105", protocol: "UDP", clientApp: "Acrobits", registerNext: "2026-12-11 13:56:52" });
  r.noteReg({ account: { registered: false, server: "", pop: "", protocol: "", clientApp: "", registerNext: "" } });
  assert.equal(r.lastRegKnown().server, "ca.voip.ms", "un état tombé ne doit pas écraser le connu");
  r.noteReg({ account: { registered: true, server: "" } });
  assert.equal(r.lastRegKnown().server, "ca.voip.ms", "un état enregistré sans serveur ne remplace rien");
});

test("chutes : lastRegKnown vaut null sans rien de conservé", () => {
  assert.equal(makeReg({}, []).lastRegKnown(), null);
  assert.equal(makeReg({ "goodone.lastReg": "{cassé" }, []).lastRegKnown(), null);
});

test("chutes : downSince = première photo tombée de la séquence courante", () => {
  const P = (t, reg) => ({ measuredAt: t, registered: reg });
  const r = makeReg({}, [
    P("2026-12-11T13:40:00-05:00", true),
    P("2026-12-11T13:42:00-05:00", true),
    P("2026-12-11T13:44:00-05:00", false),
    P("2026-12-11T13:46:00-05:00", false),
  ]);
  assert.equal(r.downSince().getTime(), parseDate("2026-12-11T13:44:00-05:00").getTime());
  const r2 = makeReg({}, [P("2026-12-11T13:44:00-05:00", false), P("2026-12-11T13:46:00-05:00", true)]);
  assert.equal(r2.downSince(), null, "ligne revenue : pas de chute en cours");
  const r3 = makeReg({}, [P("2026-12-11T13:44:00-05:00", false)]);
  assert.equal(r3.downSince().getTime(), parseDate("2026-12-11T13:44:00-05:00").getTime());
});

test("chutes : regLineOf assemble sans morceaux vides", () => {
  const r = makeReg({}, []);
  assert.equal(r.regLineOf({ server: "ca.voip.ms", pop: "105", protocol: "UDP" }), "ca.voip.ms · POP 105 · UDP");
  assert.equal(r.regLineOf({ server: "ca.voip.ms" }), "ca.voip.ms");
  assert.equal(r.regLineOf({}), "");
});

/* Rendu du héros avec les vraies fonctions de chute */
const apercuCode = consts + "\n" + regCode + "\n" + slice("function viewApercu()", "function statusPill");
function makeApercu(state, ls, photosList) {
  const store = Object.assign({}, ls);
  const lsGet = (k) => (k in store ? store[k] : null);
  const lsSet = (k, v) => { store[k] = String(v); };
  const lsJSON = (k, fb) => { try { const v = lsGet(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } };
  return new Function(
    "state", "esc", "icon", "parseDate", "hms", "hmsOf", "hmOf", "money", "nf", "pct",
    "maskAcct", "lsSet", "lsJSON", "LS_LASTREG",
    "periodPhotos", "photos", "stats", "measuredPhotos", "archiveCount", "dayKeyOf",
    "alertBandHTML", "showCard", "segModeHTML", "freshBadgeHTML", "statsBlock",
    "billingShort", "forecastText", "chartSVG", "numberCard",
    apercuCode + ";return viewApercu"
  )(
    state, esc, () => "", parseDate,
    (d) => (d ? d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") + " min " + String(d.getSeconds()).padStart(2, "0") + " s" : "—"),
    (s) => { const d = parseDate(s); return d ? d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") + " min " + String(d.getSeconds()).padStart(2, "0") + " s" : "—"; },
    (s) => { const d = parseDate(s); return d ? d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") : "—"; },
    (v) => Number(v).toFixed(2) + " $", { format: (v) => String(Math.round(v)) }, (v) => v + " %",
    (v) => String(v == null ? "" : v), lsSet, lsJSON, "goodone.lastReg",
    () => photosList, () => photosList, () => ({ disp: 100 }), (ps) => ps.filter((p) => !p.archive), () => 0, () => "2026-12-11",
    () => "", (id) => id === "hero", () => "", () => "", () => "",
    () => "10 déc.", () => "≈ 20 jours.", () => "", () => ""
  );
}
const hmsStr = (iso) => { const d = parseDate(iso); return d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") + " min " + String(d.getSeconds()).padStart(2, "0") + " s"; };
const downData = (over) => Object.assign({
  measuredAt: "2026-12-11T13:46:00-05:00", balance: 9.3865,
  account: { registered: false, server: "", pop: "", protocol: "", clientApp: "", sipAccount: "589344", registerNext: "" },
  dids: [], cdr: { total: 0, answered: 0, inbound: 0, outbound: 0, minutes: 0, cost: 0, failed: 0, noAnswer: 0, busy: 0 },
  recentCalls: [],
}, over || {});

test("chutes : héros tombé AVEC état connu — grisé, étiqueté, « désenregistré depuis »", () => {
  const ls = { "goodone.lastReg": JSON.stringify({ server: "ca.voip.ms", pop: "105", protocol: "UDP", clientApp: "Acrobits SIPIS", registerNext: "2026-12-11 13:56:52" }) };
  const photosList = [
    { measuredAt: "2026-12-11T13:42:00-05:00", registered: true },
    { measuredAt: "2026-12-11T13:44:00-05:00", registered: false },
    { measuredAt: "2026-12-11T13:46:00-05:00", registered: false },
  ];
  const out = makeApercu({ data: downData(), mode: "complet", cards: null, chart: "solde" }, ls, photosList)();
  assert.ok(out.includes("Non enregistré"), out);
  assert.ok(out.includes("dernier état connu"), "étiquette absente : " + out);
  assert.ok(out.includes("ca.voip.ms · POP 105 · UDP"), "dernier état non affiché : " + out);
  assert.ok(out.includes("opacity:.55"), "état connu pas grisé");
  assert.ok(out.includes("Désenregistré depuis " + hmsStr("2026-12-11T13:44:00-05:00")), "heure de chute absente : " + out);
  assert.ok(out.includes("Dernier renouvellement connu"), "libellé renouvellement absent");
  assert.ok(!out.includes("· POP  ·"), "case vide POP encore présente");
});

test("chutes : héros tombé SANS état connu — « Non enregistré » seul, aucune case vide", () => {
  const out = makeApercu({ data: downData(), mode: "complet", cards: null, chart: "solde" }, {}, [
    { measuredAt: "2026-12-11T13:46:00-05:00", registered: false },
  ])();
  assert.ok(out.includes("Non enregistré"));
  assert.ok(!out.includes("dernier état connu"), "rien d'inventé ne doit s'afficher");
  assert.ok(!out.includes("· POP"), "case vide POP encore présente : " + out);
  assert.ok(out.includes("Désenregistré depuis " + hmsStr("2026-12-11T13:46:00-05:00")));
});

test("chutes : héros enregistré — état courant, aucune mention de chute", () => {
  const data = downData({ account: { registered: true, server: "ca.voip.ms", pop: "105", protocol: "UDP", clientApp: "Acrobits SIPIS", sipAccount: "589344", registerNext: "2026-12-11 13:56:52" } });
  const out = makeApercu({ data, mode: "complet", cards: null, chart: "solde" }, {}, [
    { measuredAt: "2026-12-11T13:46:00-05:00", registered: true },
  ])();
  assert.ok(out.includes("Enregistré"));
  assert.ok(out.includes("ca.voip.ms · POP 105 · UDP"));
  assert.ok(!out.includes("dernier état connu") && !out.includes("Désenregistré depuis"));
});

test("chutes : câblage — noteReg à l'application des photos, tick lit le connu", () => {
  assert.ok(html.includes("noteReg(state.data)"), "noteReg non appelé dans applySnapshot");
  const tick = slice("function tick()", "async function fetchSnapshot");
  assert.ok(tick.includes("lastRegKnown()"), "tick ne lit pas le dernier état connu");
});

/* ============ Item 2 : carte SMS publique (compteurs seulement) ============ */
const fw2Code = slice("const SIMPLE_CARDS=", "function callStatusKey");
test("cartes : la carte SMS est une carte client (Simple) et suit les préférences en Complet", () => {
  const mk = (state) => new Function("state", fw2Code + ";return {isSimple,showCard}")(state);
  const simple = mk({ mode: "simple", cards: null });
  assert.equal(simple.showCard("sms"), true, "SMS visible en Mode Simple");
  assert.equal(simple.showCard("chart"), false);
  const complet = mk({ mode: "complet", cards: null });
  assert.equal(complet.showCard("sms"), true);
  const choisi = mk({ mode: "complet", cards: ["hero", "solde"] });
  assert.equal(choisi.showCard("sms"), false, "préférence de cartes respectée");
  assert.equal(choisi.showCard("solde"), true);
  const simpleChoisi = mk({ mode: "simple", cards: ["hero", "solde"] });
  assert.equal(simpleChoisi.showCard("sms"), false, "même masquée par choix en Simple");
  assert.equal(simpleChoisi.showCard("numeros"), false);
});

const smsCode = consts + "\n" + slice("async function loadSmsMeta", "/* --- 6. Views");
function makeSms(state, fetchImpl) {
  return new Function(
    "state", "fetch", "render", "esc", "parseDate", "dayLabel", "hmOf", "maskNum",
    smsCode + ";return {loadSmsMeta,smsCardHTML}"
  )(state, fetchImpl, () => {}, esc, parseDate,
    (d) => (d ? "jeudi 11 décembre" : ""), (s) => { const d = parseDate(s); return d ? "12 h 56" : "—"; },
    (n) => String(n || ""));
}
const metaContrat = {
  periodDays: 30, from: "2026-11-11", to: "2026-12-11",
  total: 21, inbound: 10, outbound: 11, lastSmsAt: "2026-12-11 12:56:47",
  byDid: [
    { did: "4388208491", inbound: 1, outbound: 0, total: 1, lastSmsAt: "2026-12-10 19:10:59" },
    { did: "8734730882", inbound: 9, outbound: 11, total: 20, lastSmsAt: "2026-12-11 12:56:47" },
  ],
};

test("SMS public : la carte rend les compteurs du contrat, par numéro", () => {
  const st = { smsMeta: metaContrat, smsMetaBusy: false, smsMetaErr: false, view: "apercu" };
  const out = makeSms(st, async () => { throw new Error("fetch ne doit pas partir au rendu"); }).smsCardHTML();
  assert.ok(out.includes("Messages — SMS"), out);
  assert.ok(out.includes(">21<") && out.includes(">10<") && out.includes(">11<"), "compteurs globaux : " + out);
  assert.ok(out.includes("4388208491") && out.includes("8734730882"), "détail par numéro");
  assert.ok(out.includes("Dernier SMS"), "date du dernier SMS");
  assert.ok(out.includes("derrière le mot de passe"), "mention honnête du contenu protégé");
});

test("SMS public : aucun champ de contenu ne peut fuir par la carte", () => {
  const piege = Object.assign({}, metaContrat, { message: "CODE-SECRET-4829", contact: "5145550000" });
  const st = { smsMeta: piege, smsMetaBusy: false, smsMetaErr: false, view: "apercu" };
  const out = makeSms(st, async () => { throw new Error("x"); }).smsCardHTML();
  assert.ok(!out.includes("CODE-SECRET-4829"), "le corps d'un message ne doit jamais s'afficher");
  assert.ok(!out.includes("5145550000"), "un correspondant ne doit jamais s'afficher");
  const src = slice("async function loadSmsMeta", "/* --- 6. Views");
  assert.ok(!src.includes(".message"), "le code de la carte ne lit aucun champ message");
});

test("SMS public : chargement, échec masqué, copie périmée signalée", () => {
  const charge = makeSms({ smsMeta: null, smsMetaBusy: true, smsMetaErr: false, view: "apercu" }, async () => { throw new Error("x"); });
  assert.ok(charge.smsCardHTML().includes("Chargement des compteurs"));
  const echec = makeSms({ smsMeta: null, smsMetaBusy: false, smsMetaErr: true, view: "apercu" }, async () => { throw new Error("x"); });
  assert.equal(echec.smsCardHTML(), "", "échec = carte masquée, aucun chiffre inventé");
  const stale = makeSms({ smsMeta: Object.assign({}, metaContrat, { stale: true, staleReason: "réseau" }), smsMetaBusy: false, smsMetaErr: false, view: "apercu" }, async () => { throw new Error("x"); });
  assert.ok(stale.smsCardHTML().includes("dernière copie connue"));
});

test("SMS public : loadSmsMeta appelle public_sms_meta sans mot de passe", async () => {
  const st = { smsMeta: null, smsMetaBusy: false, smsMetaErr: false, view: "apercu" };
  let seen = null;
  const api = makeSms(st, async (url, opts) => {
    seen = { url, opts };
    return { ok: true, json: async () => ({ ok: true, result: metaContrat }) };
  });
  await api.loadSmsMeta();
  assert.equal(st.smsMeta.total, 21);
  assert.equal(st.smsMetaErr, false);
  const body = JSON.parse(seen.opts.body);
  assert.equal(body.action, "public_sms_meta");
  assert.ok(!("X-Admin-Password" in (seen.opts.headers || {})), "aucun mot de passe envoyé");
  const st2 = { smsMeta: null, smsMetaBusy: false, smsMetaErr: false, view: "apercu" };
  await makeSms(st2, async () => ({ ok: false, json: async () => ({}) })).loadSmsMeta();
  assert.equal(st2.smsMetaErr, true);
  assert.equal(st2.smsMeta, null);
});

test("SMS public : câblage — carte dans l'Aperçu et déclencheur au rendu", () => {
  const view = slice("function viewApercu()", "function statusPill");
  assert.ok(view.includes('showCard("sms")') && view.includes("smsCardHTML()"), "carte SMS absente de l'Aperçu");
  assert.ok(html.includes('loadSmsMeta()'), "déclencheur loadSmsMeta absent du rendu");
});

/* ============ Item 3 : exports CSV SMS et transactions (Admin) ============ */
function makeHandler(state, smsF, results) {
  const calls = [], downloads = [];
  const code = sliceMod("function handleAdminAction", "window.GWAdmin");
  const fn = new Function(
    "state", "smsF", "voipmsCall", "downloadFile", "render", "lsSet", "LS_SMSF",
    "loadSms", "vLoad", "fieldVal", "fmtNum", "audit", "ssDel", "SS_PWD",
    "voipmsInit", "exportData", "testData", "copyLink", "handlePin", "clearAdminSettings",
    code + ";return handleAdminAction"
  )(
    state, smsF,
    async (action, params) => { calls.push({ action, params }); return results[action] || null; },
    (name, content, type) => downloads.push({ name, content, type }),
    () => {}, () => {}, "goodone.smsF",
    () => {}, () => {}, () => "", (n) => String(n || ""), () => {}, () => {}, "goodone.adminPassword",
    () => ({}), () => {}, () => {}, () => {}, () => {}, () => {}
  );
  return { fn, calls, downloads };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

test("CSV admin : boutons d'export présents dans les sections SMS et Transactions", () => {
  const sec = sliceMod("function voipmsSection()", "function viewAdminImpl()");
  const iSms = sec.indexOf("voipms-sms-csv"), iVm = sec.indexOf("Messagerie vocale");
  assert.ok(iSms > 0 && iSms < iVm, "bouton CSV SMS absent de la section SMS");
  const iTr = sec.indexOf("voipms-transactions-csv"), iCfg = sec.indexOf("Configuration (lecture seule)");
  assert.ok(iTr > 0 && iTr < iCfg, "bouton CSV transactions absent de la section Transactions");
});

test("CSV admin : l'export SMS envoie format=csv avec les filtres appliqués et télécharge l'enveloppe", async () => {
  const state = { voipms: { msg: "" }, data: null, audit: [] };
  const smsF = { did: "4388208491", q: "code", days: 30, page: 1, size: 20 };
  const { fn, calls, downloads } = makeHandler(state, smsF, {
    sms: { csv: "date,direction\n2026-12-11,entrant", count: 3, total: 3, truncated: false, from: "2026-11-11", to: "2026-12-11" },
  });
  fn("voipms-sms-csv", {});
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "sms");
  assert.equal(calls[0].params.format, "csv");
  assert.equal(calls[0].params.days, 30);
  assert.equal(calls[0].params.query, "code");
  assert.equal(calls[0].params.did, "4388208491");
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, "sms-filtres.csv");
  assert.ok(downloads[0].content.includes("date,direction"));
  assert.ok(state.voipms.msg.includes("3 lignes"), state.voipms.msg);
  assert.ok(!state.voipms.msg.includes("tronqué"));
});

test("CSV admin : plafond signalé quand l'export SMS est tronqué", async () => {
  const state = { voipms: { msg: "" }, data: null, audit: [] };
  const { fn } = makeHandler(state, { did: "", q: "", days: 90, page: 1, size: 20 }, {
    sms: { csv: "date\n", count: 5000, total: 8123, truncated: true, from: "", to: "" },
  });
  fn("voipms-sms-csv", {});
  await flush();
  assert.ok(state.voipms.msg.includes("tronqué à 5 000"), state.voipms.msg);
});

/* ============ Item 4 : vues sauvegardées SMS ============ */
test("vues SMS : puces câblées dans la section SMS et pont GWAdmin exposé", () => {
  const sec = sliceMod("function voipmsSection()", "function viewAdminImpl()");
  assert.ok(sec.includes('savedViewsHTML("sms")'), "puces de vues absentes de la section SMS");
  assert.ok(mod.includes("smsViewFilters:smsViewFilters") && mod.includes("applySmsView:applySmsView"),
    "GWAdmin n'expose pas le pont des vues SMS");
  assert.ok(html.includes("[data-sview]") && html.includes("[data-sview-x]"),
    "délégation des puces SMS absente de la page");
  assert.ok(html.includes('saveView==="sms"'), "branche d'enregistrement SMS absente");
});

test("vues SMS : smsViewFilters copie, applySmsView applique et recharge", () => {
  const decl = sliceMod("let smsF=", "\n");
  const fns = sliceMod("function smsViewFilters", "function vLoad");
  const lsCalls = [];
  let loads = 0;
  const api = new Function(
    "lsJSON", "LS_SMSF", "lsSet", "loadSms",
    decl + "\n" + fns + ";return {get:()=>smsF,smsViewFilters,applySmsView}"
  )(() => ({}), "goodone.smsF", (k, v) => lsCalls.push([k, v]), () => { loads++; });
  const copie = api.smsViewFilters();
  copie.q = "modifié";
  assert.notEqual(api.get().q, "modifié", "smsViewFilters doit retourner une copie");
  api.applySmsView({ n: "Codes", c: "sms", f: { did: "8734730882", q: "code", days: 30, page: 4 } });
  const f = api.get();
  assert.equal(f.did, "8734730882");
  assert.equal(f.q, "code");
  assert.equal(f.days, 30);
  assert.equal(f.page, 1, "l'application d'une vue revient à la page 1");
  assert.equal(loads, 1, "loadSms relancé après application");
  assert.ok(lsCalls.some(([k]) => k === "goodone.smsF"), "filtres SMS persistés");
});

/* ============ Item 5 : feuille Personnaliser ============ */
const custCode = consts + "\n" + slice("const SIMPLE_CARDS=", "function segModeHTML") + "\n" + slice("function customizeSheetHTML", "/* --- 6. Views");
function makeCust(state) {
  return new Function("state", "esc", custCode + ";return {customizeSheetHTML,showCard}")(state, esc);
}

test("Personnaliser : la feuille liste toutes les cartes avec leur état", () => {
  const tout = makeCust({ mode: "complet", cards: null }).customizeSheetHTML();
  for (const id of ["flow", "hero", "stats", "solde", "sms", "chart", "sante", "numeros"])
    assert.ok(tout.includes('data-card-toggle="' + id + '"'), "interrupteur absent : " + id);
  assert.ok(tout.includes("Messages — compteurs SMS"));
  assert.equal((tout.match(/switch on/g) || []).length, 8, "sans préférence, tout est affiché");
  const choisi = makeCust({ mode: "complet", cards: ["hero", "sms"] }).customizeSheetHTML();
  assert.equal((choisi.match(/switch on/g) || []).length, 2, "seules les cartes choisies sont allumées");
  assert.ok(choisi.includes("gardé dans ce navigateur"), "persistance locale annoncée");
});

test("Personnaliser : câblage — bouton, bascules persistées, héros conditionnel", () => {
  const view = slice("function viewApercu()", "function statusPill");
  assert.ok(view.includes('data-customize') && view.includes("customizeSheetHTML()"), "bouton/feuille absents de l'Aperçu");
  assert.ok(view.includes('showCard("hero")'), "le héros n'est pas conditionnel");
  assert.ok(html.includes("[data-card-toggle]"), "gestionnaire de bascule absent");
  assert.ok(html.includes("LS_CARDS,JSON.stringify(state.cards)"), "persistance goodone.cards absente");
  assert.ok(html.includes('cards:lsJSON(LS_CARDS,null)'), "restauration des cartes absente");
  assert.ok(html.includes(".sheetwrap{"), "CSS de la feuille absent");
});

/* ============ Item 6 : pagination SMS alignée sur les Appels ============ */
test("pagination SMS : sélecteur de taille, compteur X–Y sur Z, boutons première/dernière page", () => {
  const sec = sliceMod("function voipmsSection()", "function viewAdminImpl()");
  assert.ok(sec.includes('id="voipms-sms-size"') || sec.includes("voipms-sms-size"), "sélecteur Par page absent");
  assert.ok(sec.includes('voipms-sms-goto" data-page="1"'), "bouton première page absent");
  assert.ok(sec.includes("«") && sec.includes("»"), "boutons « » absents");
  assert.ok(sec.includes("sur \"+tot"), "compteur X–Y sur Z absent");
  assert.ok(mod.includes('act==="voipms-sms-goto"'), "gestionnaire goto absent");
});

test("pagination SMS : le repli local découpe selon la taille choisie", () => {
  const decl = sliceMod("let smsF=", "\n");
  const fns = sliceMod("function loadSms", "function vLoad");
  const msgs = Array.from({ length: 30 }, (_, i) => ({ did: "4388208491", contact: "5145550000", message: "m" + i, date: "2026-12-11 10:00:00" }));
  const state = { voipms: { smsHist: null, smsLocalAll: msgs, msg: "" } };
  const api = new Function(
    "state", "ssGet", "SS_PWD", "fieldVal", "parseDate", "render", "voipmsCall", "lsSet", "LS_SMSF", "lsJSON",
    decl + "\n" + fns + ";return {get:()=>smsF,set:(f)=>{smsF=f},loadSms}"
  )(state, () => null, "goodone.adminPassword", () => "", parseDate, () => {}, async () => null, () => {}, "goodone.smsF", (k, fb) => fb);
  api.set({ did: "", q: "", days: 3650, page: 2, size: 10 });
  api.loadSms();
  assert.equal(state.voipms.smsHist.pages, 3, "30 messages à 10 par page = 3 pages");
  assert.equal(state.voipms.smsHist.sms.length, 10);
  assert.equal(state.voipms.smsHist.sms[0].message, "m10", "page 2 = messages 11 à 20");
  assert.equal(state.voipms.smsHist.total, 30);
});

test("pagination SMS : goto borne la page et persiste", () => {
  const state = { voipms: { msg: "", smsHist: { pages: 4 } }, data: null, audit: [] };
  const smsF = { did: "", q: "", days: 90, page: 1, size: 25 };
  const { fn } = makeHandler(state, smsF, {});
  fn("voipms-sms-goto", { dataset: { page: "4" } });
  assert.equal(smsF.page, 4);
  fn("voipms-sms-goto", { dataset: { page: "99" } });
  assert.equal(smsF.page, 4, "jamais au-delà de la dernière page connue");
});

/* ============ Item 7 : recherche Numéros ============ */
const numerosCode = consts + "\n" + slice("function healthOf", "function viewDetail");
function makeNumeros(state) {
  return new Function(
    "state", "esc", "icon", "maskNum", "city", "hmsOf", "perNumberStats", "numberCard",
    numerosCode + ";return viewNumeros"
  )(state, esc, () => "", (n) => String(n || ""), (d) => String(d.description || "").split(",")[0].trim(),
    () => "13 h 00 min 00 s", () => [], (d) => "CARTE:" + d.number);
}
const numerosData = () => ({
  measuredAt: "2026-12-11T13:00:00-05:00",
  account: { registered: true },
  dids: [
    { number: "4388208491", description: "Montreal, QC", routing: "account:589344", smsEnabled: true, twoFactorStatus: "rejected" },
    { number: "5143828498", description: "Montréal, QC", routing: "account:589344", smsEnabled: true },
    { number: "8734730882", description: "Amos, QC", routing: "account:589344", smsEnabled: false },
  ],
  recentCalls: [],
});

test("Numéros : sans recherche, tout s'affiche; le champ est présent", () => {
  const out = makeNumeros({ data: numerosData(), numQ: "" })();
  assert.ok(out.includes('id="num-q"'), "champ de recherche absent");
  for (const n of ["4388208491", "5143828498", "8734730882"]) assert.ok(out.includes(n), n);
});

test("Numéros : tolérance au formatage et aux accents", () => {
  const parNumero = makeNumeros({ data: numerosData(), numQ: "(438) 820-84" })();
  assert.ok(parNumero.includes("4388208491") && !parNumero.includes("5143828498"), "recherche par chiffres formatés");
  const parVille = makeNumeros({ data: numerosData(), numQ: "montreal" })();
  assert.ok(parVille.includes("4388208491") && parVille.includes("5143828498"), "« montreal » sans accent trouve Montréal");
  assert.ok(!parVille.includes("8734730882"));
  const parRoutage = makeNumeros({ data: numerosData(), numQ: "589344" })();
  assert.ok(parRoutage.includes("4388208491"), "recherche par routage");
});

test("Numéros : aucune correspondance = message honnête, pas de liste vide muette", () => {
  const out = makeNumeros({ data: numerosData(), numQ: "zzz" })();
  assert.ok(out.includes("Aucun numéro ne correspond à « zzz »"), out);
  assert.ok(!out.includes("CARTE:"), "aucune carte ne doit s'afficher");
});

/* ============ Item 8 : actions rapides du hub Admin ============ */
test("actions rapides : rangée sous la ligne Santé du compte, ancres internes seulement", () => {
  const hub = sliceMod("function viewAdminImpl()", "function scrollAdminChip()");
  const iHealth = hub.indexOf("accountHealthLine()");
  const iQuick = hub.indexOf('aria-label="Actions rapides"');
  const iKpis = hub.indexOf('<div class="kpis">');
  assert.ok(iHealth > 0 && iQuick > iHealth && iKpis > iQuick,
    "la rangée doit suivre la ligne Santé du compte, avant les KPI");
  const row = hub.slice(iQuick, iKpis);
  for (const [id, label] of [["voipms", "SMS"], ["voipms", "Transactions"], ["whitelist", "Liste blanche"], ["audit", "Journal"]])
    assert.ok(row.includes('["' + id + '","' + label + '"]'), "bouton absent : " + label);
  assert.ok(row.includes('href="#/admin/'), "ancres internes seulement");
  assert.ok(!row.includes("voipmsCall") && !row.includes("fetch("), "aucun appel serveur dans la rangée");
});

test("CSV admin : l'export transactions envoie format=csv et télécharge l'enveloppe", async () => {
  const state = { voipms: { msg: "" }, data: null, audit: [] };
  const { fn, calls, downloads } = makeHandler(state, { did: "", q: "", days: 90, page: 1, size: 20 }, {
    transactions: { csv: "date,description,ammount\n2026-12-01,Frais,1.10", count: 12, total: 12, truncated: false, from: "2026-09-12", to: "2026-12-11" },
  });
  fn("voipms-transactions-csv", {});
  await flush();
  assert.equal(calls[0].action, "transactions");
  assert.equal(calls[0].params.format, "csv");
  assert.equal(downloads[0].name, "transactions.csv");
  assert.ok(state.voipms.msg.includes("12 lignes"), state.voipms.msg);
});
