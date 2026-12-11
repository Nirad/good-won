"use strict";
/* Good won — module Téléphone, chargé à la demande (Phase 4).
   index.html ne télécharge ce fichier que lorsque l'onglet
   Téléphone s'ouvre pour la première fois (stub ensurePhone du
   script principal, patron ensureAdmin) : avant ça, zéro octet
   de téléphone téléchargé. L'onglet lui-même n'apparaît que si
   le fichier répond présent (sonde HEAD de l'accroche).

   Cartouche débranchable (directive de Jean-Martin, 2026-12-11) :
   un seul fichier, un seul point d'accroche dans index.html,
   réglages uniquement sous « goodone.phone.* ». Retirer le
   fichier + l'accroche (bloc PHONE-HOOK et lignes « phone-hook »
   dans index.html) = l'app revient exactement comme avant.

   ZÉRO SECRET ICI : aucun mot de passe SIP, aucun mot de passe
   API, aucune clé. Le mot de passe SIP du sous-compte dédié
   589344_gwphone vit chez la passerelle (Siperb) et chez
   Jean-Martin — jamais dans Good won, ni dans le code, ni dans
   le stockage du navigateur.

   Adaptateurs (spec PHASE4-TELEPHONE-SPEC.md §2) : le module ne
   parle qu'à la petite interface GWPhoneAdapter (init/register/
   unregister/call/answer/reject/hangup/setMuted/sendDtmf/
   destroy + événements registered/unregistered/
   registrationFailed/incoming/progress/connected/ended/failed).
   Changer de passerelle = changer d'adaptateur, jamais le module.

   V1 = adaptateur « siperb » en MODE DÉLÉGUÉ (spec §2.4) :
   Siperb fournit son propre téléphone web et sa passerelle;
   le module l'ouvre et le dit honnêtement. Aucun état d'appel
   temps réel n'est affiché ni simulé dans Good won : l'état
   réel des appels vit dans l'onglet Siperb.

   ÉTAT RÉEL (2026-12-11) : le panneau lit aussi l'action
   publique « public_phone_state » du serveur, qui interroge
   l'API Siperb avec le PAT gardé en variable d'environnement
   côté serveur (jamais ici, jamais dans le navigateur) et ne
   renvoie qu'une liste blanche : connexion « VoIP.ms »
   trouvée/active, registrar, SBC, compte SIP, téléphone web
   ouvert/fermé + expiration + latence. Non configuré ou
   injoignable côté serveur : le panneau délégué reste, avec
   une mention discrète — jamais de données inventées.

   Configuration future (adaptateur natif nº 2, passerelle
   auto-hébergée) — AUCUN changement serveur n'est construit
   en v1. Quand il viendra, sa configuration publique passera
   par des variables d'environnement côté serveur, lues par
   une future route de configuration, jamais en dur ici :
     GW_PHONE_WSS_URL        adresse publique wss:// de notre
                             passerelle (donnée publique)
     GW_PHONE_GATEWAY_LABEL  libellé de provenance affiché
   Il n'existera AUCUNE variable d'environnement pour un mot
   de passe SIP : côté natif, il sera saisi dans le module et
   gardé en mémoire seulement par défaut (spec §2.1). */

/* ---------- Réglages : préfixe goodone.phone.* seulement ---------- */
const PHONE_LS_PREFIX = "goodone.phone.";
const PHONE_DEFAULTS = { adapter: "siperb", recallNumber: "8734730882" };
function phoneLs() {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; }
}
function phoneSetting(key) {
  const s = phoneLs(); if (!s) return PHONE_DEFAULTS[key];
  try { const v = s.getItem(PHONE_LS_PREFIX + key); return v == null ? PHONE_DEFAULTS[key] : v; } catch (e) { return PHONE_DEFAULTS[key]; }
}
function phoneSetSetting(key, value) {
  const s = phoneLs(); if (!s) return;
  try { if (value == null) s.removeItem(PHONE_LS_PREFIX + key); else s.setItem(PHONE_LS_PREFIX + key, String(value)); } catch (e) {}
}
function phoneSettings() { return { adapter: phoneSetting("adapter"), recallNumber: phoneSetting("recallNumber") }; }
function phoneClearSettings() {
  const s = phoneLs(); if (!s) return;
  try {
    const keys = [];
    for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k && k.indexOf(PHONE_LS_PREFIX) === 0) keys.push(k); }
    keys.forEach(k => s.removeItem(k));
  } catch (e) {}
}

/* ---------- Événements (vocabulaire unique des adaptateurs) ---------- */
function phoneEmitter() {
  const handlers = {};
  return {
    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    emit(ev, payload) { (handlers[ev] || []).slice().forEach(fn => { try { fn(payload); } catch (e) {} }); }
  };
}

/* ---------- Adaptateur nº 1 : Siperb, mode délégué ---------- */
const SIPERB_PHONE_URL = "https://www.siperb.com/phone/";
const PHONE_DELEGATED_REASON = "Action déléguée : elle se fait dans l'onglet Siperb.";
function phoneOpenUrl(url) {
  try { if (typeof window !== "undefined" && window.open) return window.open(url, "_blank"); } catch (e) {}
  return null;
}
function createSiperbAdapter() {
  const em = phoneEmitter();
  let config = null;
  const delegated = () => Promise.reject(new Error(PHONE_DELEGATED_REASON));
  return {
    id: "siperb", label: "Passerelle Siperb", via: "la passerelle Siperb", mode: "delegated",
    on: em.on,
    init(cfg) { config = cfg || {}; return Promise.resolve(); },
    /* Délégué : « s'enregistrer » = ouvrir le téléphone Siperb,
       déjà configuré chez eux. Aucun événement registered n'est
       fabriqué : Good won ne connaît pas l'état réel de la ligne,
       il vit dans l'onglet Siperb. */
    register() { phoneOpenUrl(SIPERB_PHONE_URL); return Promise.resolve(); },
    unregister() { return Promise.resolve(); },
    call() { phoneOpenUrl(SIPERB_PHONE_URL); return null; },
    answer: delegated, reject: delegated, hangup: delegated,
    setMuted: delegated, sendDtmf: delegated,
    destroy() { config = null; }
  };
}

/* ---------- Registre d'adaptateurs + cœur du module ---------- */
const phoneAdapters = { siperb: createSiperbAdapter };
let phoneCurrent = null; /* {adapter, config} */
let phoneLine = { state: "idle", did: "", reason: "" };
let phoneSession = null; /* {id, state, number, name, startedAt, durationSeconds, reason} */

function phoneWire(adapter) {
  adapter.on("registered", p => { phoneLine = { state: "ready", did: (p && p.did) || "", reason: "" }; phoneRerender(); });
  adapter.on("unregistered", () => { phoneLine = { state: "idle", did: "", reason: "" }; phoneSession = null; phoneRerender(); });
  adapter.on("registrationFailed", p => { phoneLine = { state: "failed", did: "", reason: (p && p.reason) || "Échec de connexion" }; phoneRerender(); });
  adapter.on("incoming", p => { phoneSession = { id: p && p.sessionId, state: "ringing-in", number: (p && p.fromNumber) || "", name: (p && p.fromName) || "" }; phoneRerender(); });
  adapter.on("progress", p => { if (phoneSession && (!p || p.sessionId === phoneSession.id)) { phoneSession.state = "ringing"; phoneRerender(); } });
  adapter.on("connected", p => {
    if (!phoneSession) phoneSession = { id: p && p.sessionId, state: "connected", number: "" };
    phoneSession.state = "connected"; phoneSession.startedAt = (p && p.startedAt) || Date.now(); phoneRerender();
  });
  adapter.on("ended", p => { if (phoneSession) { phoneSession.state = "ended"; phoneSession.durationSeconds = p && p.durationSeconds; phoneSession.reason = (p && p.reason) || "raccroché"; } phoneRerender(); });
  adapter.on("failed", p => { if (phoneSession) { phoneSession.state = "failed"; phoneSession.reason = (p && p.reason) || "Échec de l'appel"; } phoneRerender(); });
}
function phoneAdapter() {
  if (phoneCurrent) return phoneCurrent.adapter;
  const st = phoneSettings();
  const factory = phoneAdapters[st.adapter] || phoneAdapters.siperb;
  const adapter = factory();
  phoneWire(adapter);
  phoneCurrent = { adapter: adapter, config: null };
  return adapter;
}
function phoneResetAdapter() {
  if (phoneCurrent && phoneCurrent.adapter && phoneCurrent.adapter.destroy) { try { phoneCurrent.adapter.destroy(); } catch (e) {} }
  phoneCurrent = null; phoneLine = { state: "idle", did: "", reason: "" }; phoneSession = null;
}
function phoneRegisterAdapter(adapter) {
  if (!adapter || !adapter.id || typeof adapter.init !== "function") return;
  phoneAdapters[adapter.id] = () => adapter;
  phoneResetAdapter();
}
async function phoneInit() {
  const st = phoneSettings();
  const adapter = phoneAdapter();
  const config = { displayName: "", callerIdDid: st.recallNumber, settings: st };
  phoneCurrent.config = config;
  await adapter.init(config);
  return adapter;
}
function phoneRerender() {
  try { if (typeof state !== "undefined" && state && state.view === "telephone" && typeof render === "function") render(); } catch (e) {}
}
function phoneFieldVal(id) {
  try { const el = typeof document !== "undefined" ? document.getElementById(id) : null; return el ? String(el.value || "") : ""; } catch (e) { return ""; }
}
function phoneSimple() { try { return typeof isSimple === "function" ? isSimple() : false; } catch (e) { return false; } }

/* ---------- État réel Siperb (action publique public_phone_state) ---------- */
let phoneLiveState = null;   /* dernier résultat connu du serveur */
let phoneLiveAt = 0;         /* Date.now() de la dernière lecture */
let phoneLiveTried = false;  /* au moins une tentative complétée */
let phoneLiveFetching = false;
const PHONE_LIVE_TTL_MS = 30000; /* le serveur cache 60 s; l'écran suit */
async function phoneFetchLiveState() {
  if (phoneLiveFetching) return;
  if (phoneLiveState && Date.now() - phoneLiveAt < PHONE_LIVE_TTL_MS) return;
  const hasPublicAction = typeof publicAction === "function";
  const hasFetch = typeof fetch === "function";
  if (!hasPublicAction && !hasFetch) return;
  phoneLiveFetching = true;
  try {
    let res = null;
    if (hasPublicAction) {
      res = await publicAction("public_phone_state", {});
    } else {
      const r = await fetch("./api/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "public_phone_state", params: {} }) });
      const j = await r.json().catch(() => null);
      res = j && j.ok ? j.result : null;
    }
    if (res && typeof res === "object") { phoneLiveState = res; phoneLiveAt = Date.now(); }
  } catch (e) { /* l'ancien état (ou l'absence d'état) reste affiché */ }
  phoneLiveTried = true;
  phoneLiveFetching = false;
  phoneRerender();
}
function phoneFmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes());
}
function phoneLiveHTML() {
  if (!phoneLiveState) {
    return phoneLiveTried
      ? '<p class="muted" style="font-size:13px;line-height:1.55;margin:.8rem 0 0">État en direct : indisponible pour le moment.</p>'
      : "";
  }
  const s = phoneLiveState;
  if (!s.configured) {
    return '<p class="muted" style="font-size:13px;line-height:1.55;margin:.8rem 0 0">État en direct : pas encore configuré côté serveur.</p>';
  }
  let h = '<div style="margin-top:.9rem">';
  h += kv("État en direct (Siperb)", s.stale ? "Dernier état connu" : "À jour");
  if (!s.connectionFound) {
    h += kv("Connexion « VoIP.ms »", "Introuvable chez Siperb");
  } else {
    h += kv("Connexion « VoIP.ms »", s.connectionEnabled ? "Active" : "Désactivée");
    if (s.registrar) h += kv("Registrar", esc(s.registrar));
    if (s.sbc) h += kv("SBC Siperb", esc(s.sbc));
    if (s.sipAccount) h += kv("Compte SIP", esc(s.sipAccount));
  }
  h += kv("Téléphone web", s.phoneOpen
    ? "Ouvert" + (s.phoneExpiresAt ? " — expire à " + phoneFmtTime(s.phoneExpiresAt) : "")
    : "Fermé");
  if (s.phoneLatencyMs != null) h += kv("Latence du téléphone web", esc(s.phoneLatencyMs) + " ms");
  h += "</div>";
  if (s.stale) {
    h += '<p class="muted" style="font-size:13px;line-height:1.55;margin:.6rem 0 0">Siperb injoignable : dernier état connu affiché'
      + (s.cacheAgeSeconds != null ? " (il y a " + Math.round(s.cacheAgeSeconds) + " s)" : "") + ".</p>";
  }
  return h;
}

/* ---------- Vue du panneau ---------- */
function phoneFactsHTML(st) {
  return kv("Connexion Siperb", "« VoIP.ms » (enregistrement sortant)")
    + kv("Sous-compte VoIP.ms", "589344_gwphone — dédié à l'essai")
    + kv("Serveur d'enregistrement", "ca.voip.ms (POP 105)")
    + kv("Numéro affiché aux correspondants", esc(st.recallNumber || "—"));
}
function phoneNativeHTML(adapter, st) {
  let h = "";
  if (phoneLine.state === "ready") h += kv("État de la ligne", "Prêt" + (phoneLine.did ? " — " + esc(phoneLine.did) : ""));
  else if (phoneLine.state === "failed") h += kv("État de la ligne", "Échec de connexion — " + esc(phoneLine.reason));
  else h += kv("État de la ligne", "Non connecté");
  if (phoneSession) {
    const s = phoneSession;
    if (s.state === "ringing-in") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Appel entrant — ' + esc(s.number || "numéro inconnu") + '</p><p style="margin:.6rem 0 0"><button class="btn" data-phone="answer">Répondre</button> <button class="btn secondary" data-phone="reject">Refuser</button></p>';
    else if (s.state === "ringing") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Ça sonne… ' + esc(s.number || "") + '</p>';
    else if (s.state === "connected") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">En communication — ' + esc(s.number || "") + '</p><p style="margin:.6rem 0 0"><button class="btn" data-phone="hangup">Raccrocher</button></p>';
    else if (s.state === "ended") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Terminé — ' + esc(s.reason || "raccroché") + (s.durationSeconds != null ? " · " + esc(s.durationSeconds) + " s" : "") + '</p>';
    else if (s.state === "failed") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Échec de l\'appel — ' + esc(s.reason || "") + '</p>';
  }
  h += '<div class="frow" style="margin-top:.9rem"><input class="field" id="phone-number" type="tel" placeholder="Numéro à appeler" aria-label="Numéro à appeler"><button class="btn" data-phone="call">Appeler</button></div>';
  if (phoneLine.state !== "ready") h += '<p style="margin:.7rem 0 0"><button class="btn secondary" data-phone="register">Se connecter</button></p>';
  return h;
}
function phoneSettingsHTML(adapter, st) {
  const opts = Object.keys(phoneAdapters).map(id => {
    const a = phoneAdapters[id]();
    return '<option value="' + esc(id) + '"' + (st.adapter === id ? " selected" : "") + ">" + esc(a.label) + (a.mode === "delegated" ? " (délégué)" : "") + "</option>";
  }).join("");
  return '<section class="card admin-section"><h2>Réglages du module</h2>'
    + '<label class="flabel" for="phone-adapter">Passerelle (adaptateur)</label>'
    + '<select class="field" id="phone-adapter">' + opts + '<option value="selfhosted" disabled>Notre passerelle — pas encore construite</option></select>'
    + '<label class="flabel" for="phone-recall">Numéro affiché aux correspondants</label>'
    + '<input class="field" id="phone-recall" type="tel" value="' + esc(st.recallNumber) + '">'
    + '<p style="margin:.8rem 0 0"><button class="btn" data-phone="save-settings">Enregistrer les réglages</button> <button class="btn secondary" data-phone="reset-settings">Réinitialiser le module</button></p>'
    + '<p class="muted" style="font-size:13px;line-height:1.55;margin:.8rem 0 0">Réglages gardés dans ce navigateur seulement (clés goodone.phone.*). Aucun mot de passe ici : il reste chez la passerelle et chez toi.</p></section>';
}
function viewPhoneImpl() {
  const st = phoneSettings();
  const adapter = phoneAdapter();
  let h = '<h1>Téléphone</h1><p class="muted" style="font-size:13px;margin:.2rem 0 .9rem">via ' + esc(adapter.via || "la passerelle") + "</p>";
  if (adapter.mode === "delegated") {
    phoneFetchLiveState(); /* fire-and-forget : phoneRerender() suit */
    h += '<section class="card admin-section"><h2>Téléphone délégué à Siperb</h2>'
      + '<p class="muted" style="font-size:14px;line-height:1.55;margin:0 0 .8rem">Les appels se passent dans l\'onglet Siperb : c\'est leur téléphone qui est branché à ton compte VoIP.ms (essai réussi le 2026-12-11). Good won ne voit pas l\'état des appels en temps réel — rien n\'est simulé ici.</p>'
      + phoneFactsHTML(st)
      + phoneLiveHTML()
      + '<p style="margin:.9rem 0 0"><button class="btn" data-phone="open">Ouvrir le téléphone Siperb</button></p>'
      + '<p class="muted" style="font-size:13px;line-height:1.55;margin:.8rem 0 0">Pour appeler, <b>Chrome est recommandé</b> : le navigateur intégré de certaines applications peut refuser l\'accès au microphone (erreur « 480 Microphone unavailable » vécue pendant l\'essai).</p></section>';
  } else {
    h += '<section class="card admin-section"><h2>Ligne</h2>' + phoneNativeHTML(adapter, st) + "</section>";
  }
  if (!phoneSimple()) h += phoneSettingsHTML(adapter, st);
  return h;
}

/* ---------- Actions (délégation data-phone du script principal) ---------- */
async function handlePhoneAction(act, el) {
  const adapter = phoneAdapter();
  if (act === "open" || act === "register") { await phoneInit(); await adapter.register().catch(() => {}); phoneRerender(); return; }
  if (act === "unregister") { await adapter.unregister().catch(() => {}); phoneRerender(); return; }
  if (act === "call") {
    const num = phoneFieldVal("phone-number").trim();
    await phoneInit();
    const id = adapter.call(num);
    if (id != null) { phoneSession = { id: id, state: "ringing", number: num }; }
    phoneRerender(); return;
  }
  if (act === "answer") { if (phoneSession) await adapter.answer(phoneSession.id).catch(() => {}); return; }
  if (act === "reject") { if (phoneSession) await adapter.reject(phoneSession.id).catch(() => {}); return; }
  if (act === "hangup") { if (phoneSession) await adapter.hangup(phoneSession.id).catch(() => {}); return; }
  if (act === "save-settings") {
    const before = phoneSettings().adapter;
    phoneSetSetting("adapter", phoneFieldVal("phone-adapter") || "siperb");
    phoneSetSetting("recallNumber", phoneFieldVal("phone-recall").trim());
    if (phoneSettings().adapter !== before) phoneResetAdapter();
    phoneRerender(); return;
  }
  if (act === "reset-settings") { phoneClearSettings(); phoneResetAdapter(); phoneRerender(); return; }
}

window.GWPhone={viewPhone:viewPhoneImpl,handle:handlePhoneAction,init:phoneInit,registerAdapter:phoneRegisterAdapter,adapter:phoneAdapter,settings:phoneSettings,clearSettings:phoneClearSettings,lineState:()=>phoneLine,sessionState:()=>phoneSession,liveState:()=>phoneLiveState,refreshLiveState:phoneFetchLiveState,SIPERB_PHONE_URL:SIPERB_PHONE_URL};
