// Tests de la Phase 4 — module Téléphone débranchable (phone.js).
// Même patron que les autres suites : extraction de tranches,
// stubs, aucun vrai DOM. Lancer : node --test test_phone_module.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const mod = readFileSync(new URL("./phone.js", import.meta.url), "utf8");
const manifest = JSON.parse(readFileSync(new URL("./deploy-manifest.json", import.meta.url), "utf8"));
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
const flush = () => new Promise((r) => setTimeout(r, 0));

/* --- Structure : accrochage minimal, aucun préchargement --- */
test("structure : aucun <script src> statique, un seul bloc inline", () => {
  assert.ok(!html.includes("<script src"), "balise script externe statique trouvée");
  assert.ok(!/<script[^>]+phone\.js/.test(html), "phone.js référencé par une balise statique");
  assert.equal(html.split("<script>").length - 1, 1, "un seul bloc <script> inline");
});

test("structure : le stub d'accrochage est en place et borné par ses marqueurs", () => {
  assert.ok(script.includes("/* PHONE-HOOK-BEGIN"), "marqueur de début absent");
  assert.ok(script.includes("/* PHONE-HOOK-END */"), "marqueur de fin absent");
  assert.ok(script.includes("function ensurePhone()"), "ensurePhone absent");
  assert.ok(script.includes('s.src="phone.js"'), "le stub ne charge pas phone.js");
  assert.ok(script.includes('fetch("phone.js",{method:"HEAD"})'), "sonde de présence absente");
  assert.ok(script.includes("data-phone-retry"), "bouton réessayer absent du stub");
  assert.ok(script.includes("ALLTABS().map"), "la navigation n'utilise pas ALLTABS");
});

test("structure : phone.js se parse et expose GWPhone", () => {
  assert.doesNotThrow(() => new Function(mod), "phone.js ne se parse plus");
  assert.ok(mod.includes("window.GWPhone={"), "export GWPhone absent");
  for (const m of ["viewPhone:viewPhoneImpl", "handle:handlePhoneAction", "init:phoneInit", "registerAdapter:phoneRegisterAdapter"])
    assert.ok(mod.includes(m), "membre GWPhone absent : " + m);
});

test("structure : zéro secret et clés de stockage sous le seul préfixe du module", () => {
  assert.ok(!/VOIPMS_API_PASSWORD|VOIPMS_API_USERNAME|api[_-]?password|sip[_-]?password\s*[:=]/i.test(mod),
    "une référence à un secret traîne dans phone.js");
  const literals = [...mod.matchAll(/"goodone\.[^"]*"/g)].map((m) => m[0]);
  assert.ok(literals.length >= 1, "aucune clé goodone.* trouvée (préfixe attendu)");
  for (const lit of literals)
    assert.ok(lit.startsWith('"goodone.phone.'), "clé hors préfixe du module : " + lit);
});

test("manifeste : phone.js est listé, canaux vercel + script + pages", () => {
  /* Le canal pages a été accordé le 2026-12-11 (commit 17f71390) :
     Jean-Martin a approuvé l'ajout de phone.js au cron de synchro,
     qui le pousse désormais vers gh-pages comme index.html/admin.js. */
  const entry = manifest.files.find((f) => f.path === "phone.js");
  assert.ok(entry, "phone.js absent de deploy-manifest.json");
  assert.deepEqual([...entry.channels].sort(), ["pages", "script", "vercel"]);
});

/* --- Chargement paresseux + sonde de présence (stub d'index.html) --- */
const tabsLine = html.slice(html.indexOf("const TABS="), html.indexOf("\n", html.indexOf("const TABS=")));
function makeLoader(fetchImpl) {
  const stub = script.slice(script.indexOf("let gwPhonePresent"), script.indexOf("/* PHONE-HOOK-END */"));
  const scripts = [];
  const win = {};
  const doc = {
    createElement: () => { const el = { src: "", async: false, onload: null, onerror: null }; scripts.push(el); return el; },
    head: { appendChild: () => {} },
    documentElement: { appendChild: () => {} },
  };
  let renders = 0;
  const api = new Function(
    "window", "document", "state", "render", "fetch",
    tabsLine + "\n" + stub + ";return {probePhone, ensurePhone, viewPhone, ALLTABS, present:()=>gwPhonePresent, failed:()=>gwPhoneFailed}"
  )(win, doc, { view: "telephone" }, () => { renders++; }, fetchImpl);
  return { api, scripts, win, renders: () => renders };
}

test("paresseux : aucun téléchargement avant la première vue Téléphone", async () => {
  const { api, scripts } = makeLoader(async () => ({ ok: true }));
  assert.equal(scripts.length, 0, "un script a été créé avant tout appel");
  const out = api.viewPhone();
  assert.ok(out.includes("Chargement du téléphone"), "écran de chargement absent");
  assert.equal(scripts.length, 1, "le module doit être demandé une fois");
  assert.equal(scripts[0].src, "phone.js");
  api.viewPhone();
  assert.equal(scripts.length, 1, "pas de second téléchargement pendant le chargement");
});

test("sonde : fichier absent (404) → onglet inexistant, navigation inchangée", async () => {
  const { api } = makeLoader(async () => ({ ok: false }));
  api.probePhone();
  await flush();
  assert.equal(api.present(), false, "le module est marqué présent malgré le 404");
  assert.equal(api.ALLTABS().length, 6, "l'onglet Téléphone apparaît sans module");
  assert.ok(!api.ALLTABS().some((t) => t[0] === "telephone"));
});

test("sonde : fichier présent → onglet Téléphone ajouté, re-rendu demandé", async () => {
  const { api, renders } = makeLoader(async () => ({ ok: true }));
  api.probePhone();
  await flush();
  assert.equal(api.present(), true);
  assert.equal(api.ALLTABS().length, 7);
  assert.equal(api.ALLTABS()[6][0], "telephone");
  assert.ok(renders() >= 1, "render() n'a pas été rappelé après la sonde");
});

test("sonde : fetch indisponible → aucun plantage, onglet absent", async () => {
  const { api } = makeLoader(undefined);
  assert.doesNotThrow(() => api.probePhone());
  await flush();
  assert.equal(api.present(), false);
});

test("échec de chargement : message clair + retry, pas de boucle", async () => {
  const { api, scripts } = makeLoader(async () => ({ ok: true }));
  api.viewPhone();
  scripts[0].onerror();
  await flush();
  const out = api.viewPhone();
  assert.ok(out.includes("Module téléphone non chargé"), "message d'échec absent");
  assert.ok(out.includes("data-phone-retry"), "bouton réessayer absent");
  assert.equal(scripts.length, 1, "relance automatique en boucle");
});

test("après chargement, viewPhone délègue au module", async () => {
  const { api, scripts, win } = makeLoader(async () => ({ ok: true }));
  api.viewPhone();
  win.GWPhone = { viewPhone: () => "PHONE-OK" };
  scripts[0].onload();
  await flush();
  assert.equal(api.viewPhone(), "PHONE-OK");
});

/* --- Le module lui-même (phone.js évalué avec stubs) --- */
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function makePhone(opts = {}) {
  const store = new Map(Object.entries(opts.store || {}));
  const ls = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => { const ks = [...store.keys()]; return i < ks.length ? ks[i] : null; },
    get length() { return store.size; },
  };
  const opened = [];
  const win = { open: (url) => { opened.push(url); return {}; } };
  const fields = opts.fields || {};
  const doc = { getElementById: (id) => (id in fields ? fields[id] : null) };
  const state = { view: "telephone", mode: opts.mode || "complet" };
  let renders = 0;
  const GWPhone = new Function(
    "window", "localStorage", "state", "esc", "kv", "isSimple", "render", "document",
    mod + ";return window.GWPhone"
  )(win, ls, state, esc,
    (k, v) => '<div class="kv">' + k + v + "</div>",
    () => state.mode !== "complet",
    () => { renders++; },
    doc);
  return { GWPhone, store, opened, fields, state, renders: () => renders };
}

test("module : panneau délégué honnête (faits réels, aucun faux état temps réel)", () => {
  const { GWPhone } = makePhone();
  const out = GWPhone.viewPhone();
  for (const m of ["Téléphone délégué à Siperb", "via la passerelle Siperb", "589344_gwphone",
    "ca.voip.ms (POP 105)", "« VoIP.ms »", "Ouvrir le téléphone Siperb",
    "480 Microphone unavailable", "Chrome est recommandé", "8734730882"])
    assert.ok(out.includes(m), "élément absent du panneau : " + m);
  assert.ok(out.includes("Good won ne voit pas l'état des appels en temps réel"),
    "l'honnêteté du mode délégué n'est pas dite");
  for (const fake of ["En communication", "Ça sonne", "Prêt —", "Appel entrant"])
    assert.ok(!out.includes(fake), "faux état temps réel affiché en mode délégué : " + fake);
});

test("module : isolation des réglages — écritures sous goodone.phone.* seulement", async () => {
  const fields = { "phone-adapter": { value: "siperb" }, "phone-recall": { value: "5143828498" } };
  const { GWPhone, store } = makePhone({
    fields,
    store: { "goodone.mask": "1", "autre.app": "x" },
  });
  await GWPhone.init();
  await GWPhone.handle("save-settings");
  for (const k of store.keys())
    assert.ok(k === "goodone.mask" || k === "autre.app" || k.startsWith("goodone.phone."),
      "écriture hors préfixe : " + k);
  assert.equal(store.get("goodone.phone.recallNumber"), "5143828498");
  assert.equal(GWPhone.settings().recallNumber, "5143828498");
  GWPhone.clearSettings();
  assert.ok(![...store.keys()].some((k) => k.startsWith("goodone.phone.")), "clés du module restantes après reset");
  assert.equal(store.get("goodone.mask"), "1", "une clé étrangère a été effacée");
  assert.equal(store.get("autre.app"), "x", "une clé étrangère a été effacée");
});

test("module : Mode Simple masque les réglages, Mode Complet les montre", () => {
  const simple = makePhone({ mode: "simple" });
  assert.ok(!simple.GWPhone.viewPhone().includes("Réglages du module"), "réglages visibles en Mode Simple");
  const complet = makePhone({ mode: "complet" });
  const out = complet.GWPhone.viewPhone();
  assert.ok(out.includes("Réglages du module"), "réglages absents en Mode Complet");
  assert.ok(out.includes("Notre passerelle — pas encore construite"), "l'adaptateur nº 2 doit être annoncé non construit");
});

test("adaptateur Siperb : délégué — ouvre leur téléphone, ne fabrique aucun événement", async () => {
  const { GWPhone, opened } = makePhone();
  const adapter = await GWPhone.init();
  assert.equal(adapter.id, "siperb");
  assert.equal(adapter.mode, "delegated");
  let registered = 0;
  adapter.on("registered", () => { registered++; });
  await adapter.register();
  assert.deepEqual(opened, ["https://www.siperb.com/phone/"], "le téléphone Siperb n'a pas été ouvert");
  assert.equal(registered, 0, "un événement registered fabriqué a été émis en mode délégué");
  const sid = adapter.call("5143828498");
  assert.equal(sid, null, "un faux identifiant de session a été retourné en mode délégué");
  assert.equal(opened.length, 2, "call() délégué doit rouvrir le téléphone Siperb");
  await assert.rejects(() => adapter.answer("x"), /déléguée/, "answer() délégué doit refuser honnêtement");
  await assert.rejects(() => adapter.hangup("x"), /déléguée/);
});

/* Faux adaptateur natif : implémente l'interface de la spec §2.1
   pour prouver que le cœur du module ne dépend que d'elle. */
function makeFakeAdapter() {
  const handlers = {};
  const calls = [];
  return {
    id: "fake", label: "Fausse passerelle", via: "la fausse passerelle", mode: "native",
    calls,
    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    emit(ev, p) { (handlers[ev] || []).forEach((fn) => fn(p)); },
    init(cfg) { calls.push(["init", cfg]); return Promise.resolve(); },
    register() { calls.push(["register"]); return Promise.resolve(); },
    unregister() { calls.push(["unregister"]); return Promise.resolve(); },
    call(num) { calls.push(["call", num]); return "sess1"; },
    answer(id) { calls.push(["answer", id]); return Promise.resolve(); },
    reject(id) { calls.push(["reject", id]); return Promise.resolve(); },
    hangup(id) { calls.push(["hangup", id]); return Promise.resolve(); },
    setMuted() { return Promise.resolve(); },
    sendDtmf() { return Promise.resolve(); },
    destroy() { calls.push(["destroy"]); },
  };
}

test("interface : le cœur pilote un adaptateur natif conforme (machine à états §2.3)", async () => {
  const fields = { "phone-number": { value: "5143828498" } };
  const { GWPhone } = makePhone({
    fields,
    store: { "goodone.phone.adapter": "fake", "goodone.phone.recallNumber": "4388208491" },
  });
  const fake = makeFakeAdapter();
  GWPhone.registerAdapter(fake);
  const adapter = await GWPhone.init();
  assert.equal(adapter, fake, "l'adaptateur enregistré n'est pas celui utilisé");
  const initCfg = fake.calls.find((c) => c[0] === "init")[1];
  assert.equal(initCfg.callerIdDid, "4388208491", "le config ne porte pas le numéro de rappel réglé");
  assert.ok(!/password/i.test(JSON.stringify(initCfg)), "un mot de passe circule dans le config de l'adaptateur");

  fake.emit("registered", { did: "4388208491" });
  assert.equal(GWPhone.lineState().state, "ready");
  assert.ok(GWPhone.viewPhone().includes("Prêt — 4388208491"), "l'état Prêt n'est pas rendu");

  await GWPhone.handle("call");
  assert.deepEqual(fake.calls.filter((c) => c[0] === "call"), [["call", "5143828498"]]);
  assert.equal(GWPhone.sessionState().state, "ringing");
  fake.emit("connected", { sessionId: "sess1", startedAt: 1000 });
  assert.equal(GWPhone.sessionState().state, "connected");
  fake.emit("ended", { sessionId: "sess1", durationSeconds: 65, reason: "raccroché" });
  assert.equal(GWPhone.sessionState().state, "ended");
  assert.equal(GWPhone.sessionState().durationSeconds, 65);

  fake.emit("incoming", { sessionId: "s2", fromNumber: "5141112222" });
  assert.equal(GWPhone.sessionState().state, "ringing-in");
  await GWPhone.handle("answer");
  assert.deepEqual(fake.calls.filter((c) => c[0] === "answer"), [["answer", "s2"]]);
  fake.emit("registrationFailed", { reason: "mot de passe refusé" });
  assert.equal(GWPhone.lineState().state, "failed");
  assert.equal(GWPhone.lineState().reason, "mot de passe refusé");
});

/* --- TEST DE RETRAIT : sans phone.js ni accrochage, l'app est inchangée --- */
function stripPhoneHook(src) {
  let out = src.replace(/\/\* PHONE-HOOK-BEGIN[\s\S]*?\/\* PHONE-HOOK-END \*\//, "");
  out = out.split("\n").filter((l) => !l.includes("/*phone-hook*/")).join("\n");
  out = out.replace("ALLTABS().map", "TABS.map");
  return out;
}

test("retrait : le script dépouillé de l'accrochage ne connaît plus le téléphone", () => {
  const stripped = stripPhoneHook(script);
  for (const m of ["phone.js", "GWPhone", "viewPhone", "probePhone", "ensurePhone", '"telephone"', "Téléphone"])
    assert.ok(!stripped.includes(m), "trace du module après retrait : " + m);
  assert.doesNotThrow(() => new Function(stripped), "le script dépouillé ne se parse plus");
  const tabsLineStripped = stripped.slice(stripped.indexOf("const TABS="), stripped.indexOf("\n", stripped.indexOf("const TABS=")));
  const TABS = new Function(tabsLineStripped + ";return TABS")();
  assert.equal(TABS.length, 6, "la navigation dépouillée doit retrouver ses 6 onglets");
  assert.deepEqual(TABS.map((t) => t[0]), ["apercu", "appels", "numeros", "historique", "sante", "admin"]);
});

test("retrait : avec l'accrochage mais sans le fichier, rien ne change pour l'utilisateur", async () => {
  const { api } = makeLoader(async () => ({ ok: false }));
  api.probePhone();
  await flush();
  assert.equal(api.present(), false);
  assert.deepEqual(api.ALLTABS().map((t) => t[0]),
    ["apercu", "appels", "numeros", "historique", "sante", "admin"],
    "sans phone.js, la navigation doit être celle d'avant le module");
});

/* --- État réel Siperb (action publique public_phone_state) ---
   Le serveur fait foi : phone.js ne fait que consommer le résultat
   de l'action publique via le publicAction du script principal
   (injecté ici par globalThis, comme l'accroche le fait en vrai).
   Aucun secret côté client : le payload simulé ne contient que la
   liste blanche du contrat serveur. */
const LIVE_OK = {
  configured: true, connectionFound: true, connectionEnabled: true,
  registrar: "ca.voip.ms", sbc: "us-east-1-sbc-4.siperb.com",
  sipAccount: "589344_gwphone", phoneOpen: true,
  phoneExpiresAt: "2026-12-11T20:34:30.000Z", phoneLatencyMs: 204,
  measuredAt: "2026-12-11T15:29:30-05:00",
};
async function withPublicAction(impl, fn) {
  globalThis.publicAction = impl;
  try { return await fn(); } finally { delete globalThis.publicAction; }
}

test("état réel : le panneau affiche l'état Siperb fourni par le serveur", async () => {
  await withPublicAction(async (action) => {
    assert.equal(action, "public_phone_state", "mauvaise action publique appelée");
    return { ...LIVE_OK };
  }, async () => {
    const { GWPhone } = makePhone();
    const first = GWPhone.viewPhone();
    assert.ok(!first.includes("État en direct (Siperb)"),
      "un état est affiché avant même la réponse du serveur");
    await flush(); await flush();
    assert.equal(GWPhone.liveState().registrar, "ca.voip.ms");
    const out = GWPhone.viewPhone();
    for (const m of ["État en direct (Siperb)", "Active", "ca.voip.ms",
      "us-east-1-sbc-4.siperb.com", "589344_gwphone", "Ouvert", "expire à", "204 ms"])
      assert.ok(out.includes(m), "élément d'état réel absent : " + m);
    /* Le mode délégué reste honnête : bouton d'ouverture inchangé,
       et l'état des APPELS n'est toujours pas prétendu visible. */
    assert.ok(out.includes("Ouvrir le téléphone Siperb"));
    assert.ok(out.includes("Good won ne voit pas l'état des appels en temps réel"));
  });
});

test("état réel : téléphone web fermé et repli stale signalés honnêtement", async () => {
  await withPublicAction(async () => ({
    ...LIVE_OK, phoneOpen: false, phoneExpiresAt: "2026-12-11T19:00:00.000Z",
    stale: true, cacheAgeSeconds: 125, staleReason: "http_500",
  }), async () => {
    const { GWPhone } = makePhone();
    GWPhone.viewPhone();
    await flush(); await flush();
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("Fermé"), "l'état fermé du téléphone web n'est pas affiché");
    assert.ok(!out.includes("Ouvert"), "un téléphone fermé est affiché ouvert");
    assert.ok(out.includes("Dernier état connu"), "le repli stale n'est pas signalé");
    assert.ok(out.includes("Siperb injoignable"), "la cause du repli n'est pas dite");
  });
});

test("état réel : non configuré côté serveur → mention discrète, panneau intact", async () => {
  await withPublicAction(async () => ({
    configured: false, connectionFound: false, connectionEnabled: false,
    registrar: null, sbc: null, sipAccount: null, phoneOpen: false,
    phoneExpiresAt: null, phoneLatencyMs: null,
    measuredAt: "2026-12-11T15:29:30-05:00",
  }), async () => {
    const { GWPhone } = makePhone();
    GWPhone.viewPhone();
    await flush(); await flush();
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("pas encore configuré côté serveur"),
      "la mention « non configuré » est absente");
    assert.ok(out.includes("Téléphone délégué à Siperb"), "le panneau délégué doit rester");
    assert.ok(out.includes("Ouvrir le téléphone Siperb"));
    assert.ok(!out.includes("État en direct (Siperb)"),
      "un bloc d'état est affiché alors que rien n'est configuré");
  });
});

test("état réel : serveur injoignable (publicAction → null) → mention discrète, rien d'inventé", async () => {
  await withPublicAction(async () => null, async () => {
    const { GWPhone } = makePhone();
    GWPhone.viewPhone();
    await flush(); await flush();
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("État en direct : indisponible pour le moment."),
      "la mention d'indisponibilité est absente");
    assert.equal(GWPhone.liveState(), null, "un état a été inventé après un échec");
    assert.ok(out.includes("Ouvrir le téléphone Siperb"),
      "le panneau délégué doit rester utilisable");
  });
});

test("état réel : connexion introuvable chez Siperb → dit tel quel", async () => {
  await withPublicAction(async () => ({
    ...LIVE_OK, connectionFound: false, connectionEnabled: false,
    registrar: null, sbc: null, sipAccount: null,
  }), async () => {
    const { GWPhone } = makePhone();
    GWPhone.viewPhone();
    await flush(); await flush();
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("Introuvable chez Siperb"),
      "l'absence de connexion n'est pas dite");
    assert.ok(out.includes("Ouvert"),
      "l'état du téléphone web reste lu même sans connexion");
  });
});
