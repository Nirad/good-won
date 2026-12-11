// Tests de la Phase 4 PRODUIT pour Good won :
// 1. boutons Appeler/Texter sur les lignes d'appel (Activité + Appels),
// 2. fraîcheur à la demande (« Actualiser maintenant » étiqueté),
// 3. drill-down chute → appels manqués (fenêtre d'activité),
// 4. carnet de chutes 7 jours + guide de stabilité Acrobits.
// Même patron que les autres suites : extraction de tranches,
// stubs, aucun vrai DOM. Lancer : node --test test_phase4_produit.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const phoneMod = readFileSync(new URL("./phone.js", import.meta.url), "utf8");
const adminMod = readFileSync(new URL("./admin.js", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
const slice = (src, from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction impossible : " + from);
  return src.slice(a, b);
};
const parseDate = (s) => {
  if (!s) return null;
  if (s instanceof Date) return s;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SC = '<section class="card"><h2>', ES = "</section>";
const M13 = 'class="muted" style="font-size:13px', M12 = 'class="muted" style="font-size:12px';
const M14 = 'class="muted" style="font-size:14px';
const hm = (d) => (d ? d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") : "—");
const hmOf = (s) => hm(parseDate(s));
const dayLabel = (d) => (d ? "jeudi 11 décembre" : "");
const maskNum = (n) => String(n == null ? "" : n);
const dur = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
const money4 = (v) => Number(v || 0).toFixed(4) + " $";
const fmtDur = (ms) => { const m = Math.max(1, Math.round(ms / 6e4)); return m < 60 ? m + " min" : (m / 60 | 0) + " h " + ("0" + m % 60).slice(-2); };
const icon = (n) => "<i>" + n + "</i>";

/* ============ 1. Boutons Appeler / Texter ============ */
const btnCode = slice(script, "function callTextBtnsHTML", "function actInWindow");
function makeBtns(present) {
  const pre = present === undefined ? "" : "let gwPhonePresent=" + present + ";";
  return new Function(pre + btnCode + ";return {callTextBtnsHTML}")();
}

test("boutons : module présent → Appeler + Texter avec les chiffres", () => {
  const { callTextBtnsHTML } = makeBtns(true);
  const h = callTextBtnsHTML("15145551234");
  assert.ok(h.includes('data-call-num="15145551234"'), "bouton Appeler absent");
  assert.ok(h.includes('data-text-num="15145551234"'), "bouton Texter absent");
  assert.ok(h.includes(">Appeler</button>") && h.includes(">Texter</button>"));
});

test("boutons : module absent → pas d'Appeler, Texter reste", () => {
  const { callTextBtnsHTML } = makeBtns(false);
  const h = callTextBtnsHTML("15145551234");
  assert.ok(!h.includes("data-call-num"), "Appeler ne doit pas exister sans module");
  assert.ok(h.includes('data-text-num="15145551234"'), "Texter doit rester");
});

test("boutons : accrochage retiré (variable inconnue) → aucun plantage, pas d'Appeler", () => {
  const { callTextBtnsHTML } = makeBtns(undefined);
  assert.doesNotThrow(() => callTextBtnsHTML("15145551234"));
  assert.ok(!callTextBtnsHTML("15145551234").includes("data-call-num"));
});

test("boutons : numéro trop court ou vide → rien", () => {
  const { callTextBtnsHTML } = makeBtns(true);
  assert.equal(callTextBtnsHTML(""), "");
  assert.equal(callTextBtnsHTML("123"), "");
  assert.equal(callTextBtnsHTML(null), "");
});

/* Lignes d'activité : les boutons vivent sur les appels, jamais sur les SMS
   (un événement SMS n'a pas de correspondant dans le contrat public). */
const actCode = slice(script, "function actNumber", "function activitySectionHTML");
function makeAct(present) {
  const pre = "let gwPhonePresent=" + present + ";";
  const stubs = { icon, esc, maskNum, dur, money4, dayLabel, parseDate, hmOf };
  const names = Object.keys(stubs);
  return new Function(...names, pre + actCode + ";return {activityRowHTML}")(...names.map((n) => stubs[n]));
}
const callEv = { kind: "call", direction: "inbound", status: "missed", date: "2026-12-11T16:20:00-05:00", callerid: "514 555 1234", destination: "8734730882", description: "Entrant", durationSeconds: 0, total: 0, cause: null };
const smsEv = { kind: "sms", direction: "inbound", status: "received", date: "2026-12-11T16:21:00-05:00", did: "8734730882", cause: null };

test("activité : une ligne d'appel porte Appeler/Texter sur le correspondant", () => {
  const { activityRowHTML } = makeAct(true);
  const h = activityRowHTML(callEv);
  assert.ok(h.includes('data-call-num="5145551234"'), "Appeler absent de la ligne d'appel");
  assert.ok(h.includes('data-text-num="5145551234"'), "Texter absent de la ligne d'appel");
});

test("activité : une ligne SMS ne porte ni Appeler ni Texter", () => {
  const { activityRowHTML } = makeAct(true);
  const h = activityRowHTML(smsEv);
  assert.ok(!h.includes("data-call-num") && !h.includes("data-text-num"),
    "un SMS n'a pas de correspondant à appeler/texter");
});

test("activité : sans module, la ligne d'appel garde Texter seulement", () => {
  const { activityRowHTML } = makeAct(false);
  const h = activityRowHTML(callEv);
  assert.ok(!h.includes("data-call-num"));
  assert.ok(h.includes('data-text-num="5145551234"'));
});

test("câblage : les deux vues et les deux gestionnaires sont en place", () => {
  assert.ok(script.includes("callTextBtnsHTML(dg)"), "vue Appels sans les boutons");
  assert.ok(script.includes('data-call-num="'), "attribut Appeler absent");
  assert.ok(script.includes("[data-call-num]"), "gestionnaire Appeler absent");
  assert.ok(script.includes("[data-text-num]"), "gestionnaire Texter absent");
  assert.ok(script.includes('navigate("#/admin/voipms")'), "Texter doit ouvrir la section VoIP.ms de l'Admin");
  assert.ok(script.includes("prefillSmsDst"), "le cœur doit appeler prefillSmsDst");
});

/* ============ phone.js : GWPhone.prefill ============ */
const prefillCode = slice(phoneMod, "let phonePrefill", "/* Pré-composition depuis")
  + slice(phoneMod, "function phonePrefillNumber", "\n}\n") + "\n}";
function makePrefill(withInput) {
  const input = withInput ? { value: "" } : null;
  const documentStub = { getElementById: (id) => (id === "phone-number" ? input : null) };
  const api = new Function("document", prefillCode + ";return {phonePrefillNumber}")(documentStub);
  return { api, input };
}

test("phone.prefill : nettoie, mémorise et remplit le champ présent", () => {
  const { api, input } = makePrefill(true);
  assert.equal(api.phonePrefillNumber("(514) 555-1234"), "5145551234");
  assert.equal(input.value, "5145551234");
});

test("phone.prefill : sans champ à l'écran, le numéro est quand même gardé", () => {
  const { api } = makePrefill(false);
  assert.equal(api.phonePrefillNumber("873 473 0882"), "8734730882");
});

test("phone.prefill : exposé sur GWPhone et utilisé par les deux rendus du champ", () => {
  assert.ok(phoneMod.includes("prefill:phonePrefillNumber"), "GWPhone.prefill absent");
  assert.ok(phoneMod.includes("esc(phonePrefill)"), "le rendu natif n'utilise pas le pré-remplissage");
});

/* ============ admin.js : GWAdmin.prefillSmsDst ============ */
const smsPrefillCode = slice(adminMod, "let smsPrefillDst", "function adminSubnav");
function makeSmsPrefill(withInput) {
  const input = withInput ? { value: "" } : null;
  const documentStub = { getElementById: (id) => (id === "voipms-sms-dst" ? input : null) };
  const api = new Function("document", smsPrefillCode + ";return {prefillSmsDst}")(documentStub);
  return { api, input };
}

test("admin.prefillSmsDst : chiffres seulement, champ rempli si présent", () => {
  const { api, input } = makeSmsPrefill(true);
  assert.equal(api.prefillSmsDst("+1 (514) 555-1234"), "15145551234");
  assert.equal(input.value, "15145551234");
  const sans = makeSmsPrefill(false);
  assert.equal(sans.api.prefillSmsDst("5145551234"), "5145551234");
});

test("admin.prefillSmsDst : exposé et branché au champ du composeur", () => {
  assert.ok(adminMod.includes("prefillSmsDst:prefillSmsDst"), "GWAdmin.prefillSmsDst absent");
  assert.ok(adminMod.includes('value="\'+esc(smsPrefillDst)+\'"'), "le composeur n'affiche pas le destinataire pré-rempli");
});

/* ============ 3. Drill-down chute → manqués ============ */
const winCode = slice(script, "function actInWindow", "function activityRowHTML");
const { actInWindow, actMissedInWindow } = new Function("parseDate", winCode + ";return {actInWindow, actMissedInWindow}")(parseDate);
const WIN = { from: new Date("2026-12-11T16:11:00-05:00").getTime(), to: new Date("2026-12-11T16:25:00-05:00").getTime() };

test("fenêtre : bornes incluses, hors fenêtre exclu, sans fenêtre tout passe", () => {
  assert.equal(actInWindow({ date: "2026-12-11T16:11:00-05:00" }, WIN), true);
  assert.equal(actInWindow({ date: "2026-12-11T16:25:00-05:00" }, WIN), true);
  assert.equal(actInWindow({ date: "2026-12-11T16:26:00-05:00" }, WIN), false);
  assert.equal(actInWindow({ date: "2026-12-11T16:10:00-05:00" }, WIN), false);
  assert.equal(actInWindow({ date: "n'importe quoi" }, null), true);
  assert.equal(actInWindow({ date: "illisible" }, WIN), false);
});

test("fenêtre : seuls les entrants manqués/échoués comptent comme manqués de chute", () => {
  const base = { kind: "call", direction: "inbound", date: "2026-12-11T16:15:00-05:00" };
  assert.equal(actMissedInWindow({ ...base, status: "missed" }, WIN), true);
  assert.equal(actMissedInWindow({ ...base, status: "failed" }, WIN), true);
  assert.equal(actMissedInWindow({ ...base, status: "answered" }, WIN), false);
  assert.equal(actMissedInWindow({ ...base, status: "missed", direction: "outbound" }, WIN), false);
  assert.equal(actMissedInWindow({ ...base, status: "missed", kind: "sms" }, WIN), false);
  assert.equal(actMissedInWindow({ ...base, status: "missed" }, null), false);
});

test("fenêtre : câblage héros, carnet et bannière d'activité", () => {
  assert.ok(script.includes('data-missed-window data-from='), "bouton de fenêtre absent");
  assert.ok(script.includes("[data-missed-window]"), "gestionnaire de fenêtre absent");
  assert.ok(script.includes("data-act-win-clear"), "bouton « Tout afficher » absent");
  assert.ok(script.includes("actMissedInWindow(ev,win)"), "le fil n'est pas filtré par la fenêtre");
  assert.ok(script.includes("jamais atteint VoIP.ms"), "l'honnêteté sur les appels invisibles doit être affichée");
});

/* ============ 2. Fraîcheur à la demande ============ */
const freshCode = slice(script, "function refreshNowHTML", "async function refreshNow");
function makeFresh(state) {
  return new Function("state", "esc", "hm", "hmOf", freshCode + ";return {refreshNowHTML}")(state, esc, hm, hmOf);
}

test("actualiser : sans demande, juste le bouton et son périmètre honnête", () => {
  const { refreshNowHTML } = makeFresh({ freshReq: null, freshBusy: false });
  const h = refreshNowHTML();
  assert.ok(h.includes("data-refresh-now"));
  assert.ok(h.includes("Actualiser maintenant"));
  assert.ok(h.includes("Photo du serveur + données en direct de cette vue."));
  assert.ok(!h.includes("Demandé à"), "aucun résultat inventé avant une vraie demande");
});

test("actualiser : photo avancée → l'étiquette le dit avec les deux heures", () => {
  const { refreshNowHTML } = makeFresh({ freshBusy: false, freshReq: { at: Date.now(), ms: 800, before: "2026-12-11T17:30:00-05:00", after: "2026-12-11T17:32:00-05:00", err: false } });
  const h = refreshNowHTML();
  assert.ok(h.includes("Demandé à"));
  assert.ok(h.includes("répondu en 0,8 s"));
  assert.ok(h.includes("photo avancée"));
});

test("actualiser : photo inchangée → dit pourquoi (photos aux ~2 minutes)", () => {
  const same = "2026-12-11T17:30:00-05:00";
  const { refreshNowHTML } = makeFresh({ freshBusy: false, freshReq: { at: Date.now(), ms: 500, before: same, after: same, err: false } });
  const h = refreshNowHTML();
  assert.ok(h.includes("photo serveur inchangée"));
  assert.ok(h.includes("~2 minutes"));
});

test("actualiser : échec → dernière photo conservée, jamais de faux frais", () => {
  const { refreshNowHTML } = makeFresh({ freshBusy: false, freshReq: { at: Date.now(), ms: 6000, before: "2026-12-11T17:30:00-05:00", after: "2026-12-11T17:30:00-05:00", err: true } });
  assert.ok(refreshNowHTML().includes("échec — dernière photo conservée"));
});

test("actualiser : présent dans Aperçu, Appels et Santé; refreshNow refait les vraies demandes", () => {
  assert.ok(script.split("refreshNowHTML()").length - 1 >= 4, "bouton attendu dans le héros + Appels + Santé (+ définition)");
  const rn = slice(script, "async function refreshNow", "/* --- 6. Views");
  assert.ok(rn.includes("await load(true)"), "refreshNow doit refaire la photo");
  assert.ok(rn.includes("reloadCalls()") && rn.includes("reloadActivity()"), "refreshNow doit refaire les appels/l'activité");
  assert.ok(rn.includes("loadHealthQc()"), "refreshNow doit refaire la qualité×coût en Santé");
  assert.ok(script.includes("[data-refresh-now]"), "gestionnaire absent");
});

/* ============ 4. Carnet de chutes ============ */
const dropCode = slice(script, "function dropRuns", "const GUIDE_ITEMS");
function makeDrops(series, stored) {
  const store = { v: stored || null, writes: [] };
  const lsJSON = (k, dflt) => (store.v != null ? store.v : dflt);
  const lsArr = (k, dflt) => { const v = lsJSON(k, dflt); return Array.isArray(v) ? v : dflt; };
  const lsSet = (k, v) => { store.writes.push([k, v]); store.v = JSON.parse(v); };
  const api = new Function("localSeries", "lsJSON", "lsArr", "lsSet", "parseDate",
    "const LS_DROPS='goodone.dropLog';" + dropCode + ";return {dropRuns, knownDrops, drops7d}")(
    () => series, lsJSON, lsArr, lsSet, parseDate);
  return { api, store };
}
const T = (h, m) => "2026-12-11T" + String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0") + ":00-05:00";
const series1 = [
  { measuredAt: T(16, 0), registered: true },
  { measuredAt: T(16, 11), registered: false },
  { measuredAt: T(16, 13), registered: false },
  { measuredAt: T(16, 25), registered: true },
  { measuredAt: T(16, 56), registered: false },
  { measuredAt: T(16, 58), registered: false },
];

test("carnet : les chutes se reconstruisent depuis la série (fermée + en cours)", () => {
  const { api } = makeDrops(series1, null);
  const runs = api.dropRuns();
  assert.equal(runs.length, 2);
  assert.equal(runs[0].from, parseDate(T(16, 11)).toISOString());
  assert.equal(runs[0].to, parseDate(T(16, 25)).toISOString());
  assert.equal(runs[1].to, null, "la chute en cours n'a pas de retour inventé");
});

test("carnet : le journal persisté survit au roulement des photos locales", () => {
  const old = [{ from: "2026-12-09T10:00:00.000Z", to: "2026-12-09T10:10:00.000Z" }];
  const { api, store } = makeDrops(series1, old);
  const known = api.knownDrops();
  assert.equal(known.length, 3, "l'ancienne chute persistée doit rester connue");
  assert.ok(store.writes.length >= 1, "le journal doit être réécrit (fusion persistée)");
});

test("carnet : drops7d ne garde que les 7 derniers jours", () => {
  const old = [{ from: new Date(Date.now() - 10 * 864e5).toISOString(), to: null }];
  const { api } = makeDrops(series1, old);
  const d7 = api.drops7d();
  assert.ok(d7.every((d) => Date.now() - parseDate(d.from).getTime() < 7 * 864e5 + 36e5));
  assert.ok(!d7.some((d) => d.from === old[0].from), "la chute de 10 jours ne doit pas être dans le carnet 7 j");
});

test("carnet : le rendu montre début, durée, retour — et le drill-down par chute", () => {
  const code = slice(script, "function dropLogHTML", "const GUIDE_ITEMS");
  const list = [
    { from: parseDate(T(16, 11)).toISOString(), to: parseDate(T(16, 25)).toISOString() },
    { from: parseDate(T(16, 56)).toISOString(), to: null },
  ];
  const { dropLogHTML } = new Function("SC", "ES", "M13", "esc", "dayLabel", "hm", "fmtDur", "parseDate",
    code + ";return {dropLogHTML}")(SC, ES, M13, esc, dayLabel, hm, fmtDur, parseDate);
  const h = dropLogHTML(list);
  assert.ok(h.includes("Carnet de chutes"));
  assert.ok(h.includes("14 min"), "durée de la chute de 16 h 11 → 16 h 25");
  assert.ok(h.includes("Revenue toute seule"));
  assert.ok(h.includes("En cours"));
  assert.equal((h.match(/data-missed-window/g) || []).length, 2, "un drill-down par chute");
  assert.ok(dropLogHTML([]).includes("Aucune chute connue"));
});

/* ============ 4. Guide de stabilité Acrobits ============ */
const guideCode = slice(script, "const GUIDE_ITEMS", "/* Coûts (Lot B)");
function makeGuide(stored) {
  const lsJSON = () => stored;
  const api = new Function("lsJSON", "parseDate", "SC", "ES", "M13", "M12", "esc", "dayLabel",
    "const LS_GUIDE='goodone.acrobitsGuide';" + guideCode + ";return {GUIDE_ITEMS, guideState, guideDone, guideVisible, acrobitsGuideHTML}")(
    lsJSON, parseDate, SC, ES, M13, M12, esc, dayLabel);
  return api;
}
const d7of = (n, fromIso) => Array.from({ length: n }, (_, i) => ({ from: fromIso || new Date(Date.now() - i * 36e5).toISOString(), to: null }));
const allChecked = { checks: { battery: true, bgdata: true, pin: true, sleep: true }, doneAt: new Date().toISOString() };

test("guide : moins de 3 chutes → invisible, même sans aucune coche", () => {
  const g = makeGuide(null);
  assert.equal(g.guideVisible(d7of(2)), false);
  assert.equal(g.acrobitsGuideHTML(d7of(2)), "");
});

test("guide : pattern flapping (≥ 3 chutes) et rien de fait → visible avec ses 4 gestes", () => {
  const g = makeGuide(null);
  assert.equal(g.guideVisible(d7of(3)), true);
  const h = g.acrobitsGuideHTML(d7of(4));
  for (const id of ["battery", "bgdata", "pin", "sleep"])
    assert.ok(h.includes('data-guide-check="' + id + '"'), "case absente : " + id);
  assert.ok(h.includes("Acrobits se fait endormir par Android"));
});

test("guide : complété → carte retirée, remplacée par la mention datée", () => {
  const g = makeGuide(allChecked);
  assert.equal(g.guideDone(g.guideState()), true);
  assert.equal(g.guideVisible(d7of(5)), false);
  assert.ok(g.acrobitsGuideHTML(d7of(5)).includes("Guide Acrobits complété le"));
});

test("guide : 7 jours après complétion, si ça retombe encore (≥ 2 chutes) → il revient", () => {
  const doneAt = new Date(Date.now() - 8 * 864e5).toISOString();
  const g = makeGuide({ checks: { ...allChecked.checks }, doneAt });
  const recent = [
    { from: new Date(Date.now() - 1 * 864e5).toISOString(), to: null },
    { from: new Date(Date.now() - 2 * 864e5).toISOString(), to: null },
    { from: new Date(Date.now() - 3 * 864e5).toISOString(), to: null },
  ];
  assert.equal(g.guideVisible(recent), true);
  const calm = [{ from: new Date(Date.now() - 1 * 864e5).toISOString(), to: null }];
  assert.equal(g.guideVisible(calm), false, "une seule chute récente ne ramène pas le guide");
});

test("guide : câblage des coches (persistées sous goodone.*) et clés du carnet", () => {
  assert.ok(script.includes("[data-guide-check]") || script.includes("dataset.guideCheck"), "gestionnaire de coches absent");
  assert.ok(script.includes('LS_GUIDE="goodone.acrobitsGuide"'), "clé du guide absente");
  assert.ok(script.includes('LS_DROPS="goodone.dropLog"'), "clé du carnet absente");
  assert.ok(script.includes("dropLogHTML(d7)") && script.includes("acrobitsGuideHTML(d7)"), "Santé doit rendre carnet + guide");
});

/* ============ Structure / payload / retrait ============ */
test("structure : un seul bloc script inline et payload sous la limite", () => {
  assert.equal(html.split("<script>").length - 1, 1, "un seul bloc <script> inline");
  assert.ok(Buffer.byteLength(html) < 130000, "index.html dépasse 130 000 octets : " + Buffer.byteLength(html));
});

test("retrait : sans l'accrochage du module, Appeler disparaît mais Texter et le reste survivent", () => {
  let stripped = script.replace(/\/\* PHONE-HOOK-BEGIN[\s\S]*?\/\* PHONE-HOOK-END \*\//, "");
  stripped = stripped.split("\n").filter((l) => !l.includes("/*phone-hook*/")).join("\n");
  assert.ok(!stripped.includes("data-call-num"), "Appeler doit disparaître au retrait");
  assert.ok(stripped.includes("data-text-num"), "Texter ne dépend pas du module et doit survivre");
  assert.ok(stripped.includes("data-refresh-now"), "la fraîcheur à la demande doit survivre au retrait");
  assert.ok(stripped.includes("dropLogHTML"), "le carnet doit survivre au retrait");
  assert.doesNotThrow(() => new Function(stripped), "le script dépouillé ne se parse plus");
});
