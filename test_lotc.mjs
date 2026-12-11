// Tests unitaires du Lot C (finition mobile) pour index.html.
// Même patron que test_costs.mjs : les fonctions sont extraites du
// HTML et évaluées avec des stubs, aucun DOM requis.
// Lancer : node --test test_lotc.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
/* Phase 2 : la section SMS admin vit dans le module admin.js. */
const mod = readFileSync(new URL("./admin.js", import.meta.url), "utf8");
const parseDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};
const slice = (from, to) => {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction impossible : " + from);
  return html.slice(a, b);
};

/* --- C1c : taux répondu calculé depuis l'historique, par jour --- */
const statsCode = slice("const dayKeyOf=", "function segPeriod");
function makeStats() {
  const measuredPhotos = (ps) => ps.filter((p) => !p.archive);
  return new Function("measuredPhotos", "parseDate", statsCode + ";return stats")(
    measuredPhotos, parseDate
  );
}
const P = (measuredAt, calls, answered, registered = true) =>
  ({ measuredAt, balance: 9, calls, answered, registered, archive: false });

test("taux répondu « Tout » : somme des max par jour, pas la dernière photo", () => {
  const stats = makeStats();
  const ps = [
    P("2026-12-10T08:00:00-05:00", 40, 10),
    P("2026-12-10T20:00:00-05:00", 51, 15), // max du 10 : 51 appels, 15 répondus
    P("2026-12-11T08:00:00-05:00", 20, 10), // jour 11 : 20 appels, 10 répondus
  ];
  const s = stats(ps);
  // (15 + 10) / (51 + 20) et non 10/20 (dernière photo seulement)
  assert.ok(Math.abs(s.rate - (25 / 71) * 100) < 1e-9, "rate=" + s.rate);
});

test("taux répondu sur un seul jour : identique à la dernière photo", () => {
  const stats = makeStats();
  const ps = [
    P("2026-12-11T08:00:00-05:00", 10, 2),
    P("2026-12-11T09:00:00-05:00", 30, 12),
  ];
  assert.ok(Math.abs(stats(ps).rate - 40) < 1e-9);
});

test("taux répondu sans aucun appel : 0, rien d'inventé", () => {
  const stats = makeStats();
  assert.equal(stats([P("2026-12-11T08:00:00-05:00", 0, 0)]).rate, 0);
  assert.equal(stats([P("2026-12-11T08:00:00-05:00", null, null)]).rate, 0);
});

/* --- C2 : fraîcheur honnête --- */
const freshCode = slice("function photoAgeSec()", "/* */");
function makeFresh(state) {
  const esc = (v) => String(v == null ? "" : v);
  const hm = (d) => d ? d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") : "—";
  const hms = (d) => d ? hm(d) + " min " + String(d.getSeconds()).padStart(2, "0") + " s" : "—";
  const hmOf = (s) => hm(parseDate(s)), hmsOf = (s) => hms(parseDate(s));
  return new Function(
    "state", "parseDate", "esc", "hms", "hmOf", "hmsOf",
    freshCode + ";return{photoStale,headerStatus,ageText,headerAgeText,freshBadgeText}"
  )(state, parseDate, esc, hms, hmOf, hmsOf);
}
const iso = (secAgo) => new Date(Date.now() - secAgo * 1000).toISOString();
function freshState(secAgo, extra = {}) {
  return Object.assign(
    { data: { measuredAt: iso(secAgo), account: { registered: true } },
      thresholds: { balance: 5, age: 5, rate: 20 }, error: false },
    extra
  );
}

test("photo fraîche (1 min) : pas ancienne, statut En ligne", () => {
  const f = makeFresh(freshState(60));
  assert.equal(f.photoStale(), false);
  assert.equal(f.headerStatus(), "En ligne");
  assert.match(f.headerAgeText(), /il y a/);
});

test("photo de 6 min : ancienne (seuil 5 min = 2 cycles de 2 min + marge)", () => {
  const f = makeFresh(freshState(360));
  assert.equal(f.photoStale(), true);
  assert.equal(f.headerStatus(), "Photo ancienne");
  assert.match(f.freshBadgeText(), /photo ancienne/);
  assert.doesNotMatch(f.freshBadgeText(), /en direct/);
});

test("échec de fetch : jamais « En ligne », même photo jeune", () => {
  const f = makeFresh(freshState(60, { error: true }));
  assert.equal(f.headerStatus(), "Photo ancienne");
  assert.match(f.freshBadgeText(), /échec du rafraîchissement/);
});

test("ligne non enregistrée : Hors ligne, quel que soit l'âge", () => {
  const st = freshState(30);
  st.data.account.registered = false;
  assert.equal(makeFresh(st).headerStatus(), "Hors ligne");
});

test("seuil par défaut du code : âge 5 min (et repli photoStale à 5)", () => {
  assert.ok(html.includes("{balance:5,age:5,rate:20}"), "défaut age:5 absent");
  const st = freshState(360);
  st.thresholds = {}; // seuil illisible : repli documenté à 5 min
  assert.equal(makeFresh(st).photoStale(), true);
});

/* --- C1a + C3 : vérifications statiques ciblées --- */
test("héros : plus de bloc latéral « photo » compressé, badge de fraîcheur rendu", () => {
  assert.ok(!html.includes('>photo<br>'), "ancien bloc latéral encore présent");
  assert.ok(html.includes("Photo : '+esc(hmsOf(d.measuredAt))"), "ligne Photo absente");
  assert.ok(html.includes("+freshBadgeHTML()+ES"), "badge de fraîcheur non rendu dans le héros");
});

test("filtres SMS : l'affichage se resynchronise sur smsF (did, recherche, période)", () => {
  assert.ok(mod.includes('smsF.did===String(x.did||"")?" selected":""'), "did non resynchronisé");
  assert.ok(mod.includes('value="\'+esc(smsF.q)+\'"'), "recherche non resynchronisée");
  assert.ok(mod.includes('smsF.days===n?" selected":""'), "période non resynchronisée");
});

test("un seul bloc <script> dans index.html", () => {
  assert.equal(html.split("<script>").length - 1, 1);
  assert.equal(html.split("</script>").length - 1, 1);
});
