// Tests de la phase 1 UX (framework, P1 reprise d'état, P2 modes,
// étape 1 AWS à la demande) pour index.html.
// Même patron que test_lotc.mjs : extraction de tranches du HTML,
// évaluation avec des stubs, aucun DOM requis.
// Lancer : node --test test_phase1.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
/* Phase 2 : le code Admin vit dans admin.js (module à la demande). */
const mod = readFileSync(new URL("./admin.js", import.meta.url), "utf8");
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
const slice = (from, to) => {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction impossible : " + from);
  return html.slice(a, b);
};

/* --- Étape 1 : la référence AWS n'est plus embarquée --- */
test("AWS : aucune donnée de plages embarquée dans la page", () => {
  assert.ok(!html.includes("AWS_USE1"), "constante AWS_USE1 encore présente");
  assert.ok(!html.includes("awsUse1List"), "décodeur awsUse1List encore présent");
});
test("AWS : chargement à la demande via ip_status (awsRanges)", () => {
  assert.ok(mod.includes("awsRanges"), "champ awsRanges absent du module Admin");
  assert.ok(mod.includes('voipms-aws'), "bouton de chargement absent du module Admin");
  assert.ok(mod.includes("ip-ranges.amazonaws.com"), "lien source officielle absent du module Admin");
});

/* --- P1 : reprise d'état --- */
test("P1 : filtres Appels restaurés et persistés (goodone.callsF)", () => {
  assert.ok(html.includes("savedCF"), "restauration savedCF absente");
  assert.ok(html.includes('lsSet(LS_CALLSF,JSON.stringify({f:state.cF,s:state.cS}))'),
    "persistance des filtres Appels absente");
});
test("P1 : filtres SMS restaurés (goodone.smsF) et période persistée", () => {
  assert.ok(mod.includes('Object.assign({did:"",q:"",days:90,page:1,size:20},lsJSON(LS_SMSF,{}))'),
    "restauration smsF absente du module Admin");
  assert.ok(html.includes("lsSet(LS_PERIOD,state.period)"), "persistance période absente");
});

/* --- Framework UX : densité, cartes, manqués, santé --- */
const fwCode = slice("const SIMPLE_CARDS=", "function callStatusKey");
function makeFw(state, ls) {
  const callStatusKey = (c) => {
    const u = String(c.disposition || "").toUpperCase();
    if (u.includes("NO ANSWER")) return "noanswer";
    if (u.includes("ANSWER")) return "answered";
    if (u.includes("BUSY")) return "busy";
    if (u.includes("FAIL")) return "failed";
    return "other";
  };
  const esc = (v) => String(v == null ? "" : v);
  const alertList = () => [{ key: "balance", ok: state.__balOk, text: "Solde 3 $ (seuil bas : 5 $)" }];
  const forecastText = () => "≈ 2 jours de solde.";
  const balanceForecast = () => ({ days: 2.4, cost: 1 });
  const stats = () => ({ disp: 99.2, measured: 42 });
  const photos = () => [];
  const money = (v) => Number(v).toFixed(2) + " $";
  const nf = { format: (v) => String(Math.round(v)) };
  const pct = (v) => v + " %";
  const lsGet = (k) => (k === "goodone.lastSeen" ? ls.seen : null);
  return new Function(
    "state", "lsGet", "LS_SEEN", "callStatusKey", "parseDate", "alertList",
    "forecastText", "balanceForecast", "stats", "photos", "money", "nf", "pct", "esc",
    fwCode + ";return {isSimple,showCard,segModeHTML,missedCount,alertBandHTML,accountHealthLine,chipsHTML,savedViewsHTML}"
  )(state, lsGet, "goodone.lastSeen", callStatusKey, parseDate, alertList,
    forecastText, balanceForecast, stats, photos, money, nf, pct, esc);
}

test("P2 : Mode Simple ne montre que les cartes client", () => {
  const fw = makeFw({ mode: "simple", cards: null, data: null }, {});
  assert.equal(fw.isSimple(), true);
  assert.equal(fw.showCard("solde"), true);
  assert.equal(fw.showCard("numeros"), true);
  assert.equal(fw.showCard("stats"), false);
  assert.equal(fw.showCard("chart"), false);
  assert.equal(fw.showCard("flow"), false);
});
test("P2 : Mode Complet montre tout sans préférence de cartes", () => {
  const fw = makeFw({ mode: "complet", cards: null, data: null }, {});
  assert.equal(fw.isSimple(), false);
  for (const id of ["flow", "stats", "chart", "sante", "numeros"]) assert.equal(fw.showCard(id), true, id);
});
test("P5 (socle) : en Complet, la liste de cartes choisie fait foi", () => {
  const fw = makeFw({ mode: "complet", cards: ["hero", "solde"], data: null }, {});
  assert.equal(fw.showCard("solde"), true);
  assert.equal(fw.showCard("chart"), false);
});
test("P2 : le sélecteur de mode offre Simple et Complet", () => {
  const fw = makeFw({ mode: "simple", cards: null, data: null }, {});
  const h = fw.segModeHTML();
  assert.ok(h.includes('data-mode="simple"') && h.includes('data-mode="complet"'));
});
test("P4 (socle) : manqués comptés depuis la dernière visite seulement", () => {
  const seen = parseDate("2026-12-11 10:00:00").getTime();
  const state = { mode: "complet", cards: null, data: { recentCalls: [
    { date: "2026-12-11 09:00:00", disposition: "NO ANSWER" },
    { date: "2026-12-11 11:00:00", disposition: "NO ANSWER" },
    { date: "2026-12-11 11:30:00", disposition: "FAILED" },
    { date: "2026-12-11 12:00:00", disposition: "ANSWERED" },
  ] } };
  const fw = makeFw(state, { seen: String(seen) });
  assert.equal(fw.missedCount(), 2);
});
test("P4 (socle) : bandeau solde bas seulement sous le seuil", () => {
  const low = makeFw({ mode: "complet", cards: null, data: {}, __balOk: false }, {});
  assert.ok(low.alertBandHTML().includes("Solde bas"));
  const ok = makeFw({ mode: "complet", cards: null, data: {}, __balOk: true }, {});
  assert.equal(ok.alertBandHTML(), "");
});
test("P6 (socle) : ligne Santé du compte en une phrase", () => {
  const fw = makeFw({ mode: "complet", cards: null, data: { balance: 9.4, cdr: { failed: 0 } } }, {});
  const line = fw.accountHealthLine();
  assert.ok(line.includes("Solde 9.40 $"), line);
  assert.ok(line.includes("ligne en ligne 99.2 %"), line);
  assert.ok(line.includes("aucun incident"), line);
});
test("Framework : puces génériques avec suppression optionnelle", () => {
  const fw = makeFw({ mode: "complet", cards: null, data: null }, {});
  const h = fw.chipsHTML([{ label: "Manqués 7 j", v: 5, x: true }, { label: "Sortants", v: 9 }], "data-view-x");
  assert.ok(h.includes('data-view-x="5"') && h.includes('data-view-x-x="5"'));
  assert.ok(!h.includes('data-view-x-x="9"'));
});

test("P3 : vues sauvegardées — puces par contexte, indices globaux", () => {
  const state = { mode: "complet", cards: null, data: null, views: [
    { n: "Manqués 7 j", c: "calls", f: {}, s: 20 },
    { n: "Codes 2FA", c: "sms", f: {} },
    { n: "Sortants", c: "calls", f: {}, s: 50 },
  ] };
  const fw = makeFw(state, {});
  const hc = fw.savedViewsHTML("calls");
  assert.ok(hc.includes("Manqués 7 j") && hc.includes("Sortants") && !hc.includes("Codes 2FA"));
  assert.ok(hc.includes('data-cview="2"'), "indice global conservé : " + hc);
  assert.ok(hc.includes('data-save-view="calls"'));
  const hs = fw.savedViewsHTML("sms");
  assert.ok(hs.includes('data-sview="1"') && hs.includes('data-save-view="sms"'));
});
test("P3 : câblage — puces de vues dans Appels", () => {
  assert.ok(slice("function viewAppels()", "function healthOf").includes('savedViewsHTML("calls")'));
  assert.ok(html.includes("LS_VIEWS,JSON.stringify(state.views)"), "persistance des vues absente");
});

test("P4 : câblage — badge nav sur Appels et bandeau dans l'Aperçu", () => {
  assert.ok(html.includes('class="navbdg"'), "badge manqués absent du nav");
  assert.ok(html.includes("const missed=missedCount();"), "compteur manqués non calculé au rendu");
  assert.ok(html.includes('if(state.view==="appels"&&missed)lsSet(LS_SEEN,String(Date.now()))'),
    "marquage « vu » absent à l'ouverture des Appels");
  assert.ok(slice("function viewApercu()", "function statusPill").includes("alertBandHTML()"),
    "bandeau solde bas absent de l'Aperçu");
});

test("P6 : ligne Santé du compte en tête du hub Admin", () => {
  const admin = sliceMod("function viewAdminImpl()", "function scrollAdminChip()");
  assert.ok(admin.includes("accountHealthLine()"), "ligne Santé du compte absente du hub Admin");
});

/* --- Garde-fou : le script entier doit rester syntaxiquement valide --- */
test("le bloc <script> entier se parse sans erreur", () => {
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, "bloc script introuvable");
  assert.doesNotThrow(() => new Function(m[1]), "le script ne se parse plus");
});

/* --- P2 : câblage dans les vues --- */
test("P2 : l'Aperçu branche le sélecteur et les cartes conditionnelles", () => {
  const view = slice("function viewApercu()", "function statusPill");
  assert.ok(view.includes("segModeHTML()"), "sélecteur de mode absent de l'Aperçu");
  for (const id of ["flow", "stats", "solde", "chart", "sante", "numeros"])
    assert.ok(view.includes('showCard("' + id + '")'), "carte conditionnelle absente : " + id);
});
test("P2 : onglets Santé/Admin atténués en Mode Simple", () => {
  assert.ok(html.includes('" dimtab"'), "classe dimtab non appliquée aux onglets");
});
