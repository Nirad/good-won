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
    () => "", () => false, () => "", () => "", () => "",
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
