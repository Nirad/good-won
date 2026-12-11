// Tests Phase 3 — équipe ALERTES (proposition C + S2 flapping).
// Généralisation des alertes locales d'admin.js : nouveaux seuils
// (échecs du jour, projection du solde, chutes de ligne), phrases
// humaines complètes, résumé « Alertes » du hub branché sur la même
// évaluation partagée (alertEvalAll). Même patron que les autres
// suites : extraction de tranches, stubs, aucun vrai DOM.
// Lancer : node --test test_phase3_alerts.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const mod = readFileSync(new URL("./admin.js", import.meta.url), "utf8");
const sliceMod = (from, to) => {
  const a = mod.indexOf(from), b = mod.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction module impossible : " + from);
  return mod.slice(a, b);
};

const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const parseDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};
const dayKeyOf = (p) => {
  const s = String((p && p.measuredAt) || "");
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = parseDate(p && p.measuredAt);
  return d ? d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate() : "";
};
const money = (v) => Number(v).toFixed(2) + " $";
const money4 = (v) => Number(v).toFixed(4) + " $";
const nf = { format: (v) => String(Math.round(v)) };

/* --- Harnais d'évaluation : le bloc Phase 3 seul, dépendances stubées --- */
const evalCode = sliceMod("const ALERTX_DEF=", "function viewAdminImpl") +
  ";return {alertThreshX, projToFloor, regDropsToday, alertExtras, alertEvalAll, alertSummary}";
function makeEval(opts = {}) {
  const state = {
    data: opts.data === undefined ? baseData() : opts.data,
    thresholds: Object.assign({ balance: 5, age: 5, rate: 20, fails: 3, projDays: 7, flap: 3 }, opts.thresholds || {}),
  };
  const core = opts.core || [
    { key: "balance", ok: true, text: "Solde 9,39 $ (seuil bas : 5,00 $)" },
    { key: "age", ok: true, text: "Âge des données : 1 min (max : 5 min)" },
    { key: "rate", ok: true, text: "Taux répondu : 100 % (min : 20 %)" },
  ];
  const api = new Function(
    "state", "alertList", "costTrends", "photos", "measuredPhotos", "dayKeyOf", "money", "money4", "nf",
    evalCode
  )(
    state,
    () => core,
    opts.costTrends || (() => null),
    () => opts.photos || [],
    (ps) => ps.filter((p) => !p.archive),
    dayKeyOf, money, money4, nf
  );
  return { api, state };
}
function baseData(failed = 0) {
  return {
    measuredAt: "2026-12-11T14:00:00-05:00", balance: 9.3865,
    account: { registered: true },
    cdr: { total: 3, answered: 3, failed, minutes: 2.5, cost: 0.05 },
    recentCalls: [], dids: [],
  };
}
const photo = (h, registered, day = "2026-12-11") => ({
  measuredAt: day + "T" + h + "-05:00", registered, archive: false,
});
// 3 chutes complètes aujourd'hui : reg → unreg ×3, retour entre chaque.
const flap3 = [
  photo("08:00:00", true), photo("08:10:00", false), photo("08:20:00", true),
  photo("09:00:00", false), photo("09:12:00", true),
  photo("10:00:00", false), photo("10:15:00", true),
];
const flap2 = flap3.slice(0, 5);
const flapHier = [
  photo("08:00:00", true, "2026-12-10"), photo("08:10:00", false, "2026-12-10"),
  photo("08:20:00", true, "2026-12-10"), photo("09:00:00", false, "2026-12-10"),
  photo("09:12:00", true, "2026-12-10"), photo("10:00:00", false, "2026-12-10"),
  photo("10:15:00", true, "2026-12-10"), photo("08:00:00", true), photo("12:00:00", true),
];

/* --- Seuils : défauts et repli --- */
test("seuils Phase 3 : défauts fails=3, projDays=7, flap=3", () => {
  const { api } = makeEval({ thresholds: { fails: undefined, projDays: undefined, flap: undefined } });
  assert.deepEqual(api.alertThreshX(), { fails: 3, projDays: 7, flap: 3 });
});

test("seuils Phase 3 : valeurs illisibles → défauts, valeurs valides gardées", () => {
  const { api } = makeEval({ thresholds: { fails: "abc", projDays: 10, flap: 2 } });
  assert.deepEqual(api.alertThreshX(), { fails: 3, projDays: 10, flap: 2 });
});

/* --- Échecs d'appels du jour --- */
test("échecs : 4 échecs ≥ seuil 3 → alerte, phrase complète avec valeur et seuil", () => {
  const { api } = makeEval({ data: baseData(4) });
  const a = api.alertExtras().find((x) => x.key === "fails");
  assert.equal(a.ok, false);
  assert.ok(a.text.includes("4 appels ont échoué aujourd'hui (seuil : 3)"), a.text);
});

test("échecs : 2 échecs < seuil 3 → OK discret", () => {
  const { api } = makeEval({ data: baseData(2) });
  const a = api.alertExtras().find((x) => x.key === "fails");
  assert.equal(a.ok, true);
  assert.ok(a.text.includes("Échecs d'appels aujourd'hui : 2 (seuil : 3)"), a.text);
});

test("échecs : 1 échec avec seuil 1 → singulier correct", () => {
  const { api } = makeEval({ data: baseData(1), thresholds: { fails: 1 } });
  const a = api.alertExtras().find((x) => x.key === "fails");
  assert.equal(a.ok, false);
  assert.ok(a.text.includes("1 appel a échoué aujourd'hui"), a.text);
});

/* --- Projection du solde --- */
test("projection : seuil bas atteint dans ~6 jours < 7 → alerte", () => {
  // Solde 8 $, plancher 5 $, rythme 0,50 $/jour → (8-5)/0,5 = 6 jours.
  const data = baseData(0); data.balance = 8;
  const { api } = makeEval({ data, costTrends: () => ({ rate: 0.5, total: 1, n: 2, daysLeft: 16 }) });
  const a = api.alertExtras().find((x) => x.key === "proj");
  assert.equal(a.ok, false);
  assert.ok(a.text.includes("passera sous 5.00 $"), a.text);
  assert.ok(a.text.includes("6 jours"), a.text);
  assert.ok(a.text.includes("seuil d'alerte est de 7 jours"), a.text);
});

test("projection : ~30 jours avant le seuil → OK", () => {
  const data = baseData(0); data.balance = 20;
  const { api } = makeEval({ data, costTrends: () => ({ rate: 0.5, total: 1, n: 2, daysLeft: 40 }) });
  const a = api.alertExtras().find((x) => x.key === "proj");
  assert.equal(a.ok, true);
  assert.ok(a.text.includes("30 jours"), a.text);
});

test("projection : aucune dépense mesurée → OK honnête, pas d'alerte inventée", () => {
  const { api } = makeEval({ costTrends: () => null });
  const a = api.alertExtras().find((x) => x.key === "proj");
  assert.equal(a.ok, true);
  assert.ok(a.text.includes("aucune dépense mesurée"), a.text);
});

test("projection : solde déjà sous le plancher → alerte immédiate", () => {
  const data = baseData(0); data.balance = 4;
  const { api } = makeEval({ data, costTrends: () => ({ rate: 0.5, total: 1, n: 2, daysLeft: 8 }) });
  const a = api.alertExtras().find((x) => x.key === "proj");
  assert.equal(a.ok, false);
  assert.ok(a.text.includes("moins d'1 jour"), a.text);
});

/* --- Flapping : chutes d'enregistrement du jour --- */
test("flapping : 3 chutes aujourd'hui → détection + alerte avec le conseil Acrobits", () => {
  const { api } = makeEval({ photos: flap3 });
  assert.equal(api.regDropsToday(), 3);
  const a = api.alertExtras().find((x) => x.key === "flap");
  assert.equal(a.ok, false);
  assert.ok(a.text.includes("3 chutes de ligne aujourd'hui (seuil : 3)"), a.text);
  assert.ok(a.text.includes("batterie ou la veille d'Acrobits"), a.text);
});

test("flapping : 2 chutes aujourd'hui → sous le seuil, OK", () => {
  const { api } = makeEval({ photos: flap2 });
  assert.equal(api.regDropsToday(), 2);
  const a = api.alertExtras().find((x) => x.key === "flap");
  assert.equal(a.ok, true);
  assert.ok(a.text.includes("Chutes de ligne aujourd'hui : 2 (seuil : 3)"), a.text);
});

test("flapping : les chutes d'hier ne comptent pas", () => {
  const { api } = makeEval({ photos: flapHier });
  assert.equal(api.regDropsToday(), 0);
  const a = api.alertExtras().find((x) => x.key === "flap");
  assert.equal(a.ok, true);
});

test("flapping : seuil réglé à 2 → 2 chutes déclenchent", () => {
  const { api } = makeEval({ photos: flap2, thresholds: { flap: 2 } });
  const a = api.alertExtras().find((x) => x.key === "flap");
  assert.equal(a.ok, false);
  assert.ok(a.text.includes("(seuil : 2)"), a.text);
});

/* --- Évaluation partagée et résumé --- */
test("alertEvalAll : les 3 historiques + les 3 nouveaux, dans un seul appel", () => {
  const { api } = makeEval({});
  const all = api.alertEvalAll();
  assert.deepEqual(all.map((a) => a.key), ["balance", "age", "rate", "fails", "proj", "flap"]);
});

test("résumé : aucune alerte active → phrase de confirmation", () => {
  const { api } = makeEval({});
  const s = api.alertSummary();
  assert.equal(s.count, 0);
  assert.equal(s.text, "Aucune alerte — tout va bien.");
});

test("résumé : compteur et alerte la plus importante = première active de la liste partagée", () => {
  const { api } = makeEval({ data: baseData(5), photos: flap3 });
  const s = api.alertSummary();
  assert.equal(s.count, 2);
  assert.ok(s.text.startsWith("2 alertes actives — "), s.text);
  assert.ok(s.text.includes("5 appels ont échoué"), s.text);
});

test("phrases : aucun code technique, aucun undefined/NaN dans les textes rendus", () => {
  const { api } = makeEval({ data: baseData(9), photos: flap3, costTrends: () => ({ rate: 0.5, total: 1, n: 2, daysLeft: 3 }) });
  for (const a of api.alertExtras()) {
    assert.ok(!/CDR|flapping|undefined|NaN/.test(a.text), "texte suspect : " + a.text);
  }
});

test("sans données : extras vides, pas d'exception", () => {
  const { api } = makeEval({ data: null });
  assert.deepEqual(api.alertExtras(), []);
  assert.equal(api.regDropsToday(), 0);
});

/* --- Rendu : section Alertes et résumé du hub, même évaluation --- */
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
  // La tranche suivante contient déjà le bloc Phase 3 (placé avant viewAdminImpl).
  sliceMod("function voipmsDidRows(){", "function scrollAdminChip()") +
  ";return viewAdminImpl";

function makeAdmin(state, dyn) {
  return new Function(
    "state", "esc", "kv", "icon", "money", "money4", "pct", "nf", "fmtNum",
    "maskNum", "maskAcct", "city", "dur", "parseDate", "hmOf", "hmsOf",
    "dayLabel", "fmtBytes", "statusPill", "callStatusKey", "callOther",
    "filteredCalls", "alertList", "accountHealthLine", "photos",
    "measuredPhotos", "archiveCount", "stats", "dataAgeMin", "ageText",
    "photoStale", "ssGet", "lsJSON", "LS_SMSF", "costTrends", "dayKeyOf",
    renderCode
  )(
    state, esc,
    (k, v) => '<div class="kv">' + k + v + "</div>",
    () => "", money, money4,
    (v) => v + " %", nf,
    (n) => String(n || ""), (n) => String(n || ""), (v) => String(v == null ? "" : v),
    () => "Montréal", () => "0:00", parseDate,
    () => "13 h 00", () => "13 h 00 min 00 s", () => "jeudi", () => "1 Ko",
    () => '<span class="pill ok">Répondu</span>', () => "answered",
    () => "", () => [],
    () => [
      { key: "balance", ok: true, text: "Solde 9,39 $ (seuil bas : 5,00 $)" },
      { key: "age", ok: true, text: "Âge des données : 1 min (max : 5 min)" },
      { key: "rate", ok: true, text: "Taux répondu : 100 % (min : 20 %)" },
    ],
    () => "LIGNE-SANTÉ-DU-COMPTE",
    () => dyn.photos, (ps) => ps.filter((p) => !p.archive), () => 0,
    () => ({ disp: 100 }),
    () => 1, () => "photo il y a 1 min", () => false,
    () => null, () => ({}), "goodone.smsF",
    dyn.costTrends, dayKeyOf
  );
}
const baseState = (failed, section) => ({
  data: {
    measuredAt: "2026-12-11T14:00:00-05:00", balance: 9.3865, status: "ok",
    account: { registered: true },
    dids: [{ number: "4388208491", description: "Montreal, QC", smsEnabled: true }],
    cdr: { total: 3, answered: 3, inbound: 1, outbound: 2, minutes: 2.5, cost: 0.05, failed },
    recentCalls: [],
  },
  adminSection: section, adminMsg: "", pinHash: "",
  pinUnlocked: false, pinMsg: "", mask: false,
  thresholds: { balance: 5, age: 5, rate: 20, fails: 3, projDays: 7, flap: 3 },
  notes: {}, audit: [],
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

test("rendu : la section Alertes montre les 6 alertes et les 6 champs de seuils", () => {
  const out = makeAdmin(baseState(0, "alertes"), { photos: [], costTrends: () => null })();
  for (const marker of ["Alertes locales</h2>", 'id="th-balance"', 'id="th-age"', 'id="th-rate"',
    'id="th-fails"', 'id="th-proj"', 'id="th-flap"',
    "Échecs d'appels du jour (max)", "Projection du solde (jours min avant le seuil bas)",
    "Chutes de ligne du jour (max)", "Chutes de ligne aujourd&#39;hui : 0 (seuil : 3)"]) {
    assert.ok(out.includes(marker), "absent de la section Alertes : " + marker);
  }
  assert.equal(out.split('"alertbad"').length - 1, 0, "aucune alerte active attendue");
});

test("rendu : hub et section comptent les mêmes alertes actives (évaluation partagée)", () => {
  const dyn = { photos: flap3, costTrends: () => null };
  const hub = makeAdmin(baseState(5, "vue-ensemble"), dyn)();
  assert.ok(hub.includes("Alertes : 2 alertes actives — "), hub.slice(0, 400));
  assert.ok(hub.includes("5 appels ont échoué aujourd&#39;hui (seuil : 3)"), "plus importante = échecs (première active)");
  assert.ok(hub.includes('href="#/admin/alertes"'), "lien vers la section Alertes absent du hub");
  const sec = makeAdmin(baseState(5, "alertes"), dyn)();
  assert.equal(sec.split('"alertbad"').length - 1, 2, "la section doit montrer exactement les 2 mêmes alertes actives");
  assert.ok(sec.includes("3 chutes de ligne aujourd&#39;hui (seuil : 3) — pense à vérifier la batterie ou la veille d&#39;Acrobits."), "phrase flapping absente de la section");
});

test("rendu : hub au vert → résumé discret de confirmation", () => {
  const hub = makeAdmin(baseState(0, "vue-ensemble"), { photos: [], costTrends: () => null })();
  assert.ok(hub.includes("✓ Alertes : Aucune alerte — tout va bien."), hub.slice(0, 400));
});

test("structure : une seule fonction d'évaluation partagée dans admin.js", () => {
  assert.ok(mod.includes("function alertEvalAll(){return alertList().concat(alertExtras())}"), "alertEvalAll absent ou dupliqué");
  assert.equal(mod.split("alertEvalAll()").length - 1 >= 3, true, "section, résumé et définition doivent passer par alertEvalAll");
  assert.ok(!mod.includes("function alertList("), "alertList ne doit pas être redéfini dans le module");
});
