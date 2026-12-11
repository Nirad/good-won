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

   Adaptateur nº 1 = « siperb » en MODE DÉLÉGUÉ (spec §2.4) :
   Siperb fournit son propre téléphone web et sa passerelle;
   le module l'ouvre et le dit honnêtement. Aucun état d'appel
   temps réel n'est affiché ni simulé dans Good won : l'état
   réel des appels vit dans l'onglet Siperb.

   Adaptateur nº 2 = « siperb-native » : le MOTEUR headless de
   Siperb (Browser Phone SDK, chargé depuis leur CDN seulement
   à l'ouverture de l'onglet) avec NOTRE interface — clavier,
   états d'appel réels via les événements du SDK, aucun iframe,
   aucune UI Siperb. L'amorce est durcie : le serveur (action
   ADMIN « phone_bootstrap », mot de passe admin exigé) fait le
   /Login avec le PAT et lit le provisioning de l'appareil
   Script, tous deux en variables d'environnement côté serveur;
   le navigateur ne reçoit que le jeton de session éphémère et
   le provisioning d'un appareil en mode PROXY (le serveur
   refuse le mode direct, dont le provisioning porterait le
   vrai mot de passe VoIP.ms). Le tout vit en MÉMOIRE seulement
   dans ce module : jamais dans le stockage du navigateur.

   ÉTAT RÉEL (2026-12-11) : le panneau délégué lit aussi
   l'action publique « public_phone_state » du serveur, qui
   interroge l'API Siperb avec le PAT gardé en variable
   d'environnement côté serveur (jamais ici) et ne renvoie
   qu'une liste blanche : connexion « VoIP.ms » trouvée/active,
   registrar, SBC, compte SIP, téléphone web ouvert/fermé +
   expiration + latence. Non configuré ou injoignable côté
   serveur : le panneau délégué reste, avec une mention
   discrète — jamais de données inventées.

   Configuration future (passerelle auto-hébergée, spec §4) —
   aucun changement serveur n'est construit pour elle. Quand
   elle viendra, sa configuration publique passera par des
   variables d'environnement côté serveur, lues par une future
   route de configuration, jamais en dur ici :
     GW_PHONE_WSS_URL        adresse publique wss:// de notre
                             passerelle (donnée publique)
     GW_PHONE_GATEWAY_LABEL  libellé de provenance affiché
   Il n'existera AUCUNE variable d'environnement pour un mot
   de passe SIP : côté passerelle à nous, il sera saisi dans le
   module et gardé en mémoire seulement par défaut (spec §2.1). */

/* ---------- Réglages : préfixe goodone.phone.* seulement ---------- */
const PHONE_LS_PREFIX = "goodone.phone.";
/* Défaut = le téléphone INTÉGRÉ (demande de Jean-Martin,
   2026-12-11, après son premier appel réussi) : c'est son
   interface qu'on voit en ouvrant l'onglet Téléphone. Le
   délégué Siperb reste le deuxième choix dans les réglages.
   Un choix explicitement stocké (goodone.phone.adapter) est
   toujours respecté : ce défaut ne s'applique qu'en l'absence
   de choix. */
const PHONE_DEFAULTS = { adapter: "siperb-native", recallNumber: "8734730882" };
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
    id: "siperb", label: "Téléphone Siperb (onglet externe)", via: "la passerelle Siperb", mode: "delegated",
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

/* ---------- Adaptateur nº 2 : Siperb NATIF (SDK headless, notre UI) ----------
   Le moteur est le Browser Phone SDK officiel de Siperb
   (window.phone), chargé paresseusement depuis leur CDN à la
   première connexion — jamais avant. L'interface est 100 %
   celle de Good won : le SDK ne fournit que l'enregistrement,
   les appels et les événements (SipProviderStatus,
   OnIncomingCall, OnSessionChange, OnCallAnswered,
   OnCallFailed, OnCallEnded, OnSessionTimer, OnMediaError —
   référence : docs/reference du repo GitHub Siperb/Web-Phone).

   Amorce (voir le commentaire serveur de phone_bootstrap) :
   le PAT et le Device Token restent côté serveur; le module
   appelle l'action ADMIN phone_bootstrap avec le mot de passe
   admin du tableau (celui de l'onglet Admin, gardé par le cœur
   en session sous la clé ci-dessous — même patron que admin.js)
   et reçoit {session, provisioning} en mémoire seulement.
   Le provisioning d'un appareil en mode Proxy pointe vers les
   SBC de Siperb : son mot de passe est celui de la jambe
   navigateur → Siperb, pas celui de VoIP.ms (qui ne quitte
   jamais les serveurs Siperb). Le serveur refuse tout appareil
   qui n'est pas en mode Proxy.

   DÉFAUT (2026-12-11, demande de Jean-Martin après son premier
   appel intégré réussi) : l'adaptateur par défaut est le NATIF
   — c'est lui qu'on voit en ouvrant l'onglet Téléphone. Le
   délégué reste le deuxième choix dans les réglages, rien
   n'est supprimé, et un choix stocké est toujours respecté.

   DÉLAI DE SON (~5 s sans audio au début de ce premier appel) :
   voir le bloc « Journal de minutage + préchauffage audio »
   plus bas — préchauffage de la connexion et du micro, réveil
   audio au geste, journal horodaté des étapes dans le panneau.
   Ce qui resterait de délai après ça vit dans l'ancrage média
   du SBC Siperb, pas dans ce fichier — le journal le montrera. */
const SIPERB_SDK_URL = "https://cdn.siperb.com/lib/Browser-Phone-SDK/browser-phone-sdk-1.0.208.min.js";
const SIPERB_MEDIA_URL = "https://cdn.siperb.com/media/";
/* Clé de session du cœur (SS_PWD dans index.html) : le module la
   LIT pour l'amorce admin, et l'écrit quand l'utilisateur tape le
   mot de passe ici — exactement comme l'onglet Admin le ferait.
   Ce n'est pas un réglage du module : rien de ceci ne va dans
   goodone.phone.* ni dans localStorage. */
const PHONE_ADMIN_SS_KEY = "goodone.adminPassword";
function phoneSs() {
  try { return typeof sessionStorage !== "undefined" ? sessionStorage : null; } catch (e) { return null; }
}
function phoneAdminPassword() {
  const s = phoneSs(); if (!s) return "";
  try { return s.getItem(PHONE_ADMIN_SS_KEY) || ""; } catch (e) { return ""; }
}
function phoneSetAdminPassword(pwd) {
  const s = phoneSs(); if (!s) return;
  try { if (pwd) s.setItem(PHONE_ADMIN_SS_KEY, pwd); else s.removeItem(PHONE_ADMIN_SS_KEY); } catch (e) {}
}
async function phoneFetchBootstrap(pwd) {
  const r = await fetch("./api/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Password": pwd },
    body: JSON.stringify({ action: "phone_bootstrap", params: {} }),
  });
  if (r.status === 401) { const err = new Error("admin_refused"); err.code = "admin_refused"; throw err; }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok || !j.result) { const err = new Error("bootstrap_failed"); err.code = "bootstrap_failed"; throw err; }
  return j.result;
}

/* Chargement paresseux du SDK : une seule injection, promesse
   mémorisée; échec = promesse rejetée et oubliée (on peut
   réessayer), jamais de boucle. */
let phoneSdkPromise = null;
function phoneSdkGlobal() {
  try { if (typeof phone !== "undefined" && phone) return phone; } catch (e) {}
  try { if (typeof window !== "undefined" && window.phone) return window.phone; } catch (e) {}
  return null;
}
function phoneLoadSdk() {
  const ready = phoneSdkGlobal();
  if (ready) return Promise.resolve(ready);
  if (phoneSdkPromise) return phoneSdkPromise;
  phoneSdkPromise = new Promise((resolve, reject) => {
    let done = false;
    const fail = () => { if (!done) { done = true; phoneSdkPromise = null; reject(new Error("sdk_load_failed")); } };
    try {
      const doc = typeof document !== "undefined" ? document : null;
      if (!doc || !doc.createElement) { fail(); return; }
      const s = doc.createElement("script");
      s.src = SIPERB_SDK_URL;
      s.async = true;
      s.onload = () => { const sdk = phoneSdkGlobal(); if (sdk) { done = true; resolve(sdk); } else fail(); };
      s.onerror = fail;
      (doc.head || doc.documentElement).appendChild(s);
      const timer = setTimeout(fail, 20000);
      if (timer && typeof timer.unref === "function") timer.unref();
    } catch (e) { fail(); }
  });
  return phoneSdkPromise;
}

/* État d'amorce de l'adaptateur natif, partagé avec la vue :
   idle | locked | working | notconfigured | problem | error | ready */
let phoneNativePhase = { phase: "idle", problem: null, patConfigured: true, deviceConfigured: true };
let phoneNativeTimer = null; /* secondes, via OnSessionTimer du SDK */
function phoneSetNativePhase(phase, extra) {
  phoneNativePhase = Object.assign(
    { phase: phase, problem: null, patConfigured: true, deviceConfigured: true },
    extra || {});
}
function phoneFmtDuration(sec) {
  if (sec == null || isNaN(sec)) return "";
  const s = Math.max(0, Math.floor(sec));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}
function phoneUpdateTimerDom() {
  try {
    const el = typeof document !== "undefined" ? document.getElementById("phone-timer") : null;
    if (el) el.textContent = phoneFmtDuration(phoneNativeTimer);
  } catch (e) {}
}
/* ---------- Journal de minutage + préchauffage audio ----------
   Bug rapporté par Jean-Martin (2026-12-11) : ~5 secondes sans
   son au début de son premier appel intégré, puis l'audio est
   arrivé et l'appel a bien été. Ce qui est corrigeable de notre
   bord est corrigé ici, et chaque étape est horodatée dans un
   journal affiché dans le panneau (et à la console) pour que le
   prochain test MESURE où passent les secondes :
   - préchauffage de la connexion : dès l'ouverture du panneau,
     si le mot de passe admin est déjà en session, le moteur
     s'initialise et s'enregistre tout de suite (voir
     viewPhoneImpl) au lieu d'attendre un clic de plus;
   - préchauffage du micro : dès la ligne « Prêt », le micro est
     demandé une fois puis relâché aussitôt — autorisation et
     appareil sont chauds quand l'appel part, au lieu d'être
     négociés pendant qu'il sonne;
   - réveil audio au geste : au clic « Appeler » / « Répondre »,
     on tente de réveiller tout contexte audio joignable du
     moteur et tout élément <audio> de média distant déjà en
     pause (politique autoplay : un contexte suspendu = aucun
     son). Le moteur reste une boîte fermée : si rien n'est
     joignable, le journal le dit, on n'invente pas de levier.
   Le reste du délai, s'il en reste après ça, vit dans
   l'ancrage média du SBC Siperb (négociation/relais de leur
   bord) — hors de portée du code d'ici, et le journal le
   montrera : réponse rapide + premier relevé tardif = média. */
let phoneTiming = [];
let phoneTimingT0 = 0;
function phoneLogTiming(label) {
  const now = Date.now();
  if (!phoneTimingT0) phoneTimingT0 = now;
  const entry = { at: now, label: String(label), offsetSec: (now - phoneTimingT0) / 1000 };
  phoneTiming.push(entry);
  if (phoneTiming.length > 14) phoneTiming.splice(0, phoneTiming.length - 14);
  try { if (typeof console !== "undefined" && console.log) console.log("[Good won téléphone +" + entry.offsetSec.toFixed(1) + " s] " + entry.label); } catch (e) {}
  return entry;
}
function phoneTimingHTML() {
  if (!phoneTiming.length) return "";
  let h = '<div style="margin-top:.9rem"><p class="muted" style="font-size:13px;margin:0 0 .3rem">Journal de minutage (diagnostic du délai de son) :</p><ul style="margin:0;padding-left:1.1rem">';
  for (const e of phoneTiming)
    h += '<li class="muted" style="font-size:13px">+' + e.offsetSec.toFixed(1) + " s — " + esc(e.label) + "</li>";
  return h + "</ul></div>";
}
let phoneMicWarmed = false;
async function phoneWarmMic() {
  if (phoneMicWarmed) return;
  phoneMicWarmed = true;
  try {
    const md = typeof navigator !== "undefined" ? navigator.mediaDevices : null;
    if (!md || typeof md.getUserMedia !== "function") {
      phoneLogTiming("Micro : aucun accès média ici, préchauffage ignoré");
      return;
    }
    const stream = await md.getUserMedia({ audio: true });
    try { stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} }); } catch (e) {}
    phoneLogTiming("Micro préchauffé (autorisation et appareil chauds, micro relâché)");
  } catch (e) {
    phoneLogTiming("Micro : préchauffage refusé ou indisponible (" + ((e && e.name) || "erreur") + ")");
  }
}
function phoneResumeAudioContexts() {
  let resumed = 0, played = 0;
  const tryResume = (ctx) => {
    try {
      if (ctx && typeof ctx.resume === "function") { ctx.resume(); resumed++; }
    } catch (e) {}
  };
  try {
    const sdk = phoneSdkGlobal();
    if (sdk) for (const k of ["AudioContext", "audioContext", "AudioCtx", "audioCtx", "ctx"]) tryResume(sdk[k]);
  } catch (e) {}
  try {
    const doc = typeof document !== "undefined" ? document : null;
    if (doc && typeof doc.querySelectorAll === "function") {
      doc.querySelectorAll("audio").forEach(el => {
        try {
          if (el && el.paused && (el.srcObject || el.src) && typeof el.play === "function") {
            const p = el.play(); if (p && typeof p.catch === "function") p.catch(() => {});
            played++;
          }
        } catch (e) {}
      });
    }
  } catch (e) {}
  phoneLogTiming(resumed || played
    ? "Audio réveillé au geste (" + resumed + " contexte(s), " + played + " élément(s) relancé(s))"
    : "Audio : rien de joignable à réveiller de notre bord (le moteur gère son contexte)");
}
function phoneEndReason(p) {
  const code = Number(p && p.ReasonCode) || 0;
  if (code === 486) return "occupé";
  if (code === 603) return "refusé";
  if (code === 408 || code === 480) return "pas de réponse";
  if (code === 487) return "raccroché";
  if (p && p.TerminatedBy === "them") return "terminé par l'autre bout";
  return "raccroché";
}
function phoneFailReason(p) {
  const text = (p && (p.ReasonText || "")) || "";
  if (/microphone|permission/i.test(text)) return "Microphone refusé ou indisponible. Dans le navigateur intégré de l'app, ça arrive (« 480 Microphone unavailable ») : ouvre Good won dans Chrome et autorise le micro.";
  if (/register/i.test(text)) return "Le téléphone n'est pas encore enregistré — attends le « Prêt » puis réessaie.";
  if (/network|offline/i.test(text)) return "Réseau indisponible pour placer l'appel.";
  return text ? "Échec de l'appel — " + text : "L'appel n'a pas pu être placé.";
}

function createSiperbNativeAdapter() {
  const em = phoneEmitter();
  let config = null;
  let bundle = null;   /* {session, provisioning} — mémoire seulement */
  let sdk = null;
  let inited = false;
  let offs = [];
  let currentId = null;
  let pendingSeq = 0;
  let timerTickLogged = false; /* premier relevé du compteur déjà journalisé pour cette session */

  function sub(ev, fn) {
    try { const off = sdk.On(ev, fn); if (typeof off === "function") offs.push(off); } catch (e) {}
  }
  function wireSdk() {
    sub("SipProviderStatus", (status) => {
      if (status === "Registered") {
        phoneSetNativePhase("ready");
        em.emit("registered", { did: (config && config.callerIdDid) || "" });
      } else if (status === "Failed") {
        em.emit("registrationFailed", { reason: "La passerelle a refusé la connexion (session ou identifiants de l'appareil) — reconnecte-toi; si ça persiste, vérifie l'appareil Script chez Siperb." });
      } else if (status === "Unregistered") {
        em.emit("unregistered", { reason: "closed" });
      }
    });
    sub("OnIncomingCall", (c) => {
      if (!c) return;
      currentId = c.SessionId;
      timerTickLogged = false;
      phoneLogTiming("Appel entrant signalé par le moteur");
      em.emit("incoming", { sessionId: c.SessionId, fromNumber: c.DID || "", fromName: c.CallerId || "" });
    });
    sub("OnSessionChange", (s) => {
      if (!s || !s.Id) return;
      if (currentId && s.Id !== currentId) return;
      if (s.Status === "Ringing") em.emit("progress", { sessionId: s.Id, state: "ringing" });
      else if (s.Status === "InProgress" || s.State === "Established") em.emit("connected", { sessionId: s.Id, startedAt: Date.now() });
    });
    sub("OnCallAnswered", (p) => { if (p) em.emit("connected", { sessionId: p.SessionId, startedAt: Date.now() }); });
    sub("OnSessionTimer", (p) => {
      if (p && (!currentId || p.SessionId === currentId)) {
        phoneNativeTimer = p.Timer; phoneUpdateTimerDom();
        if (!timerTickLogged) {
          timerTickLogged = true;
          /* Le compteur d'appel du moteur ne tourne que si le
             média est établi : c'est notre meilleur repère
             client pour « le son circule ». Un écart long entre
             « Appel répondu » et ce relevé pointe le média
             (ancrage SBC), pas la signalisation. */
          phoneLogTiming("Premier relevé du compteur d'appel — le média circule");
          phoneRerender();
        }
      }
    });
    sub("OnCallFailed", (p) => { em.emit("failed", { sessionId: p && p.SessionId, reason: phoneFailReason(p) }); });
    sub("OnCallEnded", (p) => {
      const dur = p ? (p.TalkTime != null ? p.TalkTime : p.Duration) : null;
      em.emit("ended", { sessionId: p && p.SessionId, durationSeconds: dur, reason: phoneEndReason(p) });
      if (p && p.SessionId === currentId) currentId = null;
      phoneNativeTimer = null;
    });
    sub("OnMediaError", (p) => {
      /* Toutes les erreurs média sont journalisées (avant, seul
         le refus de micro remontait : le reste était avalé en
         silence, donc invisible pour diagnostiquer un délai). */
      phoneLogTiming("Erreur média signalée par le moteur : " + ((p && p.Type) || "type inconnu"));
      if (p && p.Type === "MicrophoneDenied")
        em.emit("failed", { sessionId: p.SessionId, reason: "Microphone refusé ou indisponible. Dans le navigateur intégré de l'app, ça arrive (« 480 Microphone unavailable ») : ouvre Good won dans Chrome et autorise le micro." });
    });
    sub("OnNetworkChanged", (p) => {
      if (p && p.isOnline === false) em.emit("networkDown", {});
      else if (p && p.isOnline) em.emit("networkUp", {});
    });
  }

  async function doRegister() {
    phoneSetNativePhase("working");
    phoneLogTiming("Connexion demandée — chargement du moteur et amorce serveur");
    phoneRerender();
    sdk = await phoneLoadSdk().catch(() => null);
    if (!sdk) {
      phoneSetNativePhase("error");
      em.emit("registrationFailed", { reason: "Le moteur du téléphone (SDK Siperb) n'a pas pu être chargé — vérifie ta connexion, ou utilise le téléphone délégué." });
      phoneRerender();
      return;
    }
    phoneLogTiming("Moteur chargé");
    const pwd = phoneAdminPassword();
    if (!pwd) { phoneSetNativePhase("locked"); phoneRerender(); return; }
    let boot = null;
    try { boot = await phoneFetchBootstrap(pwd); } catch (e) {
      if (e && e.code === "admin_refused") {
        phoneSetAdminPassword("");
        phoneSetNativePhase("locked");
        em.emit("registrationFailed", { reason: "Mot de passe admin refusé — retape-le pour déverrouiller le téléphone." });
      } else {
        phoneSetNativePhase("error");
        em.emit("registrationFailed", { reason: "Le serveur n'a pas pu préparer le téléphone (Siperb injoignable?) — réessaie." });
      }
      phoneRerender();
      return;
    }
    if (!boot.configured) {
      phoneSetNativePhase("notconfigured", { patConfigured: !!boot.patConfigured, deviceConfigured: !!boot.deviceConfigured });
      phoneRerender();
      return;
    }
    if (!boot.ready) {
      phoneSetNativePhase("problem", { problem: boot.problem || "unknown" });
      phoneRerender();
      return;
    }
    phoneLogTiming("Amorce serveur reçue — initialisation du moteur");
    bundle = boot;
    if (!inited) {
      wireSdk();
      const prov = boot.provisioning, sess = boot.session;
      /* Règle des en-têtes Siperb (doc Proxy) : seulement en mode
         Proxy ou vers un serveur *.siperb.com — le serveur a déjà
         refusé tout autre cas, on revérifie ici par prudence. */
      const headers = { "X-Siperb-Sid": sess.sessionToken, "X-Siperb-Uid": sess.userId };
      if (prov.SipJwt) headers.Authorization = "Bearer " + prov.SipJwt;
      const useHeaders = prov.RegistrationMode === "Proxy"
        || String(prov.SipWssServer || "").endsWith(".siperb.com");
      const opts = {
        ProfileUserId: "goodwon",
        wssServer: prov.SipWssServer,
        WebSocketPort: prov.SipWebsocketPort,
        ServerPath: prov.SipServerPath,
        SipUsername: prov.SipUsername,
        SipDomain: prov.SipDomain,
        ContactUserName: prov.SipContact,
        DisplayName: prov.profileName || (config && config.displayName) || "",
        Settings: { MediaLocation: SIPERB_MEDIA_URL },
      };
      /* La valeur vient de l'amorce serveur, jamais du code d'ici. */
      opts["SipPassword"] = prov.SipPassword;
      if (useHeaders) {
        opts.ExtraRegisterHeaders = headers;
        opts.ExtraInviteHeaders = Object.assign({}, headers);
      }
      try { await sdk.Init(opts); inited = true; phoneLogTiming("Moteur initialisé — enregistrement en cours auprès de la passerelle"); }
      catch (e) {
        phoneSetNativePhase("error");
        em.emit("registrationFailed", { reason: "Le moteur n'a pas pu démarrer : " + ((e && e.message) || "erreur inconnue") });
        phoneRerender();
        return;
      }
    } else if (sdk.SipProvider && typeof sdk.SipProvider.Connect === "function") {
      try { await sdk.SipProvider.Connect(); } catch (e) {}
    }
    phoneRerender();
  }

  return {
    id: "siperb-native", label: "Téléphone intégré (recommandé)", via: "la passerelle Siperb", mode: "native",
    on: em.on,
    init(cfg) { config = cfg || {}; return Promise.resolve(); },
    register() { return doRegister(); },
    async unregister() {
      if (sdk && sdk.SipProvider && typeof sdk.SipProvider.Disconnect === "function") {
        try { await sdk.SipProvider.Disconnect(); } catch (e) {}
      }
      em.emit("unregistered", { reason: "manual" });
    },
    call(number) {
      if (!sdk || !inited) return null;
      const num = String(number || "").trim();
      if (!num) return null;
      /* phone.Dial est asynchrone : on retourne un identifiant
         provisoire, le cœur adopte le vrai dès le premier
         événement du SDK (voir phoneWire, préfixe gw-pending-). */
      const pendingId = "gw-pending-" + (++pendingSeq);
      timerTickLogged = false;
      phoneLogTiming("Composition envoyée au moteur : " + num);
      let dialResult = null;
      try { dialResult = sdk.Dial(num); } catch (e) { dialResult = null; }
      if (dialResult && typeof dialResult.then === "function") {
        dialResult.then((id) => { if (id) currentId = id; }).catch(() => {});
      }
      return pendingId;
    },
    answer(id) { return sdk && inited ? sdk.Answer(id) : Promise.resolve(); },
    reject(id) { return sdk && inited ? sdk.Decline(id) : Promise.resolve(); },
    hangup(id) { return sdk && inited ? sdk.EndCall(id) : Promise.resolve(); },
    setMuted(id, muted) {
      if (!sdk || !inited) return Promise.resolve();
      return muted ? sdk.Mute(id) : sdk.Unmute(id);
    },
    sendDtmf(id, digit) { return sdk && inited ? sdk.SendDtmf(id, digit) : Promise.resolve(); },
    destroy() {
      offs.forEach((off) => { try { off(); } catch (e) {} });
      offs = [];
      if (sdk && inited && sdk.SipProvider && typeof sdk.SipProvider.Disconnect === "function") {
        try { sdk.SipProvider.Disconnect(); } catch (e) {}
      }
      bundle = null; inited = false; currentId = null;
      phoneSetNativePhase("idle");
      phoneNativeTimer = null;
      config = null;
    }
  };
}

/* ---------- Registre d'adaptateurs + cœur du module ---------- */
/* Ordre du registre = ordre d'affichage dans les réglages :
   l'intégré d'abord (c'est le défaut), le délégué ensuite. */
const phoneAdapters = { "siperb-native": createSiperbNativeAdapter, siperb: createSiperbAdapter };
let phoneCurrent = null; /* {adapter, config} */
let phoneLine = { state: "idle", did: "", reason: "" };
let phoneSession = null; /* {id, state, number, name, startedAt, durationSeconds, reason} */
let phonePrefill = ""; /* numéro pré-composé (boutons « Appeler » des listes) */

/* Pré-composition depuis l'extérieur (GWPhone.prefill) : le cœur
   appelle ça quand Jean-Martin touche « Appeler » sur une ligne
   d'appel. On garde le numéro en mémoire du module; le panneau
   l'affiche dans le champ quand il se rend, et si le champ est
   déjà à l'écran on le remplit tout de suite. Aucun appel n'est
   déclenché : composer reste le geste de Jean-Martin. */
function phonePrefillNumber(num) {
  phonePrefill = String(num == null ? "" : num).replace(/[^\d+*#]/g, "");
  try {
    const input = typeof document !== "undefined" ? document.getElementById("phone-number") : null;
    if (input) input.value = phonePrefill;
  } catch (e) {}
  return phonePrefill;
}

function phoneWire(adapter) {
  /* Un adaptateur dont l'appel sortant est asynchrone (SDK
     Siperb : phone.Dial retourne une promesse) donne d'abord un
     identifiant provisoire « gw-pending-* »; le premier événement
     qui porte le vrai identifiant le fait adopter par la session. */
  const adopt = (p) => {
    if (phoneSession && p && p.sessionId && phoneSession.id !== p.sessionId
        && String(phoneSession.id || "").indexOf("gw-pending-") === 0)
      phoneSession.id = p.sessionId;
  };
  adapter.on("registered", p => {
    phoneLine = { state: "ready", did: (p && p.did) || "", reason: "" };
    phoneLogTiming("Ligne prête (enregistrée) — les appels peuvent partir tout de suite");
    phoneWarmMic(); /* fire-and-forget : micro chaud avant le premier appel */
    phoneRerender();
  });
  adapter.on("unregistered", () => { phoneLine = { state: "idle", did: "", reason: "" }; phoneSession = null; phoneRerender(); });
  adapter.on("registrationFailed", p => { phoneLine = { state: "failed", did: "", reason: (p && p.reason) || "Échec de connexion" }; phoneRerender(); });
  adapter.on("incoming", p => { phoneSession = { id: p && p.sessionId, state: "ringing-in", number: (p && p.fromNumber) || "", name: (p && p.fromName) || "" }; phoneRerender(); });
  adapter.on("progress", p => { adopt(p); if (phoneSession && (!p || p.sessionId === phoneSession.id)) { phoneSession.state = "ringing"; phoneLogTiming("Ça sonne — la passerelle signale la progression"); phoneRerender(); } });
  adapter.on("connected", p => {
    adopt(p);
    if (!phoneSession) phoneSession = { id: p && p.sessionId, state: "connected", number: "" };
    phoneSession.state = "connected"; phoneSession.startedAt = (p && p.startedAt) || Date.now();
    phoneLogTiming("Appel répondu — le son devrait suivre immédiatement");
    phoneRerender();
  });
  adapter.on("ended", p => { adopt(p); if (phoneSession) { phoneSession.state = "ended"; phoneSession.durationSeconds = p && p.durationSeconds; phoneSession.reason = (p && p.reason) || "raccroché"; phoneLogTiming("Appel terminé (" + phoneSession.reason + ")"); } phoneRerender(); });
  adapter.on("failed", p => { adopt(p); if (phoneSession) { phoneSession.state = "failed"; phoneSession.reason = (p && p.reason) || "Échec de l'appel"; } phoneRerender(); });
}
function phoneAdapter() {
  if (phoneCurrent) return phoneCurrent.adapter;
  const st = phoneSettings();
  const factory = phoneAdapters[st.adapter] || phoneAdapters["siperb-native"];
  const adapter = factory();
  phoneWire(adapter);
  phoneCurrent = { adapter: adapter, config: null };
  return adapter;
}
function phoneResetAdapter() {
  if (phoneCurrent && phoneCurrent.adapter && phoneCurrent.adapter.destroy) { try { phoneCurrent.adapter.destroy(); } catch (e) {} }
  phoneCurrent = null; phoneLine = { state: "idle", did: "", reason: "" }; phoneSession = null;
  phoneSetNativePhase("idle"); phoneNativeTimer = null; phoneMicWarmed = false;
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
  h += '<div class="frow" style="margin-top:.9rem"><input class="field" id="phone-number" type="tel" placeholder="Numéro à appeler" aria-label="Numéro à appeler" value="' + esc(phoneSession && phoneSession.number ? phoneSession.number : phonePrefill) + '"><button class="btn" data-phone="call">Appeler</button></div>';
  if (phoneLine.state !== "ready") h += '<p style="margin:.7rem 0 0"><button class="btn secondary" data-phone="register">Se connecter</button></p>';
  return h;
}
function phoneDialpadHTML() {
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];
  let h = '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:.45rem;margin-top:.7rem;max-width:270px">';
  for (const k of keys)
    h += '<button class="btn secondary" data-phone="digit" data-digit="' + k + '" style="padding:.55rem 0">' + k + "</button>";
  h += "</div>";
  return h;
}
function phoneNativeProblemText(problem) {
  if (problem === "device_not_proxy")
    return "L'appareil Script chez Siperb est en mode WebSocket (direct) : le serveur refuse de remettre son provisioning à un navigateur, parce qu'en mode direct il contiendrait le vrai mot de passe VoIP.ms. Passe l'appareil en mode « Proxy » dans Siperb (Paramètres développeur → l'appareil → Registration Mode), puis réessaie.";
  if (problem === "device_not_script")
    return "Le jeton d'appareil côté serveur ne pointe pas vers un appareil de type « Script » chez Siperb. Vérifie le jeton (SIPERB_DEVICE_TOKEN) ou crée un appareil Script, puis réessaie.";
  if (problem === "provisioning_missing" || problem === "provisioning_incomplete")
    return "Le provisioning de l'appareil Script est vide ou incomplet chez Siperb. Ouvre l'appareil dans Siperb pour le compléter, puis réessaie.";
  return "L'amorce du téléphone a échoué chez Siperb (" + esc(problem || "erreur inconnue") + "). Réessaie; si ça persiste, vérifie l'appareil Script et la connexion « VoIP.ms » chez Siperb.";
}
function phoneDelegatedFallbackHTML() {
  return '<p style="margin:.8rem 0 0"><button class="btn secondary" data-phone="open-delegated">Ouvrir le téléphone Siperb (délégué)</button></p>'
    + '<p class="muted" style="font-size:13px;line-height:1.55;margin:.6rem 0 0">Le téléphone délégué reste disponible en tout temps : c\'est le même compte, dans leur interface.</p>';
}
function phoneSiperbNativeHTML(adapter, st) {
  const ph = phoneNativePhase;
  let h = '<p class="muted" style="font-size:14px;line-height:1.55;margin:0 0 .8rem">Notre interface, le moteur de Siperb : les appels passent par leur Proxy (le même chemin que l\'essai réussi), l\'enregistrement et les états sont réels, et aucun mot de passe VoIP.ms ne touche ce navigateur — l\'amorce se fait côté serveur, derrière ton mot de passe admin.</p>';
  if (ph.phase === "locked") {
    h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:0 0 .6rem">Le téléphone intégré se déverrouille avec le mot de passe admin du tableau (le même que l\'onglet Admin) : le serveur prépare alors la session Siperb, gardée en mémoire seulement.</p>'
      + '<div class="frow"><input class="field" id="phone-admin-pwd" type="password" placeholder="Mot de passe admin" aria-label="Mot de passe admin"><button class="btn" data-phone="native-unlock">Déverrouiller et connecter</button></div>'
      + phoneDelegatedFallbackHTML();
    return h;
  }
  if (ph.phase === "notconfigured") {
    const missing = [];
    if (!ph.patConfigured) missing.push("SIPERB_PAT");
    if (!ph.deviceConfigured) missing.push("SIPERB_DEVICE_TOKEN");
    h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:0 0 .6rem">Pas encore configuré côté serveur : il manque ' + missing.map(m => "<b>" + esc(m) + "</b>").join(" et ") + ' dans les variables d\'environnement Vercel du projet.</p>'
      + '<p class="muted" style="font-size:13px;line-height:1.55;margin:0">Pour SIPERB_DEVICE_TOKEN : dans Siperb → Paramètres développeur, crée un appareil de type « Script » (il naît en mode Proxy — laisse-le comme ça), copie son Device Token (affiché une seule fois) et mets-le dans Vercel, portée Production. Le PAT et le jeton ne se mettent jamais ailleurs que là.</p>'
      + phoneDelegatedFallbackHTML();
    return h;
  }
  if (ph.phase === "problem") {
    h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:0">' + phoneNativeProblemText(ph.problem) + '</p>'
      + '<p style="margin:.8rem 0 0"><button class="btn" data-phone="register">Réessayer</button></p>'
      + phoneDelegatedFallbackHTML()
      + phoneTimingHTML();
    return h;
  }
  if (ph.phase === "error") {
    h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:0">Le téléphone intégré n\'a pas pu démarrer. Réessaie — ou passe par le délégué en attendant.</p>'
      + '<p style="margin:.8rem 0 0"><button class="btn" data-phone="register">Réessayer</button></p>'
      + phoneDelegatedFallbackHTML()
      + phoneTimingHTML();
    return h;
  }
  if (ph.phase === "working") {
    h += '<p class="muted" style="font-size:14px;margin:0">Connexion en cours…</p>' + phoneTimingHTML();
    return h;
  }
  /* idle ou ready : la ligne, la session, le clavier */
  if (phoneLine.state === "ready") h += kv("État de la ligne", "Prêt" + (phoneLine.did ? " — " + esc(phoneLine.did) : ""));
  else if (phoneLine.state === "failed") h += kv("État de la ligne", "Échec de connexion — " + esc(phoneLine.reason));
  else h += kv("État de la ligne", "Non connecté");
  const s = phoneSession;
  if (s) {
    if (s.state === "ringing-in") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Appel entrant — ' + esc(s.number || "numéro inconnu") + (s.name ? " (" + esc(s.name) + ")" : "") + '</p><p style="margin:.6rem 0 0"><button class="btn" data-phone="answer">Répondre</button> <button class="btn secondary" data-phone="reject">Refuser</button></p>';
    else if (s.state === "ringing") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Ça sonne… ' + esc(s.number || "") + '</p><p style="margin:.6rem 0 0"><button class="btn secondary" data-phone="hangup">Annuler</button></p>';
    else if (s.state === "connected") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">En communication — ' + esc(s.number || "") + ' · <span id="phone-timer">' + phoneFmtDuration(phoneNativeTimer) + '</span></p><p style="margin:.6rem 0 0"><button class="btn secondary" data-phone="mute">' + (s.muted ? "Micro actif" : "Muet") + '</button> <button class="btn" data-phone="hangup">Raccrocher</button></p><p class="muted" style="font-size:13px;margin:.5rem 0 0">En appel, le clavier envoie les tons (DTMF).</p>';
    else if (s.state === "ended") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Terminé — ' + esc(s.reason || "raccroché") + (s.durationSeconds != null ? " · " + phoneFmtDuration(s.durationSeconds) : "") + "</p>";
    else if (s.state === "failed") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Échec de l\'appel — ' + esc(s.reason || "") + "</p>";
  }
  h += '<div class="frow" style="margin-top:.9rem"><input class="field" id="phone-number" type="tel" placeholder="Numéro à appeler" aria-label="Numéro à appeler" value="' + (s && s.state !== "connected" ? esc(s.number || "") : esc(phonePrefill)) + '"><button class="btn" data-phone="call">Appeler</button><button class="btn secondary" data-phone="bksp" aria-label="Effacer un chiffre">⌫</button></div>';
  h += phoneDialpadHTML();
  if (phoneLine.state !== "ready")
    h += '<p style="margin:.8rem 0 0"><button class="btn secondary" data-phone="register">Se connecter</button></p>';
  else
    h += '<p style="margin:.8rem 0 0"><button class="btn secondary" data-phone="unregister">Se déconnecter</button></p>';
  h += '<p class="muted" style="font-size:13px;line-height:1.55;margin:.8rem 0 0">Pour appeler, <b>Chrome est recommandé</b> : le navigateur intégré de certaines applications peut refuser l\'accès au microphone (« 480 Microphone unavailable »). Les appels entrants n\'arrivent que si cette page est ouverte et la ligne « Prêt ».</p>';
  h += phoneTimingHTML();
  return h;
}
function phoneSettingsHTML(adapter, st) {
  const opts = Object.keys(phoneAdapters).map(id => {
    const a = phoneAdapters[id]();
    return '<option value="' + esc(id) + '"' + (st.adapter === id ? " selected" : "") + ">" + esc(a.label) + "</option>";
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
  } else if (adapter.id === "siperb-native") {
    /* Préchauffage de la connexion : mot de passe admin déjà en
       session (l'onglet Admin l'a déverrouillé) et ligne pas
       encore connectée → la connexion part tout de suite, sans
       attendre un clic de plus. Quand Jean-Martin compose, le
       moteur est déjà enregistré : l'appel part immédiatement
       au lieu de payer l'initialisation pendant qu'il sonne.
       Différé en microtâche (pas de rendu en pleine
       construction de la vue) et phase revérifiée au départ. */
    if (phoneNativePhase.phase === "idle" && phoneLine.state === "idle" && phoneAdminPassword()) {
      Promise.resolve().then(() => {
        if (phoneNativePhase.phase === "idle" && phoneLine.state === "idle")
          phoneInit().then(() => phoneAdapter().register()).catch(() => {});
      });
    }
    h += '<section class="card admin-section"><h2>Téléphone intégré</h2>' + phoneSiperbNativeHTML(adapter, st) + "</section>";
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
    phonePrefill = ""; /* consommé : le prochain rendu ne réimpose pas le numéro */
    /* Le clic est un vrai geste : c'est le moment de réveiller
       l'audio (politique autoplay) AVANT que l'appel parte. */
    phoneResumeAudioContexts();
    phoneLogTiming("Appel composé : " + num);
    await phoneInit();
    const id = adapter.call(num);
    if (id != null) { phoneSession = { id: id, state: "ringing", number: num }; }
    phoneRerender(); return;
  }
  if (act === "native-unlock") {
    const pwd = phoneFieldVal("phone-admin-pwd");
    if (pwd) {
      phoneSetAdminPassword(pwd);
      await phoneInit();
      await adapter.register().catch(() => {});
    }
    phoneRerender(); return;
  }
  if (act === "open-delegated") { phoneOpenUrl(SIPERB_PHONE_URL); return; }
  if (act === "digit") {
    const d = el && el.dataset ? String(el.dataset.digit || "") : "";
    if (!d) return;
    if (phoneSession && phoneSession.state === "connected") {
      await adapter.sendDtmf(phoneSession.id, d).catch(() => {});
      return;
    }
    try {
      const input = typeof document !== "undefined" ? document.getElementById("phone-number") : null;
      if (input) input.value = String(input.value || "") + d;
    } catch (e) {}
    return;
  }
  if (act === "bksp") {
    try {
      const input = typeof document !== "undefined" ? document.getElementById("phone-number") : null;
      if (input) input.value = String(input.value || "").slice(0, -1);
    } catch (e) {}
    return;
  }
  if (act === "mute") {
    if (phoneSession) {
      const target = !phoneSession.muted;
      await adapter.setMuted(phoneSession.id, target).catch(() => {});
      phoneSession.muted = target;
    }
    phoneRerender(); return;
  }
  if (act === "answer") { phoneResumeAudioContexts(); if (phoneSession) await adapter.answer(phoneSession.id).catch(() => {}); return; }
  if (act === "reject") { if (phoneSession) await adapter.reject(phoneSession.id).catch(() => {}); return; }
  if (act === "hangup") { if (phoneSession) await adapter.hangup(phoneSession.id).catch(() => {}); return; }
  if (act === "save-settings") {
    const before = phoneSettings().adapter;
    phoneSetSetting("adapter", phoneFieldVal("phone-adapter") || "siperb-native");
    phoneSetSetting("recallNumber", phoneFieldVal("phone-recall").trim());
    if (phoneSettings().adapter !== before) phoneResetAdapter();
    phoneRerender(); return;
  }
  if (act === "reset-settings") { phoneClearSettings(); phoneResetAdapter(); phoneRerender(); return; }
}

window.GWPhone={viewPhone:viewPhoneImpl,handle:handlePhoneAction,prefill:phonePrefillNumber,init:phoneInit,registerAdapter:phoneRegisterAdapter,adapter:phoneAdapter,settings:phoneSettings,clearSettings:phoneClearSettings,lineState:()=>phoneLine,sessionState:()=>phoneSession,liveState:()=>phoneLiveState,refreshLiveState:phoneFetchLiveState,nativePhase:()=>phoneNativePhase,timingLog:()=>phoneTiming.slice(),SIPERB_PHONE_URL:SIPERB_PHONE_URL};
