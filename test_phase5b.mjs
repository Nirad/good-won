// Tests Phase 5, lot PRODUIT-2 — P5-4 « Manqués non retournés »,
// P5-5 « Centre d'attention » (module attention.js), P5-8 « Bilan
// d'essai Siperb » (module trial.js). Patron des suites existantes :
// modules évalués avec des stubs des globaux du script principal,
// aucun vrai DOM. Lancer : node --test test_phase5b.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const attnSrc = readFileSync(new URL("./attention.js", import.meta.url), "utf8");
const trialSrc = readFileSync(new URL("./trial.js", import.meta.url), "utf8");
const manifest = JSON.parse(readFileSync(new URL("./deploy-manifest.json", import.meta.url), "utf8"));

const parseDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hm = (d) => d ? d.getHours() + " h " + String(d.getMinutes()).padStart(2, "0") : "—";
const hms = (d) => hm(d);
const dayLabel = (d) => d ? "jour " + d.getDate() : "";
const fmtDur = (ms) => Math.round(ms / 6e4) + " min";

/* ============ Structure : budget, crochets, retrait ============ */
test("budget payload : index.html toujours sous le seuil d'échec de 126 100 octets", () => {
  const n = Buffer.byteLength(html, "utf8");
  assert.ok(n < 126100, "index.html fait " + n + " octets");
  assert.equal((html.match(/<script>/g) || []).length, 1, "un seul bloc <script> inline");
});

test("crochets minimaux : chargeur générique + deux emplacements, rien d'autre", () => {
  assert.ok(html.includes("function mountMods"), "chargeur générique absent");
  assert.ok(html.includes('data-mod="attention.js|GWAttention"'), "emplacement attention absent du héros");
  assert.ok(html.includes('data-mod="trial.js|GWTrial"'), "emplacement essai absent de Santé");
  // Toute la logique vit dans les modules : aucune trace dans index.html.
  for (const m of ["missedUnreturned", "GWAttention", "GWTrial", "589344_gwphone", "153153"])
    assert.ok(!html.split('data-mod="attention.js|GWAttention"').join("").split('data-mod="trial.js|GWTrial"').join("").includes(m),
      "trace du lot dans index.html hors emplacements : " + m);
});

test("manifeste : les deux modules sont inscrits (vercel+script+pages)", () => {
  for (const p of ["attention.js", "trial.js"]) {
    const e = manifest.files.find((f) => f.path === p);
    assert.ok(e, p + " absent du manifeste");
    assert.deepEqual(e.channels, ["vercel", "script", "pages"], p + " : canaux inattendus");
  }
  assert.ok(attnSrc.includes("window.GWAttention="), "export GWAttention absent");
  assert.ok(trialSrc.includes("window.GWTrial="), "export GWTrial absent");
});

/* ============ P5-4 : manqués non retournés ============ */
function makeAttention(over = {}) {
  const win = {};
  const state = over.state || { data: null, actD: null };
  const env = {
    window: win,
    document: { addEventListener: () => {}, querySelector: () => null },
    state,
    parseDate,
    esc, hm, hms, dayLabel,
    knownDrops: over.knownDrops || (() => []),
    downSince: over.downSince || (() => null),
    alertList: over.alertList || (() => []),
    publicAction: over.publicAction || (async () => null),
    actLabel: (ev) => String(ev.callerid || ev.destination || ""),
    actPill: () => '<span class="pill"></span>',
    actDigits: (ev) => String(ev.callerid || "").replace(/\D/g, ""),
    callTextBtnsHTML: () => "",
  };
  const names = Object.keys(env);
  new Function(...names, attnSrc)(...names.map((k) => env[k]));
  return win.GWAttention;
}
const EV = (date, direction, status, callerid, destination) =>
  ({ kind: "call", date, direction, status, callerid, destination, cause: null, durationSeconds: 0, total: 0 });

test("P5-4 : un manqué sans aucun retour est listé", () => {
  const A = makeAttention();
  const mu = A.missedUnreturned([EV("2026-12-11 10:00:00", "inbound", "missed", "8195550100", "8734730882")]);
  assert.equal(mu.length, 1);
  assert.equal(mu[0].drop, null);
});

test("P5-4 : retourné par un sortant répondu plus tard (numéro normalisé)", () => {
  const A = makeAttention();
  const mu = A.missedUnreturned([
    EV("2026-12-11 10:00:00", "inbound", "missed", "+1 (819) 555-0100", "8734730882"),
    EV("2026-12-11 11:00:00", "outbound", "answered", "8734730882", "8195550100"),
  ]);
  assert.equal(mu.length, 0);
});

test("P5-4 : retourné par un entrant répondu du même numéro", () => {
  const A = makeAttention();
  const mu = A.missedUnreturned([
    EV("2026-12-11 10:00:00", "inbound", "failed", "8195550100", "8734730882"),
    EV("2026-12-11 12:00:00", "inbound", "answered", "8195550100", "8734730882"),
  ]);
  assert.equal(mu.length, 0);
});

test("P5-4 : un sortant NON répondu ne retourne pas le manqué", () => {
  const A = makeAttention();
  const mu = A.missedUnreturned([
    EV("2026-12-11 10:00:00", "inbound", "missed", "8195550100", "8734730882"),
    EV("2026-12-11 11:00:00", "outbound", "missed", "8734730882", "8195550100"),
  ]);
  assert.equal(mu.length, 1);
});

test("P5-4 : un appel réussi AVANT le manqué ne compte pas", () => {
  const A = makeAttention();
  const mu = A.missedUnreturned([
    EV("2026-12-11 09:00:00", "outbound", "answered", "8734730882", "8195550100"),
    EV("2026-12-11 10:00:00", "inbound", "missed", "8195550100", "8734730882"),
  ]);
  assert.equal(mu.length, 1);
});

test("P5-4 : marque « chute » quand le manqué tombe dans une fenêtre du carnet", () => {
  const A = makeAttention({
    knownDrops: () => [{ from: "2026-12-11 17:42:00", to: "2026-12-11 17:59:00" }],
  });
  const mu = A.missedUnreturned([
    EV("2026-12-11 17:50:00", "inbound", "missed", "8195550100", "8734730882"),
    EV("2026-12-11 09:00:00", "inbound", "missed", "5145550100", "8734730882"),
  ]);
  assert.equal(mu.length, 2);
  assert.ok(mu[0].drop, "le manqué de 17 h 50 doit porter la marque de chute");
  assert.equal(mu[1].drop, null, "celui de 9 h ne doit pas la porter");
});

test("P5-4 : les sortants échoués et les SMS ne sont pas des manqués", () => {
  const A = makeAttention();
  const mu = A.missedUnreturned([
    EV("2026-12-11 10:00:00", "outbound", "failed", "8734730882", "8195550100"),
    { kind: "sms", date: "2026-12-11 10:05:00", direction: "inbound", status: "received", did: "8734730882" },
  ]);
  assert.equal(mu.length, 0);
});

/* ============ P5-5 : centre d'attention ============ */
test("P5-5 : rien à signaler = aucun item, pastille absente", () => {
  const A = makeAttention({
    state: { data: { account: { registered: true }, balance: 9.3, measuredAt: "2026-12-11T19:00:00-05:00" }, actD: null },
    alertList: () => [{ key: "balance", ok: true, text: "Solde beau" }],
  });
  assert.deepEqual(A.items(), []);
});

test("P5-5 : chute en cours + solde bas regroupés, un item chacun", () => {
  const A = makeAttention({
    state: { data: { account: { registered: false }, balance: 0.5, measuredAt: "2026-12-11T19:00:00-05:00" }, actD: null },
    downSince: () => new Date("2026-12-11T19:02:00-05:00"),
    alertList: () => [
      { key: "balance", ok: false, text: "Solde 0,50 $ (seuil bas : 2 $)" },
      { key: "age", ok: true, text: "Âge des données beau" },
    ],
  });
  const items = A.items();
  assert.equal(items.length, 2);
  assert.ok(items[0].text.includes("désenregistrée"), "la chute d'abord : " + items[0].text);
  assert.ok(items[1].text.includes("Solde"), "le solde bas (alerte admin) suit");
  assert.equal(items[1].view, "apercu");
});

test("P5-5 : les manqués non retournés alimentent la pastille après chargement du fil", async () => {
  const slot = { innerHTML: "" };
  const events = [EV("2026-12-11 10:00:00", "inbound", "missed", "8195550100", "8734730882")];
  const win = {};
  const state = { data: { account: { registered: true }, balance: 9.3, measuredAt: "2026-12-11T19:00:00-05:00" }, actD: null };
  const env = {
    window: win,
    document: { addEventListener: () => {}, querySelector: () => slot },
    state, parseDate, esc, hm, hms, dayLabel,
    knownDrops: () => [], downSince: () => null, alertList: () => [],
    publicAction: async () => ({ events }),
    actLabel: (ev) => String(ev.callerid || ""), actPill: () => "",
    actDigits: (ev) => String(ev.callerid || "").replace(/\D/g, ""),
    callTextBtnsHTML: () => "",
  };
  const names = Object.keys(env);
  new Function(...names, attnSrc)(...names.map((k) => env[k]));
  win.GWAttention.mount(slot);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(slot.innerHTML.includes("Attention · 1"), "pastille avec compte 1 : " + slot.innerHTML);
  const items = win.GWAttention.items();
  assert.equal(items.length, 1, "un seul item après chargement du fil");
  assert.ok(items[0].text.includes("non retourné"), "l'item est le manqué non retourné : " + items[0].text);
  assert.ok(items[0].missed, "l'item porte l'action d'ouverture de la liste");
});

/* ============ P5-8 : bilan d'essai Siperb ============ */
function makeTrial(over = {}) {
  const win = {};
  const slot = { innerHTML: "" };
  const store = over.store || {};
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  const state = over.state || { data: { measuredAt: "2026-12-12T10:00:00-05:00" }, actD: null };
  const env = {
    window: win,
    document: { addEventListener: () => {}, querySelector: () => slot },
    localStorage,
    state,
    parseDate, esc, dayLabel, fmtDur,
    ST: (l, v) => l + "=" + v,
    drops7d: over.drops7d || (() => []),
    publicAction: over.publicAction || (async () => null),
  };
  const names = Object.keys(env);
  new Function(...names, trialSrc)(...names.map((k) => env[k]));
  return { T: win.GWTrial, slot };
}
const LOG = (at, number, dir, result, quality) =>
  ({ at, number, name: "", dir, result, durationSeconds: 60, reason: "", quality: quality || null });

test("P5-8 : compteur de jours — jour 1 le 11 déc., jour 7 le 17, décision due le 18", () => {
  const d1 = makeTrial({ state: { data: { measuredAt: "2026-12-11T15:10:00-05:00" }, actD: null } });
  assert.equal(d1.T.summary().day, 1);
  assert.equal(d1.T.summary().decisionDue, false);
  const d7 = makeTrial({ state: { data: { measuredAt: "2026-12-17T10:00:00-05:00" }, actD: null } });
  assert.equal(d7.T.summary().day, 7);
  assert.equal(d7.T.summary().decisionDue, false);
  const d8 = makeTrial({ state: { data: { measuredAt: "2026-12-18T09:00:00-05:00" }, actD: null } });
  assert.equal(d8.T.summary().decisionDue, true);
});

test("P5-8 : le journal est filtré au début de l'essai et agrégé honnêtement", () => {
  const log = [
    LOG("2026-12-10T20:00:00Z", "8195550100", "out", "answered"), // avant l'essai : exclu
    LOG("2026-12-11T20:10:00Z", "8195550100", "out", "answered", { codec: "g722", rttMs: 40 }),
    LOG("2026-12-11T21:00:00Z", "5145550100", "out", "answered", { codec: "g722", rttMs: 60 }),
    LOG("2026-12-12T01:00:00Z", "8195550100", "in", "missed"),
    LOG("2026-12-12T02:00:00Z", "8195550100", "out", "failed"),
  ];
  const { T } = makeTrial({ store: { "goodone.phone.callLog": JSON.stringify(log) } });
  const s = T.summary();
  assert.equal(s.calls, 4, "l'appel d'avant l'essai est exclu");
  assert.equal(s.answered, 2);
  assert.equal(s.missed, 1);
  assert.equal(s.failed, 1);
  assert.equal(s.medianRtt, 50, "médiane de 40 et 60");
  assert.deepEqual(s.codecs, ["g722"], "le codec négocié remonte");
  assert.equal(s.cdrConfirmed, null, "sans fil chargé, aucun croisement inventé");
});

test("P5-8 : croisement CDR — les appels confirmés sont comptés, l'échec est dit", async () => {
  const log = [LOG("2026-12-11T20:10:00Z", "8195550100", "out", "answered", { codec: "g722", rttMs: 42 })];
  const events = [EV("2026-12-11T15:12:00-05:00", "outbound", "answered", "589344_gwphone", "8195550100")];
  const ok = makeTrial({
    store: { "goodone.phone.callLog": JSON.stringify(log) },
    publicAction: async () => ({ events }),
  });
  ok.T.mount(ok.slot);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ok.T.summary().cdrConfirmed, 1, "l'appel navigateur se retrouve au CDR");
  const ko = makeTrial({
    store: { "goodone.phone.callLog": JSON.stringify(log) },
    publicAction: async () => null,
  });
  ko.T.mount(ko.slot);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ko.T.summary().cdrConfirmed, null);
  assert.ok(ko.slot.innerHTML.includes("Croisement CDR indisponible"), "l'échec du croisement est écrit : " + ko.slot.innerHTML.slice(0, 200));
});

test("P5-8 : la carte rappelle l'étape 4 (groupe 153153) et ne déclenche rien", () => {
  const { T, slot } = makeTrial({});
  T.mount(slot);
  assert.ok(slot.innerHTML.includes("153153"), "le groupe de test est nommé");
  assert.ok(slot.innerHTML.includes("Étape 4"), "le rappel de l'étape 4 est là");
  assert.ok(!slot.innerHTML.includes("Décision — la semaine"), "pas de carte Décision avant le jour 7");
});

test("P5-8 : au jour 7 écoulé, la carte Décision écrit les trois issues", () => {
  const { T, slot } = makeTrial({ state: { data: { measuredAt: "2026-12-18T09:00:00-05:00" }, actD: null } });
  T.mount(slot);
  for (const m of ["Décision", "Promouvoir", "Garder Siperb", "Détruire", "589344_gwphone"])
    assert.ok(slot.innerHTML.includes(m), "issue absente de la carte : " + m);
});

test("P5-8 : bilan qualité 7 jours — fenêtre ancrée sur la photo, médianes sur les seuls mesurés", () => {
  const log = [
    LOG("2026-12-03T10:00:00-05:00", "8195550100", "out", "answered", { codec: "g722", rttMs: 10, jitterMs: 1, lossPct: 0, mos: 4.5 }), // > 7 j avant la photo : exclu
    LOG("2026-12-06T10:00:00-05:00", "8195550100", "out", "answered", { codec: "g722", rttMs: 40, jitterMs: 5, lossPct: 0.01, mos: 4.2 }),
    LOG("2026-12-10T10:00:00-05:00", "8195550100", "out", "answered", { codec: "opus", rttMs: 80, jitterMs: 15, lossPct: 0.03, mos: 3.8 }),
    LOG("2026-12-11T10:00:00-05:00", "8195550100", "out", "answered"), // sans mesures
    LOG("2026-12-12T09:00:00-05:00", "8195550100", "in", "missed"), // sans mesures
  ];
  const { T, slot } = makeTrial({ store: { "goodone.phone.callLog": JSON.stringify(log) } });
  const w = T.qualityWeek();
  assert.equal(w.total, 4, "l'entrée de plus de 7 jours est exclue");
  assert.equal(w.measured, 2);
  assert.equal(w.unmeasured, 2, "les sans-mesures sont comptés, jamais zéro");
  assert.equal(w.rttMs, 60, "médiane de 40 et 80");
  assert.equal(w.jitterMs, 10);
  assert.equal(w.mos, 4, "médiane de 4.2 et 3.8");
  assert.deepEqual(w.codecs, ["g722", "opus"]);
  T.mount(slot);
  assert.ok(slot.innerHTML.includes("Qualité des appels navigateur — 7 derniers jours"), "le bloc qualité est rendu dans Santé");
  assert.ok(slot.innerHTML.includes("Médianes : RTT 60 ms"), "les médianes sont affichées : " + slot.innerHTML.slice(0, 300));
});

test("P5-8 : bilan qualité 7 jours vide — dit zéro bilan, invente rien", () => {
  const { T, slot } = makeTrial({});
  assert.equal(T.qualityWeek().total, 0);
  T.mount(slot);
  assert.ok(slot.innerHTML.includes("Aucun bilan d'appel navigateur dans les 7 derniers jours"));
});

test("P5-8 : étape 4 — le texte suit le routage RÉEL du 873, jamais l'ancien mensonge", () => {
  const grp = makeTrial({ state: { data: { measuredAt: "2026-12-12T10:00:00-05:00", dids: [{ number: "8734730882", routing: "grp:153153" }] }, actD: null } });
  grp.T.mount(grp.slot);
  assert.ok(grp.slot.innerHTML.includes("pointe sur le groupe"), "routage groupe lu dans la photo");
  const acc = makeTrial({ state: { data: { measuredAt: "2026-12-12T10:00:00-05:00", dids: [{ number: "8734730882", routing: "account:589344" }] }, actD: null } });
  acc.T.mount(acc.slot);
  assert.ok(acc.slot.innerHTML.includes("n'est PAS en service"), "routage compte : le groupe est dit hors service");
  const unk = makeTrial({});
  unk.T.mount(unk.slot);
  assert.ok(unk.slot.innerHTML.includes("non lisible dans cette photo"), "routage inconnu : repli daté honnête");
  for (const s of [grp.slot, acc.slot, unk.slot])
    assert.ok(!s.innerHTML.includes("aucun numéro ne pointe dessus"), "l'ancien texte faux ne doit plus jamais sortir");
});
