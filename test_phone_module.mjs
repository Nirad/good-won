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
  for (const lit of literals) {
    /* Exception unique, ajoutée le 2026-12-11 avec l'adaptateur
       natif : « goodone.adminPassword » est la clé de SESSION du
       cœur (SS_PWD dans index.html), pas un réglage du module. Le
       module la lit pour l'amorce admin du téléphone natif, et
       l'écrit quand l'utilisateur tape le mot de passe dans le
       panneau — exactement comme l'onglet Admin. Elle vit en
       sessionStorage, jamais en localStorage, et aucun réglage du
       module ne sort de goodone.phone.* (le test d'isolation des
       écritures, plus bas, le vérifie toujours). */
    if (lit === '"goodone.adminPassword"') continue;
    assert.ok(lit.startsWith('"goodone.phone.'), "clé hors préfixe du module : " + lit);
  }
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
  if (opts.docExtra) Object.assign(doc, opts.docExtra);
  if (opts.winExtra) Object.assign(win, opts.winExtra);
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
  /* Le délégué n'est plus le défaut (l'intégré l'est depuis le
     2026-12-11) : ce test l'épingle explicitement. */
  const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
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
  const { GWPhone, opened } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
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
    const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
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
    const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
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
    const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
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
    const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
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

/* --- Adaptateur natif Siperb (SDK headless simulé) ---
   Le SDK officiel (window.phone) et l'action serveur
   phone_bootstrap sont remplacés par des doubles : aucun réseau,
   aucun vrai jeton. Le provisioning simulé est celui d'un
   appareil Script en mode Proxy : son mot de passe est celui de
   la jambe navigateur → Siperb, pas celui de VoIP.ms. */
const BOOT_PROV = {
  SipWssServer: "us-east-1-sbc-4.siperb.com", SipWebsocketPort: 443,
  SipServerPath: "/ws", SipUsername: "deviceuser",
  SipPassword: "proxy-leg-pw", SipDomain: "siperb.com",
  SipContact: "contact1", profileName: "Jean-Martin",
  RegistrationMode: "Proxy", SipJwt: "jwt-fake",
};
const BOOT_OK = {
  configured: true, ready: true, problem: null,
  patConfigured: true, deviceConfigured: true,
  session: { userId: "u-test", sessionToken: "sess-fake" },
  provisioning: BOOT_PROV, measuredAt: "2026-12-11T15:50:00-05:00",
};
function makeFakeSdk() {
  const handlers = {};
  const calls = [];
  return {
    calls,
    On(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return () => {}; },
    emit(ev, p) { (handlers[ev] || []).slice().forEach((fn) => fn(p)); },
    async Init(opts) { calls.push(["Init", opts]); },
    async Dial(num) { calls.push(["Dial", num]); return "sdk-sess-1"; },
    async Answer(id) { calls.push(["Answer", id]); },
    async Decline(id) { calls.push(["Decline", id]); },
    async EndCall(id) { calls.push(["EndCall", id]); },
    async Mute(id) { calls.push(["Mute", id]); },
    async Unmute(id) { calls.push(["Unmute", id]); },
    async SendDtmf(id, tone) { calls.push(["SendDtmf", id, tone]); return true; },
    SipProvider: {
      async Disconnect() { calls.push(["Disconnect"]); },
      async Connect() { calls.push(["Connect"]); },
    },
  };
}
function makeSessionStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _map: m,
  };
}
function bootFetch(result) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push([url, opts]);
    return { ok: true, status: 200, json: async () => ({ ok: true, action: "phone_bootstrap", result }) };
  };
  impl.calls = calls;
  return impl;
}
async function withNativeEnv(env, fn) {
  const prevSs = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;
  globalThis.sessionStorage = env.ss;
  if (env.fetchImpl) globalThis.fetch = env.fetchImpl;
  try { return await fn(); }
  finally {
    if (prevSs === undefined) delete globalThis.sessionStorage; else globalThis.sessionStorage = prevSs;
    globalThis.fetch = prevFetch;
  }
}
const NATIVE_STORE = { "goodone.phone.adapter": "siperb-native" };

test("natif : sans mot de passe admin, le panneau est verrouillé et rien n'est appelé", async () => {
  const ss = makeSessionStorage();
  const fetchImpl = bootFetch(BOOT_OK);
  await withNativeEnv({ ss, fetchImpl }, async () => {
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, winExtra: { phone: makeFakeSdk() } });
    assert.ok(GWPhone.viewPhone().includes("Téléphone intégré"), "le panneau natif n'est pas rendu");
    await GWPhone.init();
    await GWPhone.handle("register");
    assert.equal(GWPhone.nativePhase().phase, "locked", "la phase devrait être verrouillée");
    assert.equal(fetchImpl.calls.length, 0, "l'amorce serveur a été appelée sans mot de passe");
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("phone-admin-pwd"), "le champ de mot de passe est absent");
    assert.ok(out.includes("Déverrouiller et connecter"), "le bouton de déverrouillage est absent");
  });
});

test("natif : verrouillé = pause journalisée et montrée, jamais silencieuse ni répétée", async () => {
  /* Bogue rapporté le 2026-12-12 : le journal montrait
     « Connexion demandée » 3 fois, puis plus rien — la sortie
     verrouillée (pas de mot de passe admin) repartait en
     silence et chaque toucher réécrivait la même ligne. */
  const ss = makeSessionStorage();
  const fetchImpl = bootFetch(BOOT_OK);
  await withNativeEnv({ ss, fetchImpl }, async () => {
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, winExtra: { phone: makeFakeSdk() } });
    await GWPhone.init();
    await GWPhone.handle("register");
    assert.equal(GWPhone.nativePhase().phase, "locked", "la phase devrait être verrouillée");
    const pause = "Amorce en pause — entre ton mot de passe admin pour déverrouiller le téléphone";
    assert.ok(GWPhone.timingLog().some((e) => e.label === pause),
      "la pause verrouillée n'est pas journalisée");
    assert.equal(GWPhone.lineState().state, "failed", "l'échec n'est pas porté à la vue");
    assert.equal(GWPhone.lineState().reason, pause,
      "la raison affichée n'est pas la pause en langage clair");
    const out = GWPhone.viewPhone();
    assert.ok(out.includes(pause), "la raison n'est pas visible dans la carte verrouillée");
    assert.ok(out.includes("Journal de minutage"), "le journal n'est pas visible dans la carte verrouillée");
    assert.ok(out.includes('<label class="flabel" for="phone-admin-pwd">Mot de passe admin</label>'),
      "le champ de mot de passe n'a pas son libellé visible");
    /* Deuxième et troisième touchers : rien ne se répète. */
    const n = GWPhone.timingLog().length;
    await GWPhone.handle("register");
    await GWPhone.handle("register");
    assert.equal(GWPhone.timingLog().length, n,
      "les touchers répétés ont réécrit le journal");
    assert.equal(GWPhone.timingLog().filter((e) => e.label.startsWith("Connexion demandée")).length, 1,
      "la ligne « Connexion demandée » a été répétée");
    assert.equal(fetchImpl.calls.length, 0, "l'amorce serveur a été appelée sans mot de passe");
  });
});

test("natif : déverrouillage → amorce serveur → Init du SDK avec les en-têtes Proxy", async () => {
  const ss = makeSessionStorage();
  const fetchImpl = bootFetch(BOOT_OK);
  const sdk = makeFakeSdk();
  await withNativeEnv({ ss, fetchImpl }, async () => {
    const fields = { "phone-admin-pwd": { value: "pw-admin" } };
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, fields, winExtra: { phone: sdk } });
    await GWPhone.handle("native-unlock");
    assert.equal(ss.getItem("goodone.adminPassword"), "pw-admin",
      "le mot de passe n'a pas été gardé en session comme le fait l'onglet Admin");
    assert.equal(fetchImpl.calls.length, 1, "l'amorce serveur n'a pas été appelée");
    const [url, opts] = fetchImpl.calls[0];
    assert.equal(url, "./api/admin");
    assert.equal(opts.headers["X-Admin-Password"], "pw-admin");
    assert.equal(JSON.parse(opts.body).action, "phone_bootstrap");
    const init = sdk.calls.find((c) => c[0] === "Init");
    assert.ok(init, "phone.Init n'a pas été appelé");
    const o = init[1];
    assert.equal(o.wssServer, "us-east-1-sbc-4.siperb.com");
    assert.equal(o.SipUsername, "deviceuser");
    assert.equal(o["SipPassword"], "proxy-leg-pw",
      "le mot de passe de la jambe Proxy doit venir de l'amorce, pas du code");
    assert.equal(o.ExtraRegisterHeaders["X-Siperb-Sid"], "sess-fake");
    assert.equal(o.ExtraRegisterHeaders.Authorization, "Bearer jwt-fake");
    sdk.emit("SipProviderStatus", "Registered");
    assert.equal(GWPhone.lineState().state, "ready");
    assert.ok(GWPhone.viewPhone().includes("Prêt"), "l'état Prêt n'est pas rendu");
    assert.ok(GWPhone.viewPhone().includes('data-digit="5"'), "le clavier numérique est absent");
  });
});

test("natif : cycle d'appel complet via les événements du SDK (sortant, DTMF, muet, entrant)", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const fields = { "phone-number": { value: "5143828498" } };
    const { GWPhone, store } = makePhone({ store: { ...NATIVE_STORE }, fields, winExtra: { phone: sdk } });
    await GWPhone.init();
    await GWPhone.handle("register");
    sdk.emit("SipProviderStatus", "Registered");
    assert.equal(GWPhone.lineState().state, "ready");

    await GWPhone.handle("call");
    assert.deepEqual(sdk.calls.filter((c) => c[0] === "Dial"), [["Dial", "5143828498"]]);
    assert.equal(GWPhone.sessionState().state, "ringing");
    await flush();
    sdk.emit("OnSessionChange", { Id: "sdk-sess-1", Status: "Ringing" });
    assert.equal(GWPhone.sessionState().id, "sdk-sess-1",
      "l'identifiant réel du SDK n'a pas été adopté");
    sdk.emit("OnCallAnswered", { SessionId: "sdk-sess-1" });
    assert.equal(GWPhone.sessionState().state, "connected");
    await GWPhone.handle("digit", { dataset: { digit: "5" } });
    assert.deepEqual(sdk.calls.filter((c) => c[0] === "SendDtmf"), [["SendDtmf", "sdk-sess-1", "5"]],
      "en appel, le clavier doit envoyer des tons DTMF");
    await GWPhone.handle("mute");
    assert.deepEqual(sdk.calls.filter((c) => c[0] === "Mute"), [["Mute", "sdk-sess-1"]]);
    assert.equal(GWPhone.sessionState().muted, true);
    sdk.emit("OnCallEnded", { SessionId: "sdk-sess-1", TalkTime: 42, ReasonCode: 487, TerminatedBy: "Us" });
    assert.equal(GWPhone.sessionState().state, "ended");
    assert.equal(GWPhone.sessionState().durationSeconds, 42);

    sdk.emit("OnIncomingCall", { SessionId: "sdk-in-1", DID: "5141112222", CallerId: "Testeur" });
    assert.equal(GWPhone.sessionState().state, "ringing-in");
    assert.equal(GWPhone.sessionState().number, "5141112222");
    await GWPhone.handle("answer");
    assert.deepEqual(sdk.calls.filter((c) => c[0] === "Answer"), [["Answer", "sdk-in-1"]]);

    /* Hygiène : ni le jeton de session ni le mot de passe de la
       jambe Proxy ne doivent toucher le stockage du navigateur. */
    for (const [k, v] of store)
      assert.ok(!String(v).includes("sess-fake") && !String(v).includes("proxy-leg-pw"),
        "un secret d'amorce a fui dans localStorage : " + k);
    for (const [k, v] of ss._map)
      assert.ok(k === "goodone.adminPassword" && !String(v).includes("sess-fake"),
        "la session ne doit garder que le mot de passe admin tapé : " + k);
  });
});

test("natif : serveur non configuré (jeton d'appareil manquant) → état honnête + repli délégué", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const fetchImpl = bootFetch({
    ...BOOT_OK, configured: false, ready: false, problem: "not_configured",
    deviceConfigured: false, session: null, provisioning: null,
  });
  await withNativeEnv({ ss, fetchImpl }, async () => {
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, winExtra: { phone: makeFakeSdk() } });
    await GWPhone.init();
    await GWPhone.handle("register");
    assert.equal(GWPhone.nativePhase().phase, "notconfigured");
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("SIPERB_DEVICE_TOKEN"), "la variable manquante n'est pas nommée");
    assert.ok(out.includes("appareil de type « Script »"), "les étapes de configuration ne sont pas dites");
    assert.ok(out.includes("open-delegated"), "le repli vers le téléphone délégué est absent");
  });
});

test("natif : appareil pas en mode Proxy → le panneau explique le refus de sécurité", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const fetchImpl = bootFetch({
    ...BOOT_OK, ready: false, problem: "device_not_proxy", session: null, provisioning: null,
  });
  await withNativeEnv({ ss, fetchImpl }, async () => {
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, winExtra: { phone: makeFakeSdk() } });
    await GWPhone.init();
    await GWPhone.handle("register");
    assert.equal(GWPhone.nativePhase().phase, "problem");
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("mode « Proxy »"), "l'explication du garde-fou Proxy est absente");
    assert.ok(out.includes("vrai mot de passe VoIP.ms"), "la raison de sécurité n'est pas dite");
  });
});

test("natif : SDK inchargeable → échec clair + repli délégué offert, pas de boucle", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const scriptEl = { src: "", async: false, onload: null, onerror: null };
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const { GWPhone } = makePhone({
      store: { ...NATIVE_STORE },
      docExtra: {
        createElement: () => scriptEl,
        head: { appendChild: () => {} },
        documentElement: { appendChild: () => {} },
      },
    });
    await GWPhone.init();
    const pending = GWPhone.handle("register");
    await flush();
    assert.equal(scriptEl.src, "https://cdn.siperb.com/lib/Browser-Phone-SDK/browser-phone-sdk-1.0.208.min.js",
      "le SDK n'est pas chargé depuis le CDN officiel Siperb");
    scriptEl.onerror();
    await pending;
    assert.equal(GWPhone.lineState().state, "failed");
    assert.ok(GWPhone.lineState().reason.includes("SDK Siperb"), "la cause de l'échec n'est pas claire");
    assert.ok(GWPhone.viewPhone().includes("open-delegated"), "le repli délégué n'est pas offert");
  });
});

test("état réel : connexion introuvable chez Siperb → dit tel quel", async () => {
  await withPublicAction(async () => ({
    ...LIVE_OK, connectionFound: false, connectionEnabled: false,
    registrar: null, sbc: null, sipAccount: null,
  }), async () => {
    const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
    GWPhone.viewPhone();
    await flush(); await flush();
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("Introuvable chez Siperb"),
      "l'absence de connexion n'est pas dite");
    assert.ok(out.includes("Ouvert"),
      "l'état du téléphone web reste lu même sans connexion");
  });
});

/* --- Défaut = téléphone intégré (demande de Jean-Martin,
   2026-12-11, après son premier appel intégré réussi) --- */
test("défaut : sans aucun choix stocké, l'adaptateur est le téléphone intégré", async () => {
  const { GWPhone } = makePhone();
  assert.equal(GWPhone.settings().adapter, "siperb-native",
    "le défaut stocké doit être l'intégré");
  const adapter = await GWPhone.init();
  assert.equal(adapter.id, "siperb-native");
  assert.equal(adapter.mode, "native");
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Téléphone intégré"),
    "le panneau intégré n'est pas celui affiché par défaut");
  assert.ok(!out.includes("Téléphone délégué à Siperb"),
    "le panneau délégué s'affiche par défaut");
});

test("défaut : un choix stocké explicitement (délégué) reste respecté", async () => {
  const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
  assert.equal(GWPhone.settings().adapter, "siperb",
    "le choix stocké a été écrasé par le nouveau défaut");
  const adapter = await GWPhone.init();
  assert.equal(adapter.id, "siperb");
  assert.equal(adapter.mode, "delegated");
  assert.ok(GWPhone.viewPhone().includes("Téléphone délégué à Siperb"),
    "le panneau du choix stocké n'est pas affiché");
});

test("réglages : l'intégré est proposé en premier, le délégué en deuxième, libellés clairs", () => {
  const { GWPhone } = makePhone({ mode: "complet" });
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Téléphone intégré (recommandé)"), "libellé de l'intégré absent");
  assert.ok(out.includes("Téléphone Siperb (onglet externe)"), "libellé du délégué absent");
  const iNative = out.indexOf('value="siperb-native"');
  const iDelegated = out.indexOf('value="siperb"');
  assert.ok(iNative >= 0 && iDelegated > iNative,
    "l'intégré doit apparaître avant le délégué dans les réglages");
  assert.ok(out.includes('<option value="siperb-native" selected>'),
    "par défaut, l'option sélectionnée doit être l'intégré");
});

/* --- Délai de son (~5 s) : journal de minutage + préchauffage --- */
test("minutage : chaque étape de la connexion et de l'appel est journalisée et affichée", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const fields = { "phone-number": { value: "5143828498" } };
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, fields, winExtra: { phone: sdk } });
    await GWPhone.init();
    await GWPhone.handle("register");
    sdk.emit("SipProviderStatus", "Registered");
    await GWPhone.handle("call");
    await flush();
    sdk.emit("OnCallAnswered", { SessionId: "sdk-sess-1" });
    sdk.emit("OnSessionTimer", { SessionId: "sdk-sess-1", Timer: 1 });
    const labels = GWPhone.timingLog().map((e) => e.label).join(" | ");
    for (const m of ["Connexion demandée", "Moteur chargé", "Amorce serveur reçue",
      "Moteur initialisé", "Ligne prête", "Appel composé", "Composition envoyée au moteur",
      "Appel répondu", "Premier relevé du compteur"])
      assert.ok(labels.includes(m), "étape absente du journal de minutage : " + m);
    const offsets = GWPhone.timingLog().map((e) => e.offsetSec);
    assert.ok(offsets.every((v, i) => i === 0 || v >= offsets[i - 1]),
      "les horodatages du journal ne sont pas croissants");
    assert.ok(GWPhone.viewPhone().includes("Journal de minutage"),
      "le journal n'est pas affiché dans le panneau");
  });
});

test("minutage : une erreur média du moteur est journalisée, plus avalée en silence", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, winExtra: { phone: sdk } });
    await GWPhone.init();
    await GWPhone.handle("register");
    sdk.emit("OnMediaError", { Type: "AudioOutputError", SessionId: "sdk-sess-1" });
    assert.ok(GWPhone.timingLog().some((e) => e.label.includes("AudioOutputError")),
      "l'erreur média n'apparaît pas dans le journal");
  });
});

test("préchauffage : dès la ligne prête, le micro est demandé une fois puis relâché", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  let gumCalls = 0, stopped = 0;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => { gumCalls++; return { getTracks: () => [{ stop: () => { stopped++; } }] }; } } },
  });
  try {
    await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
      const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, winExtra: { phone: sdk } });
      await GWPhone.init();
      await GWPhone.handle("register");
      sdk.emit("SipProviderStatus", "Registered");
      await flush(); await flush();
      assert.equal(gumCalls, 1, "getUserMedia doit être appelé exactement une fois au préchauffage");
      assert.equal(stopped, 1, "la piste du micro préchauffé doit être relâchée aussitôt");
      assert.ok(GWPhone.timingLog().some((e) => e.label.includes("Micro préchauffé")),
        "le préchauffage du micro n'est pas journalisé");
      sdk.emit("SipProviderStatus", "Registered");
      await flush();
      assert.equal(gumCalls, 1, "le préchauffage ne doit pas se répéter à chaque événement");
    });
  } finally {
    if (navDesc) Object.defineProperty(globalThis, "navigator", navDesc);
    else delete globalThis.navigator;
  }
});

/* --- Phase 5 : test d'écho, qualité mesurée, mode réception,
   carnet de noms (brainstorm téléphone, idées nº 1, 2, 5, 6) --- */

test("phase5 écho : les verdicts sont clairs et disent le geste", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const denied = GWPhone.echoVerdict({ error: { name: "NotAllowedError" } });
  assert.equal(denied.ok, false);
  assert.ok(denied.text.includes("Permission micro refusée"), "le refus de permission n'est pas nommé");
  assert.ok(denied.text.includes("Autoriser"), "le geste de correction n'est pas dit");
  const silent = GWPhone.echoVerdict({ peak: 0 });
  assert.equal(silent.ok, false);
  assert.ok(silent.text.includes("Micro silencieux"), "le micro muet n'est pas détecté");
  const heard = GWPhone.echoVerdict({ peak: 0.5, played: true });
  assert.equal(heard.ok, true);
  assert.ok(heard.text.includes("Micro entendu"), "le cas normal n'est pas confirmé");
  assert.ok(heard.text.includes("50 %"), "le niveau mesuré n'est pas rapporté");
  const noMic = GWPhone.echoVerdict({ error: { name: "NotFoundError" } });
  assert.ok(noMic.text.includes("Aucun microphone"), "l'absence de micro n'est pas dite");
});

test("phase5 écho : sans accès média local, le panneau le dit honnêtement", async () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  await GWPhone.handle("echo-test");
  assert.equal(GWPhone.echoState().phase, "done");
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Tester mon audio"), "le bouton de test d'écho est absent");
  assert.ok(out.includes("Chrome"), "le repli honnête (Chrome) n'est pas proposé");
});

test("phase5 qualité : parseStats lit codec, jitter, perte et RTT d'un rapport WebRTC", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const report = [
    { type: "codec", id: "c1", mimeType: "audio/G722" },
    { type: "codec", id: "c2", mimeType: "audio/opus" },
    { type: "inbound-rtp", kind: "audio", codecId: "c1", jitter: 0.006, packetsLost: 4, packetsReceived: 996 },
    { type: "remote-inbound-rtp", kind: "audio", roundTripTime: 0.048, jitter: 0.005, packetsLost: 3 },
    { type: "candidate-pair", state: "succeeded", currentRoundTripTime: 0.05 },
  ];
  const q = GWPhone.parseStats(report);
  assert.equal(q.codec, "G722", "le codec négocié n'est pas lu");
  assert.equal(Math.round(q.jitterMs), 6, "le jitter inbound n'est pas converti en ms");
  assert.ok(Math.abs(q.lossPct - 0.004) < 1e-9, "la perte n'est pas calculée (perdus / total)");
  assert.equal(Math.round(q.rttMs), 48, "le RTT remote-inbound n'est pas préféré");
  const empty = GWPhone.parseStats(null);
  assert.deepEqual(empty, { codec: null, rttMs: null, jitterMs: null, lossPct: null },
    "un rapport absent doit donner des mesures nulles, pas inventées");
  assert.equal(GWPhone.qualityWord({ mos: 4.3 }), "bonne");
  assert.equal(GWPhone.qualityWord({ mos: 2.5 }), "mauvaise");
  assert.equal(GWPhone.qualityWord({ lossPct: 0.001, jitterMs: 5 }), "bonne");
  assert.equal(GWPhone.qualityWord(null), "", "sans mesure, aucun mot de qualité");
});

test("phase5 qualité : OnSessionStats alimente l'affichage en appel et le bilan persisté", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const fields = { "phone-number": { value: "5143828498" } };
    const { GWPhone, store } = makePhone({ store: { ...NATIVE_STORE }, fields, winExtra: { phone: sdk } });
    await GWPhone.init();
    await GWPhone.handle("register");
    sdk.emit("SipProviderStatus", "Registered");
    await GWPhone.handle("call");
    await flush();
    sdk.emit("OnCallAnswered", { SessionId: "sdk-sess-1" });
    sdk.emit("OnSessionStats", {
      SessionId: "sdk-sess-1",
      CallQuality: { RttMs: 48, JitterMs: 6, PacketLoss: 0.004, Mos: 4.2 },
    });
    assert.ok(GWPhone.qualityNow(), "les mesures du SDK ne sont pas gardées");
    assert.equal(GWPhone.qualityNow().rttMs, 48);
    const live = GWPhone.viewPhone();
    assert.ok(live.includes("Qualité mesurée"), "la ligne qualité en appel est absente");
    assert.ok(live.includes("RTT 48 ms"), "le RTT mesuré n'est pas affiché");
    assert.ok(live.includes("MOS 4.2"), "le MOS mesuré n'est pas affiché");
    sdk.emit("OnCallEnded", { SessionId: "sdk-sess-1", TalkTime: 75, ReasonCode: 487, TerminatedBy: "Us" });
    const log = GWPhone.callLog();
    assert.equal(log.length, 1, "le bilan n'est pas persisté");
    assert.equal(log[0].result, "answered");
    assert.equal(log[0].number, "5143828498");
    assert.equal(log[0].durationSeconds, 75);
    assert.equal(log[0].quality.rttMs, 48, "les mesures ne sont pas versées au bilan");
    assert.equal(log[0].qualitySource, "sdk");
    assert.ok(store.has("goodone.phone.callLog"), "le journal n'est pas sous le préfixe du module");
    const after = GWPhone.viewPhone();
    assert.ok(after.includes("Bilan de l'appel"), "le bilan de fin d'appel n'est pas affiché");
    assert.ok(after.includes("1:15"), "la durée du bilan n'est pas affichée");
  });
});

test("phase5 qualité : le codec se lit sur le RTCPeerConnection porté par la session du SDK", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  const fakePc = {
    getStats: async () => ([
      { type: "codec", id: "c1", mimeType: "audio/G722" },
      { type: "inbound-rtp", kind: "audio", codecId: "c1", jitter: 0.004, packetsLost: 0, packetsReceived: 500 },
      { type: "remote-inbound-rtp", kind: "audio", roundTripTime: 0.03 },
    ]),
  };
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const fields = { "phone-number": { value: "5143828498" } };
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, fields, winExtra: { phone: sdk } });
    await GWPhone.init();
    await GWPhone.handle("register");
    sdk.emit("SipProviderStatus", "Registered");
    await GWPhone.handle("call");
    await flush();
    sdk.emit("OnCallAnswered", { SessionId: "sdk-sess-1" });
    sdk.emit("OnSessionStats", {
      SessionId: "sdk-sess-1", CallQuality: null,
      Session: { RTPSession: { sessionDescriptionHandler: { peerConnection: fakePc } } },
    });
    await flush(); await flush();
    const q = GWPhone.qualityNow();
    assert.ok(q, "aucune mesure alors que le PC est joignable");
    assert.equal(q.codec, "G722", "le codec négocié n'est pas lu par getStats");
    assert.equal(q.qualitySource, undefined, "la forme normalisée ne doit pas porter qualitySource");
    assert.equal(q.source, "webrtc", "la source doit dire que ça vient de getStats");
  });
});

test("phase5 qualité : sans aucune mesure, le bilan le dit au lieu d'inventer", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const fields = { "phone-number": { value: "5143828498" } };
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, fields, winExtra: { phone: sdk } });
    await GWPhone.init();
    await GWPhone.handle("register");
    sdk.emit("SipProviderStatus", "Registered");
    await GWPhone.handle("call");
    await flush();
    sdk.emit("OnCallAnswered", { SessionId: "sdk-sess-1" });
    sdk.emit("OnCallEnded", { SessionId: "sdk-sess-1", TalkTime: 10, ReasonCode: 487, TerminatedBy: "Us" });
    const log = GWPhone.callLog();
    assert.equal(log.length, 1);
    assert.equal(log[0].quality, null, "une qualité a été inventée sans mesure");
    assert.ok(GWPhone.viewPhone().includes("mesures de qualité non reçues"),
      "la limite n'est pas dite dans le bilan affiché");
  });
});

test("phase5 carnet : nom saisi aux réglages, affiché sur l'écran entrant, retrait propre", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const fields = { "phone-contact-num": { value: "514-111-2222" }, "phone-contact-name": { value: "Bob Test" } };
    const { GWPhone, store } = makePhone({ store: { ...NATIVE_STORE }, fields, winExtra: { phone: sdk } });
    await GWPhone.handle("contact-add");
    assert.equal(GWPhone.contactName("5141112222"), "Bob Test", "le nom n'est pas résolu après ajout");
    assert.equal(GWPhone.contactName("+1 (514) 111-2222"), "Bob Test", "la normalisation du numéro ne suit pas");
    assert.ok(store.has("goodone.phone.contacts"), "le carnet n'est pas sous le préfixe du module");
    await GWPhone.init();
    await GWPhone.handle("register");
    sdk.emit("SipProviderStatus", "Registered");
    sdk.emit("OnIncomingCall", { SessionId: "sdk-in-9", DID: "5141112222", CallerId: "" });
    const out = GWPhone.viewPhone();
    assert.ok(out.includes("Bob Test"), "le nom du carnet n'est pas affiché sur l'écran entrant");
    await GWPhone.handle("contact-del", { dataset: { num: "5141112222" } });
    assert.equal(GWPhone.contactName("5141112222"), "", "le nom retiré est encore résolu");
  });
});

test("phase5 carnet : le carnet « Mes gens » du cœur a priorité, le module reste autonome sans lui", () => {
  const withGlobal = makePhone({
    store: {
      ...NATIVE_STORE,
      "goodone.phone.contacts": JSON.stringify({ "5141112222": "Nom Du Module" }),
      "goodone.people": JSON.stringify({ "5141112222": "Nom Global" }),
    },
  });
  assert.equal(withGlobal.GWPhone.contactName("5141112222"), "Nom Global",
    "le carnet du cœur doit gagner sur celui du module");
  const moduleOnly = makePhone({
    store: { ...NATIVE_STORE, "goodone.phone.contacts": JSON.stringify({ "5141112222": "Nom Du Module" }) },
  });
  assert.equal(moduleOnly.GWPhone.contactName("5141112222"), "Nom Du Module",
    "sans carnet du cœur, le carnet du module doit suffire");
  const corrupt = makePhone({
    store: { ...NATIVE_STORE, "goodone.phone.contacts": "{pas du json", "goodone.people": "42" },
  });
  assert.equal(corrupt.GWPhone.contactName("5141112222"), "",
    "un stockage corrompu ne doit ni planter ni inventer un nom");
});

test("phase5 réception : activation honnête sans Wake Lock, arrêt avec bilan de fenêtre", async () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  await GWPhone.handle("reception-on");
  const r = GWPhone.receptionState();
  assert.equal(r.active, true, "le mode réception ne s'active pas");
  assert.ok(r.until > r.startedAt, "l'échéance de la fenêtre n'est pas posée");
  assert.equal(r.wakeLock, false, "sans API Wake Lock, le verrou ne doit pas être prétendu");
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Mode réception"), "la carte réception est absente");
  assert.ok(out.includes("ne sait pas garder l'écran allumé"),
    "l'absence de Wake Lock n'est pas dite honnêtement");
  assert.ok(out.includes("Acrobits reste le chemin fiable"),
    "la limite structurelle de la sonnerie n'est pas écrite dans le panneau");
  await GWPhone.handle("reception-off");
  assert.equal(GWPhone.receptionState().active, false);
  assert.ok(GWPhone.receptionState().endNote.includes("Mode réception terminé"),
    "le bilan de fin de fenêtre n'est pas produit");
});

test("phase5 réception : manqué tracé comme manqué, refusé comme refusé, note d'absence juste", async () => {
  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  const sdk = makeFakeSdk();
  await withNativeEnv({ ss, fetchImpl: bootFetch(BOOT_OK) }, async () => {
    const { GWPhone } = makePhone({ store: { ...NATIVE_STORE }, winExtra: { phone: sdk } });
    await GWPhone.init();
    await GWPhone.handle("register");
    sdk.emit("SipProviderStatus", "Registered");
    const before = Date.now() - 60 * 1000;
    sdk.emit("OnIncomingCall", { SessionId: "sdk-in-1", DID: "5141112222", CallerId: "" });
    sdk.emit("OnCallEnded", { SessionId: "sdk-in-1", ReasonCode: 408, TerminatedBy: "Them" });
    let log = GWPhone.callLog();
    assert.equal(log.length, 1);
    assert.equal(log[0].result, "missed", "un entrant jamais répondu doit être tracé manqué");
    assert.equal(log[0].dir, "in");
    sdk.emit("OnIncomingCall", { SessionId: "sdk-in-2", DID: "5141112222", CallerId: "" });
    await GWPhone.handle("reject");
    sdk.emit("OnCallEnded", { SessionId: "sdk-in-2", ReasonCode: 603, TerminatedBy: "Us" });
    log = GWPhone.callLog();
    assert.equal(log[0].result, "rejected", "un entrant refusé ne doit pas compter comme manqué");
    const note = GWPhone.noteAbsence(before, Date.now());
    assert.ok(note.includes("1 appel(s) manqué(s)"), "la note d'absence ne compte pas que les vrais manqués");
    assert.ok(note.includes("ne voit que les appels arrivés pendant que cette page était ouverte"),
      "la note d'absence ne dit pas sa limite");
  });
});

/* --- Phase 5, lot 2 : Mes gens (formes livrées), À rappeler, bilan 7 jours --- */

test("phase5 lot2 mes gens : la map window.GWMesGens livrée par le cœur (01ab3609) est lue directement et gagne", () => {
  const { GWPhone } = makePhone({
    store: {
      ...NATIVE_STORE,
      "goodone.phone.contacts": JSON.stringify({ "5141112222": "Nom Du Module" }),
      "goodone.people": JSON.stringify({ "5141112222": "Nom Stockage" }),
    },
    winExtra: { GWMesGens: { "5141112222": "Nom Fenêtre", "15143334444": "Nom Onze" } },
  });
  assert.equal(GWPhone.contactName("5141112222"), "Nom Fenêtre",
    "la map GWMesGens doit gagner sur le stockage ET sur le carnet du module");
  assert.equal(GWPhone.contactName("+1 (514) 111-2222"), "Nom Fenêtre",
    "un numéro formaté doit trouver la même entrée de la map");
  assert.equal(GWPhone.contactName("5143334444"), "Nom Onze",
    "une clé à 11 chiffres (« 1… ») de la map doit trouver un numéro à 10 chiffres");
});

test("phase5 lot2 mes gens : la fonction globale mesGensName du cœur est honorée et reçoit des chiffres", () => {
  const people = { "5141112222": "Nom Fonction" };
  const seen = [];
  globalThis.mesGensName = (dg) => {
    seen.push(dg);
    return people[dg] || (dg.length === 11 && dg.charAt(0) === "1" ? people[dg.slice(1)] || "" : "");
  };
  try {
    const { GWPhone } = makePhone({
      store: { ...NATIVE_STORE, "goodone.phone.contacts": JSON.stringify({ "5141112222": "Nom Du Module" }) },
    });
    assert.equal(GWPhone.contactName("+1 (514) 111-2222"), "Nom Fonction",
      "sans map ni stockage, la fonction du cœur doit primer sur le carnet du module");
    assert.ok(seen.length >= 1, "mesGensName n'a pas été appelée");
    assert.equal(seen[0], "5141112222",
      "mesGensName attend des chiffres normalisés, reçu : " + seen[0]);
  } finally {
    delete globalThis.mesGensName;
  }
});

const H_MS = 3600 * 1000;
const isoAt = (ms) => new Date(ms).toISOString();
function bilan(at, number, dir, result, quality) {
  return {
    at, number, name: "", dir, result,
    durationSeconds: result === "answered" ? 30 : 0, reason: "",
    quality: quality || null, qualitySource: quality ? "sdk" : null,
  };
}

test("phase5 lot2 à rappeler : dérivation du journal, sortie automatique au rappel, vidage manuel daté", async () => {
  const now = Date.now();
  const A = "5141112222", B = "5143334444", C = "8195556666", D = "4387778888";
  /* Journal du plus récent au plus ancien, comme phoneLogCall l'écrit. */
  const seed = [
    bilan(isoAt(now - 0.5 * H_MS), B, "out", "answered"),       /* rappel de B, APRÈS son refusé */
    bilan(isoAt(now - 1 * H_MS), A, "in", "missed"),
    bilan(isoAt(now - 2 * H_MS), A, "in", "missed"),
    bilan(isoAt(now - 3 * H_MS), B, "in", "rejected"),          /* acquitté par le sortant plus récent */
    bilan(isoAt(now - 4 * H_MS), C, "in", "failed"),
    bilan(isoAt(now - 5 * H_MS), A, "out", "answered"),         /* sortant AVANT les manqués de A : ne les efface pas */
    bilan(isoAt(now - 6 * H_MS), D, "in", "answered"),          /* répondu : jamais un rappel */
  ];
  const { GWPhone, store } = makePhone({
    store: { ...NATIVE_STORE, "goodone.phone.callLog": JSON.stringify(seed) },
  });
  let rows = GWPhone.callbacks();
  assert.deepEqual(rows.map((r) => r.key), [A, C],
    "seuls A (jamais rappelé depuis) et C doivent rester; B est sorti tout seul, D n'y entre pas");
  assert.equal(rows[0].count, 2, "les deux manqués de A doivent être regroupés en une ligne");
  assert.equal(rows[0].result, "missed");
  assert.equal(rows[1].result, "failed", "un entrant échoué doit figurer au même titre qu'un manqué");

  /* Vidage manuel daté : A acquitté à la date de son manqué le plus récent. */
  GWPhone.dismissCallback(A, isoAt(now - 1 * H_MS));
  rows = GWPhone.callbacks();
  assert.deepEqual(rows.map((r) => r.key), [C], "le vidage manuel doit retirer A sans toucher C");
  assert.ok(store.has("goodone.phone.callbackDismissed"), "le marqueur de vidage n'est pas sous le préfixe du module");

  /* Un NOUVEAU manqué de A, après la date du marqueur, refait surface. */
  const grown = [bilan(isoAt(now), A, "in", "missed"), ...JSON.parse(store.get("goodone.phone.callLog"))];
  store.set("goodone.phone.callLog", JSON.stringify(grown));
  rows = GWPhone.callbacks();
  assert.deepEqual(rows.map((r) => r.key), [A, C], "un manqué postérieur au vidage doit réapparaître");
  assert.equal(rows[0].count, 1, "seul le nouveau manqué compte après le vidage");

  /* Tout marquer fait vide la liste. */
  await GWPhone.handle("callback-done-all");
  assert.deepEqual(GWPhone.callbacks(), [], "« Tout marquer fait » doit vider la liste");
});

test("phase5 lot2 à rappeler : la section est rendue et son bouton Appeler compose pour vrai", async () => {
  const now = Date.now();
  const fields = { "phone-number": { value: "" } };
  const { GWPhone } = makePhone({
    fields,
    store: {
      "goodone.phone.adapter": "fake",
      "goodone.phone.callLog": JSON.stringify([bilan(isoAt(now - H_MS), "5141112222", "in", "missed")]),
    },
  });
  const fake = makeFakeAdapter();
  GWPhone.registerAdapter(fake);
  await GWPhone.init();
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("À rappeler"), "la section À rappeler est absente du panneau");
  assert.ok(out.includes("5141112222"), "le numéro à rappeler n'est pas affiché");
  assert.ok(out.includes('data-phone="callback-call"'), "le bouton Appeler de la ligne est absent");
  assert.ok(out.includes("ne voit que les appels arrivés pendant que cette page était ouverte"),
    "la limite de couverture du module n'est pas dite dans la section");
  await GWPhone.handle("callback-call", { dataset: { num: "5141112222" } });
  assert.deepEqual(fake.calls.filter((c) => c[0] === "call"), [["call", "5141112222"]],
    "le bouton Appeler de la ligne doit composer le numéro de la ligne");
  assert.equal(fields["phone-number"].value, "5141112222",
    "le champ du panneau doit montrer le numéro composé");
});

test("phase5 lot2 bilan 7 jours : médianes sur les seuls mesurés, sans-mesures comptés, vieux bilans exclus", () => {
  const now = Date.now();
  const q = (codec, rttMs, jitterMs, lossPct, mos) => ({ codec, rttMs, jitterMs, lossPct, mos });
  const seed = [
    bilan(isoAt(now - 1 * H_MS), "5141112222", "out", "answered", q("G722", 80, 8, 0.006, 4.1)),
    bilan(isoAt(now - 2 * H_MS), "5141112222", "out", "answered", q("G722", 60, 6, 0.004, 4.3)),
    bilan(isoAt(now - 3 * H_MS), "8195556666", "in", "answered", q("opus", 40, 4, 0.002, 4.5)),
    bilan(isoAt(now - 4 * H_MS), "8195556666", "in", "missed"),
    bilan(isoAt(now - 5 * H_MS), "5143334444", "out", "answered"),
    bilan(isoAt(now - 8 * 24 * H_MS), "5143334444", "out", "answered", q("G711", 10, 1, 0.001, 4.9)), /* hors fenêtre */
  ];
  const { GWPhone } = makePhone({
    store: { ...NATIVE_STORE, "goodone.phone.callLog": JSON.stringify(seed) },
  });
  const w = GWPhone.qualityWeek(now);
  assert.equal(w.total, 5, "le bilan de 8 jours ne doit pas compter dans la fenêtre de 7 jours");
  assert.equal(w.measured, 3, "seuls les bilans avec mesures comptent comme mesurés");
  assert.equal(w.unmeasured, 2, "les bilans sans qualité doivent être comptés comme sans mesures, pas comme zéro");
  assert.equal(w.rttMs, 60, "médiane RTT fausse");
  assert.equal(w.jitterMs, 6, "médiane jitter fausse");
  assert.equal(w.lossPct, 0.004, "médiane perte fausse");
  assert.equal(w.mos, 4.3, "médiane MOS fausse");
  assert.deepEqual(w.codecs, ["G722", "opus"], "les codecs vus dans la fenêtre doivent être listés, sans celui hors fenêtre");
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Qualité — 7 derniers jours"), "le bilan 7 jours est absent de la carte Audio et réception");
  assert.ok(out.includes("3 avec mesures, 2 sans mesures"), "le partage mesurés/sans-mesures n'est pas affiché");
  assert.ok(out.includes("RTT 60 ms"), "la médiane RTT n'est pas affichée au format du bilan d'appel");
  assert.ok(out.includes("G722, opus"), "les codecs négociés ne sont pas affichés");
});

test("phase5 lot2 bilan 7 jours : journal vide → limite dite, aucun chiffre inventé", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const w = GWPhone.qualityWeek();
  assert.deepEqual(
    { total: w.total, measured: w.measured, unmeasured: w.unmeasured, rttMs: w.rttMs, codecs: w.codecs },
    { total: 0, measured: 0, unmeasured: 0, rttMs: null, codecs: [] },
    "un journal vide doit donner un bilan vide, pas des zéros déguisés en mesures");
  assert.ok(GWPhone.viewPhone().includes("Aucun bilan d'appel du module dans les 7 derniers jours"),
    "le cas vide n'est pas dit honnêtement dans le panneau");
  const rows = GWPhone.callbacks();
  assert.deepEqual(rows, [], "journal vide → aucun rappel en attente");
  assert.ok(GWPhone.viewPhone().includes("Aucun rappel en attente"),
    "l'état vide de la section À rappeler n'est pas dit");
});

/* --- Test 2 appels assisté (2026-12-12) : SDK couplé au script de
   test. Le script arme les étapes et le délai, mais chaque appel
   part d'un handle explicite — jamais d'un minuteur. --- */
test("test 2 appels : étapes pilotées par les touchers, délai armé après l'appel 1, aucun appel pendant le délai", async () => {
  const fields = { "phone-number": { value: "" } };
  const { GWPhone } = makePhone({ fields, store: { "goodone.phone.adapter": "fake" } });
  const fake = makeFakeAdapter();
  GWPhone.registerAdapter(fake);
  await GWPhone.init();

  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Test 2 appels — SDK + script"), "la carte de test est absente en mode natif");
  assert.ok(out.includes('data-phone="test-start"'), "le bouton Démarrer est absent");
  assert.equal(GWPhone.testTarget(), "8734730882", "la cible doit être le propre DID (réglage de rappel par défaut)");

  await GWPhone.handle("test-start");
  assert.equal(GWPhone.testState().step, "ready1");

  await GWPhone.handle("test-call");
  assert.deepEqual(fake.calls.filter((c) => c[0] === "call"), [["call", "8734730882"]],
    "l'appel 1 doit composer la cible via l'adaptateur");
  assert.equal(GWPhone.testState().step, "dialed1");
  assert.ok(GWPhone.testState().t1 > 0, "l'heure de départ de l'appel 1 n'est pas journalisée");

  fake.emit("ended", { sessionId: "sess1", durationSeconds: 5, reason: "raccroché" });
  GWPhone.viewPhone(); /* le rendu avance la machine : fin d'appel 1 → délai */
  assert.equal(GWPhone.testState().step, "wait", "après la fin de l'appel 1, le délai doit être armé");

  await GWPhone.handle("test-call"); /* pendant le délai : refusé */
  assert.equal(fake.calls.filter((c) => c[0] === "call").length, 1,
    "aucun appel ne doit partir pendant le délai de 5 s");

  await GWPhone.handle("test-reset");
  assert.equal(GWPhone.testState().step, "idle");
});

test("test 2 appels : carte absente en mode délégué (le délégué ne compose pas dans la page)", () => {
  const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
  assert.ok(!GWPhone.viewPhone().includes("Test 2 appels — SDK + script"),
    "la carte de test ne doit pas apparaître en mode délégué");
});

/* --- Bloc « Scripts d'action » (2026-12-12) : le bloc regroupe
   les scripts du panneau; le script de rappel prend la tête de
   la liste « À rappeler » et compose via l'action ordinaire,
   seulement sur le toucher. --- */
test("scripts d'action : le bloc regroupe les scripts en mode natif, absent en mode délégué", () => {
  const nat = makePhone({ store: { ...NATIVE_STORE } });
  const out = nat.GWPhone.viewPhone();
  assert.ok(out.includes("Scripts d'action"), "le bloc Scripts d'action est absent du panneau natif");
  assert.ok(out.includes("Test 2 appels — SDK + script"), "le test 2 appels doit vivre dans le bloc");
  assert.ok(out.includes("Rappeler le dernier manqué"), "le script de rappel est absent du bloc");
  const del = makePhone({ store: { "goodone.phone.adapter": "siperb" } });
  assert.ok(!del.GWPhone.viewPhone().includes("Scripts d'action"),
    "le bloc ne doit pas apparaître en mode délégué (faux boutons)");
});

test("scripts d'action : rappel du dernier manqué — vide dit vide, un manqué offre le rappel, le toucher compose", async () => {
  const vide = makePhone({ store: { ...NATIVE_STORE } });
  assert.ok(vide.GWPhone.viewPhone().includes("rien à rappeler"),
    "sans manqué en attente, le script doit le dire au lieu d'inventer un numéro");

  const now = Date.now();
  const seed = [
    bilan(isoAt(now - 1 * H_MS), "5141112222", "in", "missed"),
    bilan(isoAt(now - 2 * H_MS), "5141112222", "in", "missed"),
    bilan(isoAt(now - 3 * H_MS), "8195556666", "in", "failed"),
  ];
  const fields = { "phone-number": { value: "" } };
  const { GWPhone } = makePhone({
    fields,
    store: { "goodone.phone.adapter": "fake", "goodone.phone.callLog": JSON.stringify(seed) },
  });
  const fake = makeFakeAdapter();
  GWPhone.registerAdapter(fake);
  await GWPhone.init();
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Composer le rappel"), "le bouton de rappel est absent");
  assert.ok(out.includes("5141112222"), "le dernier manqué (le plus récent) doit être celui offert");
  assert.ok(out.includes("×2"), "les deux manqués du même numéro doivent être comptés");

  await GWPhone.handle("callback-call", { dataset: { num: "5141112222" } });
  assert.deepEqual(fake.calls.filter((c) => c[0] === "call"), [["call", "5141112222"]],
    "le toucher sur « Composer le rappel » doit composer le numéro via l'adaptateur, rien avant");
});

/* --- Mini-script Lua simple (2026-12-12) : maths et variables
   qui marchent pour vrai, parseur maison, jamais d'eval(). --- */
test("mini-script lua : maths, variables, print — pour vrai", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const r = GWPhone.runScript("x = 2\ny = x * 3 + 1\nprint(y)");
  assert.deepEqual(r.out, ["7"]);
  assert.equal(r.error, 0);
  assert.deepEqual(GWPhone.runScript("print(2 + 3 * 4)").out, ["14"], "priorité des opérateurs");
  assert.deepEqual(GWPhone.runScript("print((2 + 3) * 4)").out, ["20"], "parenthèses");
  assert.deepEqual(GWPhone.runScript("print(2 ^ 10)").out, ["1024"], "puissance");
  assert.deepEqual(GWPhone.runScript("local a = 5\nprint(-a + 10 % 3)").out, ["-4"], "local, moins unaire, modulo");
  assert.deepEqual(GWPhone.runScript('print("total : " .. 5)').out, ["total : 5"], "concaténation Lua « .. »");
  assert.deepEqual(GWPhone.runScript("-- rien qu'un commentaire\n\nprint(1)").out, ["1"], "commentaires et lignes vides ignorés");
});

test("mini-script lua : erreurs nommées par ligne, rien de deviné", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const inc = GWPhone.runScript("print(inconnue)");
  assert.equal(inc.error, 1);
  assert.ok(inc.out[0].includes("variable inconnue"), inc.out[0]);
  const div = GWPhone.runScript("x = 1\nprint(x / 0)");
  assert.equal(div.error, 2, "l'erreur doit nommer sa ligne");
  assert.ok(div.out[0].includes("division par zéro"), div.out[0]);
  const txt = GWPhone.runScript('print("a" + 1)');
  assert.equal(txt.error, 1);
  assert.ok(txt.out[0].includes(".."), "« + » sur du texte doit pointer vers « .. » : " + txt.out[0]);
});

test("mini-script lua : variables fournies par le module (manques, journal, cible)", () => {
  const now = Date.now();
  const seed = [bilan(isoAt(now - H_MS), "5141112222", "in", "missed")];
  const { GWPhone } = makePhone({ store: { "goodone.phone.adapter": "fake", "goodone.phone.callLog": JSON.stringify(seed) } });
  assert.deepEqual(GWPhone.runScript("print(manques)").out, ["1"]);
  assert.deepEqual(GWPhone.runScript("print(journal)").out, ["1"]);
  assert.deepEqual(GWPhone.runScript("print(cible)").out, ["8734730882"]);
});

test("mini-script lua : exemples prêts — 7 exemples qui roulent, le 6e est le Plan d'action", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const exs = GWPhone.scriptExamples;
  assert.equal(exs.length, 7, "7 exemples, pas " + exs.length);
  for (const [i, ex] of exs.entries()) {
    const r = GWPhone.runScript(ex.code);
    assert.equal(r.error, 0, "l'exemple « " + ex.title + " » doit rouler sans erreur : " + r.out.join(" | "));
    assert.ok(r.out.length >= 1, "l'exemple « " + ex.title + " » doit afficher quelque chose");
    if (i !== 5)
      assert.deepEqual(r.steps, [], "l'exemple « " + ex.title + " » est du calcul seulement, steps vide");
  }
  assert.deepEqual(GWPhone.runScript(exs[0].code).out, ["Coût pour 120 minutes : 1.08 $"], "exemple 1, chiffres exacts");
  assert.deepEqual(GWPhone.runScript(exs[2].code).out, ["3661 s = 61 min 1 s"], "exemple 3, décomposition exacte");
  /* Exemple 6 : le Plan d'action — le calcul du coût, puis les
     trois actions collectées dans l'ordre (elles ne partent
     qu'à l'exécution automatique, pas au runScript). */
  const plan = GWPhone.runScript(exs[5].code);
  assert.equal(exs[5].title, "Plan d'action");
  assert.deepEqual(plan.out.slice(0, 3),
    ["Après 1 minute(s) : 0.54 $", "Après 2 minute(s) : 1.08 $", "Après 3 minute(s) : 1.62 $"],
    "exemple 6, le calcul du coût d'abord");
  assert.deepEqual(plan.steps, [
    { type: "call", number: "8734730882" },
    { type: "wait", seconds: 5 },
    { type: "sms", number: "8734730882", message: "Le coût total est de 1.62 $" },
  ], "exemple 6, les trois actions collectées dans l'ordre, message assemblé par le calcul");
  const boucle = GWPhone.runScript(exs[6].code);
  assert.equal(boucle.error, 0, "l'exemple de boucle doit rouler sans erreur : " + boucle.out.join(" | "));
  assert.equal(boucle.out[boucle.out.length - 1], "Total : 8.1 $", "exemple 7, total exact");
  assert.deepEqual(boucle.steps, [], "la boucle de l'exemple 7 est du calcul seulement");
});

test("mini-script lua : boucle for — compte, pas, accumulation, imbrication", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  assert.deepEqual(GWPhone.runScript("for i = 1, 3 do\nprint(i)\nend").out, ["1", "2", "3"]);
  assert.deepEqual(GWPhone.runScript("for i = 10, 1, -3 do\nprint(i)\nend").out, ["10", "7", "4", "1"], "pas négatif");
  assert.deepEqual(
    GWPhone.runScript("s = 0\nfor i = 1, 4 do\ns = s + i\nend\nprint(s)").out, ["10"],
    "la variable de boucle et l'accumulateur extérieur doivent marcher");
  assert.deepEqual(
    GWPhone.runScript("for i = 1, 2 do\nfor j = 1, 2 do\nprint(i * 10 + j)\nend\nend").out,
    ["11", "12", "21", "22"], "boucles imbriquées");
  const sansEnd = GWPhone.runScript("for i = 1, 3 do\nprint(i)");
  assert.equal(sansEnd.error, 1, "for sans end : erreur à la ligne du for");
  assert.ok(sansEnd.out[0].includes("sans « end »"), sansEnd.out[0]);
  const trop = GWPhone.runScript("for i = 1, 5000 do\nx = i\nend");
  assert.equal(trop.error, 1);
  assert.ok(trop.out[trop.out.length - 1].includes("trop longue"), "le plafond de 1000 tours doit être dit");
});

test("mini-script lua : les actions sont refusées dans une boucle, nommément, avant de rouler", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const fake = makeFakeAdapter();
  GWPhone.registerAdapter(fake);
  const r = GWPhone.runScript("for i = 1, 3 do\ncall cible\nend");
  assert.equal(r.error, 2, "l'erreur doit nommer la ligne de l'action");
  assert.ok(r.out[0].includes("les actions (call/sms/wait) ne vont pas dans une boucle"), r.out[0]);
  assert.deepEqual(r.steps, [], "aucune étape créée : le refus est statique, avant le premier tour");
  assert.deepEqual(fake.calls.filter((c) => c[0] === "call"), [], "et évidemment aucun appel");
  /* Scan statique : même un print AVANT l'action dans le corps
     ne roule pas — le refus précède toute exécution du corps. */
  const avant = GWPhone.runScript("for i = 1, 3 do\nprint(i)\nwait 5\nend");
  assert.equal(avant.error, 3, "l'erreur nomme la ligne du wait, pas celle du for");
  assert.deepEqual(avant.out,
    ["Erreur ligne 3 : les actions (call/sms/wait) ne vont pas dans une boucle"],
    "rien du corps n'a roulé : le scan passe avant");
  /* Boucle imbriquée : l'action au fond est refusée pareil. */
  const imbrique = GWPhone.runScript("for i = 1, 2 do\nfor j = 1, 2 do\nsms cible, \"x\"\nend\nend");
  assert.equal(imbrique.error, 3);
  assert.ok(imbrique.out[0].includes("ne vont pas dans une boucle"), imbrique.out[0]);
  /* Mais une affectation à une variable nommée « call » dans
     une boucle reste du calcul, pas une action. */
  const varOk = GWPhone.runScript("s = 0\nfor i = 1, 3 do\ncall = i\ns = s + call\nend\nprint(s)");
  assert.equal(varOk.error, 0, varOk.out.join(" | "));
  assert.deepEqual(varOk.out, ["6"]);
});

test("mini-script lua : call/wait/sms — étapes collectées et validées, rien ne part au run", () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const fake = makeFakeAdapter();
  GWPhone.registerAdapter(fake);
  const plan = GWPhone.runScript("call 5141112222\nwait 30\nsms 8195556666, \"allo\"");
  assert.equal(plan.error, 0, plan.out.join(" | "));
  assert.deepEqual(plan.steps, [
    { type: "call", number: "5141112222" },
    { type: "wait", seconds: 30 },
    { type: "sms", number: "8195556666", message: "allo" },
  ], "les trois actions, dans l'ordre du script");
  assert.deepEqual(plan.out, [
    "Action 1 : appeler le 5141112222",
    "Action 2 : attendre 30 s",
    "Action 3 : SMS au 8195556666 : « allo »",
  ], "chaque action collectée est annoncée dans la sortie");
  /* La cible fournie par le module se résout comme un numéro. */
  assert.deepEqual(GWPhone.runScript("call cible").steps, [{ type: "call", number: "8734730882" }]);
  /* Le message du sms peut être assemblé par le calcul. */
  assert.deepEqual(
    GWPhone.runScript("t = 1.62\nsms cible, \"Total : \" .. t .. \" $\"").steps,
    [{ type: "sms", number: "8734730882", message: "Total : 1.62 $" }]);
  /* runScript ne fait que collecter : l'adaptateur n'a rien reçu. */
  assert.deepEqual(fake.calls, [], "la collecte ne doit composer AUCUN appel");
  /* Validations : chacune refuse nommément, à sa ligne. */
  for (const [src, bout] of [
    ["call 123", "au moins 7 chiffres"],
    ["call \"abc\"", "au moins 7 chiffres"],
    ["wait 0", "entre 1 et 3600"],
    ["wait 3601", "entre 1 et 3600"],
    ["wait \"cinq\"", "entre 1 et 3600"],
    ["sms 5141112222 \"allo\"", "« , » attendu"],
    ["sms 5141112222, \"\"", "message non vide"],
    ["sms 123, \"allo\"", "au moins 7 chiffres"],
    ["sms 5141112222, \"" + "x".repeat(321) + "\"", "320 caractères max"],
  ]) {
    const r = GWPhone.runScript(src);
    assert.equal(r.error, 1, "« " + src.slice(0, 24) + "… » doit échouer à la ligne 1");
    assert.ok(r.out[r.out.length - 1].includes(bout),
      "« " + src.slice(0, 24) + "… » : le refus doit dire « " + bout + " » : " + r.out.join(" | "));
  }
  /* Une variable nommée comme une action reste utilisable en calcul. */
  const ok = GWPhone.runScript("call = 3\nprint(call * 2)");
  assert.equal(ok.error, 0);
  assert.deepEqual(ok.out, ["6"], "l'affectation à une variable nommée « call » n'est pas une action");
  assert.deepEqual(ok.steps, []);
});

/* Faux GWAdmin : l'envoi SMS du module Admin, épinglé pour
   prouver le branchement du runner (jamais un vrai envoi). */
function makeFakeAdmin(order, res) {
  const smsCalls = [];
  return {
    smsCalls,
    async sendSms(did, dst, message) {
      smsCalls.push([did, dst, message]);
      if (order) order.push("sms:" + dst);
      return res || { ok: true, result: { status: "success" } };
    },
  };
}

test("mini-script lua : exécution automatique — call, wait, sms partent dans l'ordre sur Exécuter", async () => {
  const order = [];
  const fakeAdmin = makeFakeAdmin(order);
  const fields = {
    "phone-number": { value: "" },
    "phone-script-src": { value: "call 5141112222\nwait 1\nsms 8195556666, \"allo script\"" },
  };
  const { GWPhone } = makePhone({
    fields,
    store: { "goodone.phone.adapter": "fake" },
    winExtra: { GWAdmin: fakeAdmin },
  });
  const fake = makeFakeAdapter();
  const origCall = fake.call.bind(fake);
  fake.call = (num) => { order.push("call:" + num); return origCall(num); };
  GWPhone.registerAdapter(fake);
  await GWPhone.init();

  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  await withNativeEnv({ ss }, async () => {
    await GWPhone.handle("script-run");
  });

  assert.deepEqual(fake.calls.filter((c) => c[0] === "call"), [["call", "5141112222"]],
    "l'action call doit composer une fois, avec le bon numéro, via l'adaptateur");
  assert.deepEqual(fakeAdmin.smsCalls, [["8734730882", "8195556666", "allo script"]],
    "l'action sms doit envoyer une fois, depuis le DID cible, via GWAdmin.sendSms");
  assert.deepEqual(order, ["call:5141112222", "sms:8195556666"],
    "les actions partent dans l'ordre du script");
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Appel lancé vers le 5141112222"), "le journal doit dire l'appel lancé : " + out.slice(0, 400));
  assert.ok(out.includes("Attente de 1 s terminée"), "le journal doit dire l'attente terminée");
  assert.ok(out.includes("SMS envoyé au 8195556666"), "le journal doit dire le SMS envoyé");
  assert.ok(!out.includes('data-phone="plan-'), "aucun bouton d'étape de plan ne doit exister : l'exécution est automatique");
  assert.equal(GWPhone.scriptRunning(), false, "le garde-fou doit être relâché après le run");
});

test("mini-script lua : exécution automatique — SMS sans session Admin, erreur nommée, envoi jamais tenté", async () => {
  const fakeAdmin = makeFakeAdmin(null);
  const fields = {
    "phone-number": { value: "" },
    "phone-script-src": { value: "sms 8195556666, \"allo\"" },
  };
  const { GWPhone } = makePhone({
    fields,
    store: { "goodone.phone.adapter": "fake" },
    winExtra: { GWAdmin: fakeAdmin },
  });
  const fake = makeFakeAdapter();
  GWPhone.registerAdapter(fake);
  await GWPhone.init();

  const ss = makeSessionStorage(); /* aucun mot de passe admin en session */
  await withNativeEnv({ ss }, async () => {
    await GWPhone.handle("script-run");
  });

  assert.deepEqual(fakeAdmin.smsCalls, [], "sans session Admin, l'envoi ne doit même pas être tenté");
  const out = GWPhone.viewPhone();
  /* La sortie du script est échappée (esc) dans le HTML : les
     apostrophes du message y sont en &#39;. */
  assert.ok(out.includes("SMS non envoyé : déverrouille l&#39;Admin d&#39;abord"),
    "l'erreur nommée doit s'afficher : " + out.slice(0, 400));
});

test("mini-script lua : exécution automatique — l'erreur d'envoi réelle est journalisée (invalid_dst)", async () => {
  const fakeAdmin = makeFakeAdmin(null, { ok: false, error: "VoIP.ms a retourné une erreur : invalid_dst" });
  const fields = {
    "phone-number": { value: "" },
    "phone-script-src": { value: "sms 8734730882, \"vers mon propre DID\"" },
  };
  const { GWPhone } = makePhone({
    fields,
    store: { "goodone.phone.adapter": "fake" },
    winExtra: { GWAdmin: fakeAdmin },
  });
  const fake = makeFakeAdapter();
  GWPhone.registerAdapter(fake);
  await GWPhone.init();

  const ss = makeSessionStorage({ "goodone.adminPassword": "pw-admin" });
  await withNativeEnv({ ss }, async () => {
    await GWPhone.handle("script-run");
  });

  assert.equal(fakeAdmin.smsCalls.length, 1, "l'envoi doit être tenté une fois");
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("SMS non envoyé au 8734730882"), "l'échec doit être journalisé : " + out.slice(0, 400));
  assert.ok(out.includes("invalid_dst"), "la vraie erreur renvoyée doit apparaître, pas un message générique");
});

test("mini-script lua : exécution automatique — ligne non connectée, l'appel non lancé est dit honnêtement", async () => {
  const fields = {
    "phone-number": { value: "" },
    "phone-script-src": { value: "call 5141112222" },
  };
  /* Adaptateur natif réel, sans SDK : call() retourne null,
     exactement comme quand la ligne n'est pas connectée. */
  const { GWPhone } = makePhone({ fields, store: { ...NATIVE_STORE } });
  await GWPhone.handle("script-run");
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Appel non lancé vers le 5141112222 : le téléphone n&#39;est pas connecté"),
    "le journal doit dire honnêtement que l'appel n'est pas parti : " + out.slice(0, 400));
});

test("mini-script lua : un bouton d'exemple charge l'exemple dans l'éditeur, sans l'exécuter", async () => {
  const { GWPhone } = makePhone({ store: { ...NATIVE_STORE } });
  const out = GWPhone.viewPhone();
  const boutons = out.split('data-phone="script-example"').length - 1;
  assert.equal(boutons, GWPhone.scriptExamples.length, "un bouton par exemple, pas " + boutons);
  assert.ok(out.includes("Mon solde en minutes"), "bouton d'exemple absent : Mon solde en minutes");
  assert.ok(out.includes("Budget mensuel"), "bouton d'exemple absent : Budget mensuel");
  await GWPhone.handle("script-example", { dataset: { idx: "1" } });
  assert.ok(GWPhone.viewPhone().includes("combien de minutes mon solde peut payer"),
    "l'exemple 2 doit apparaître dans l'éditeur après le toucher");
});

test("mini-script lua : le panneau montre l'éditeur et le bouton Exécuter exécute", async () => {
  const fields = { "phone-script-src": { value: "print(6 * 7 + 1000)" } };
  const { GWPhone } = makePhone({ fields, store: { ...NATIVE_STORE } });
  const out = GWPhone.viewPhone();
  assert.ok(out.includes("Mini-script"), "le bloc mini-script est absent du panneau");
  assert.ok(out.includes('data-phone="script-run"'), "le bouton Exécuter est absent");
  await GWPhone.handle("script-run");
  assert.ok(GWPhone.viewPhone().includes("1042"), "le résultat de l'exécution doit s'afficher dans le panneau");
});

test("mini-script lua : l'exemple choisi s'impose dans le champ après le rendu", async () => {
  const fields = { "phone-script-src": { value: "ancien script à remplacer" } };
  const { GWPhone } = makePhone({ fields, store: { ...NATIVE_STORE } });
  await GWPhone.handle("script-example", { dataset: { idx: "6" } });
  assert.ok(fields["phone-script-src"].value.includes("boucle for"),
    "le champ doit contenir l'exemple 7 après le toucher, pas l'ancien texte");
  assert.ok(GWPhone.viewPhone().includes("boucle for"),
    "le rendu doit aussi contenir l'exemple 7");
});
