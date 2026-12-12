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

   PHASE 5 (2026-12-11, brainstorm téléphone) — quatre ajouts,
   tous dans ce fichier, aucun serveur, aucun secret :
   - Test d'écho pré-appel : boucle locale micro → casque de
     3 secondes (getUserMedia + WebAudio), zéro réseau, zéro
     appel SIP, rien n'est conservé. Verdict en langage clair
     (entendu / silencieux / permission refusée) + le geste.
   - Qualité mesurée en direct : le SDK Siperb épinglé
     (1.0.208) calcule LUI-MÊME les stats RTP de chaque session
     et les émet (événement OnSessionStats, CallQuality =
     {RttMs, JitterMs, PacketLoss, Mos}); de plus, la session
     porte RTPSession.sessionDescriptionHandler.peerConnection
     — le vrai RTCPeerConnection, getter public — que le module
     interroge (getStats) pour le codec négocié. Accès vérifié
     dans le SDK chargé le 2026-12-11. Si un futur SDK ferme
     l'un ou l'autre, le module ne force rien : le bilan de fin
     d'appel dit « mesures non reçues » au lieu d'inventer.
     Chaque appel laisse un bilan local (goodone.phone.callLog,
     50 max) : date, numéro, durée, mesures si reçues.
   - Mode réception honnête : fenêtre de 30 minutes, Wake Lock
     si le navigateur le permet (sinon c'est dit), compte à
     rebours, et au retour d'une absence ≥ 5 minutes, ce que le
     module a VU (appels manqués de son journal) — jamais plus :
     la sonnerie exige cette page vivante, c'est écrit dans le
     panneau, pas caché.
   - Carnet de noms local (goodone.phone.contacts) : numéro →
     nom, jamais envoyé au serveur; l'écran d'appel affiche le
     nom quand il est connu. Le carnet « Mes gens » du tableau
     (P5-3, index.html), s'il existe, est lu EN PRIORITÉ et ce
     carnet-ci sert de repli propre au module — le module reste
     autonome si le cœur ne fournit rien.

   PHASE 5, LOT 2 (2026-12-11, même soir) — deux ajouts,
   toujours dans ce fichier, dérivés du journal des bilans :
   - Boucle de rappel fermée (idée nº 4) : la section
     « À rappeler » liste les entrants manqués/refusés/échoués
     vus par le module; un numéro en sort tout seul dès qu'un
     sortant vers lui apparaît dans les bilans suivants;
     vidage manuel daté (goodone.phone.callbackDismissed).
   - Bilan qualité 7 jours (idée nº 7, version panneau) :
     médianes RTT/jitter/perte/MOS sur les seuls bilans
     mesurés, bilans sans mesures comptés et étiquetés,
     codecs vus — les chiffres du verdict d'étape 5.
   Et la vérification « Mes gens » : la forme livrée par le
   cœur (01ab3609) — map window.GWMesGens, fonction
   mesGensName(chiffres), clé goodone.people — est lue telle
   quelle, prouvée par les tests du lot 2.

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

/* ---------- Stockage JSON du module (préfixe du module seulement) ---------- */
function phoneLsJson(key, fallback) {
  const s = phoneLs(); if (!s) return fallback;
  try {
    const raw = s.getItem(PHONE_LS_PREFIX + key);
    if (raw == null) return fallback;
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (e) { return fallback; }
}
function phoneLsSetJson(key, value) {
  const s = phoneLs(); if (!s) return;
  try { s.setItem(PHONE_LS_PREFIX + key, JSON.stringify(value)); } catch (e) {}
}

/* ---------- Carnet de noms local (Phase 5, idée nº 6) ----------
   goodone.phone.contacts : { chiffresNormalisés: "Nom" }.
   Strictement local : saisi dans les réglages du module ou via
   « Nommer ce numéro », jamais envoyé au serveur, jamais
   synchronisé. Le carnet « Mes gens » du cœur (P5-3), s'il
   existe, a priorité : le module le lit (objet global exposé
   par index.html, fonction globale, ou clé de stockage du
   cœur) et ne s'en sert qu'en lecture. Forme livrée par le
   cœur (01ab3609, vérifiée au lot 2) : window.GWMesGens est
   la MAP { chiffres: nom } elle-même, mesGensName(dg) prend
   des chiffres, et la clé goodone.people garde la même map
   en JSON — les trois chemins sont lus, dans cet ordre. */
function phoneNormNum(num) {
  let d = String(num == null ? "" : num).replace(/\D/g, "");
  if (d.length === 11 && d.charAt(0) === "1") d = d.slice(1);
  return d;
}
function phoneContacts() {
  const c = phoneLsJson("contacts", {});
  return c && typeof c === "object" && !Array.isArray(c) ? c : {};
}
function phoneSetContact(num, name) {
  const key = phoneNormNum(num);
  if (!key) return;
  const c = phoneContacts();
  const clean = String(name == null ? "" : name).trim();
  if (clean) c[key] = clean; else delete c[key];
  phoneLsSetJson("contacts", c);
}
/* Clé du carnet du cœur, dérivée (jamais écrite par le module :
   lecture seule, et seulement si le cœur l'a créée). */
const PHONE_PEOPLE_KEY = PHONE_LS_PREFIX.replace("phone.", "people");
function phoneGlobalPeopleName(num) {
  const key = phoneNormNum(num);
  if (!key) return "";
  try {
    if (typeof window !== "undefined" && window.GWMesGens && typeof window.GWMesGens === "object") {
      const g = window.GWMesGens;
      /* Forme réellement livrée par le cœur (P5-3, commit
         01ab3609) : une MAP { chiffres: "Nom" } posée sur
         window.GWMesGens (peopleMap(), rafraîchie à chaque
         écriture). Lecture directe d'abord, clés comparées
         normalisées : une clé à 11 chiffres (« 1… ») trouve un
         numéro à 10 chiffres, et l'inverse. */
      if (!Array.isArray(g)) {
        if (typeof g[key] === "string" && g[key]) return g[key];
        for (const k of Object.keys(g)) {
          if (typeof g[k] === "string" && g[k] && phoneNormNum(k) === key) return g[k];
        }
      }
      /* Formes objet à méthodes, gardées au cas où le cœur
         changerait d'exposition un jour. */
      for (const m of ["nameFor", "lookup", "get", "name"]) {
        if (typeof g[m] === "function") { const n = g[m](num); if (n) return String(n); }
      }
    }
  } catch (e) {}
  try {
    /* mesGensName du cœur attend des CHIFFRES (il fait son
       propre repli préfixe « 1 ») : on lui passe la forme
       normalisée du module, jamais un numéro formaté. */
    if (typeof mesGensName === "function") { const n = mesGensName(key); if (n) return String(n); }
  } catch (e) {}
  try {
    const s = phoneLs(); if (!s) return "";
    const raw = s.getItem(PHONE_PEOPLE_KEY);
    if (raw == null) return "";
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      if (v[key]) return String(v[key]);
      for (const k of Object.keys(v)) if (phoneNormNum(k) === key && v[k]) return String(v[k]);
    } else if (Array.isArray(v)) {
      for (const row of v) {
        if (row && typeof row === "object" && phoneNormNum(row.number || row.num || row.phone) === key) {
          const n = row.name || row.nom || row.label;
          if (n) return String(n);
        }
      }
    }
  } catch (e) {}
  return "";
}
function phoneContactName(num) {
  const g = phoneGlobalPeopleName(num);
  if (g) return g;
  const key = phoneNormNum(num);
  if (!key) return "";
  const c = phoneContacts();
  if (c[key]) return String(c[key]);
  for (const k of Object.keys(c)) if (phoneNormNum(k) === key && c[k]) return String(c[k]);
  return "";
}
function phoneSessionLabel(s) {
  if (!s) return "";
  const num = s.number || "numéro inconnu";
  return num + (s.name ? " (" + s.name + ")" : "");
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
  let statsPc = null;      /* RTCPeerConnection de la session courante, si joignable */
  let statsPolledAt = 0;   /* dernier getStats() maison (cadence 2 s max) */
  let registerBusy = false;    /* tentative d'enregistrement en vol (garde d'entrée de doRegister) */
  let lockedPauseLogged = false; /* pause « mot de passe admin » déjà journalisée pour ce verrouillage */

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
      statsPc = null;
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
    /* Qualité mesurée (Phase 5) : le SDK échantillonne lui-même
       les stats RTP de la session établie et émet OnSessionStats
       avec la session complète et son CallQuality calculé
       ({RttMs, JitterMs, PacketLoss, Mos}). La session porte
       aussi RTPSession.sessionDescriptionHandler.peerConnection
       (getter public SIP.js) : on y lit le codec négocié par
       getStats(), au plus aux 2 secondes. Si le SDK ne fournit
       ni l'un ni l'autre, rien n'est émis — le cœur affichera
       « mesures non reçues », jamais un chiffre inventé. */
    function pcFromPayload(p) {
      try {
        const s = p && p.Session;
        const pc = s && s.RTPSession && s.RTPSession.sessionDescriptionHandler
          && s.RTPSession.sessionDescriptionHandler.peerConnection;
        if (pc && typeof pc.getStats === "function") return pc;
      } catch (e) {}
      try {
        if (sdk && typeof sdk.GetSession === "function" && currentId) {
          const s2 = sdk.GetSession(currentId);
          const pc2 = s2 && s2.RTPSession && s2.RTPSession.sessionDescriptionHandler
            && s2.RTPSession.sessionDescriptionHandler.peerConnection;
          if (pc2 && typeof pc2.getStats === "function") return pc2;
        }
      } catch (e) {}
      return null;
    }
    sub("OnSessionStats", (p) => {
      if (!p || (currentId && p.SessionId && p.SessionId !== currentId)) return;
      const cq = p.CallQuality || null;
      let q = cq ? phoneNormalizeQuality(
        { rttMs: cq.RttMs, jitterMs: cq.JitterMs, lossPct: cq.PacketLoss, mos: cq.Mos }, "sdk") : null;
      const pc = pcFromPayload(p);
      if (pc) statsPc = pc;
      if (q) em.emit("quality", { sessionId: p.SessionId || currentId, quality: q });
      if (statsPc && Date.now() - statsPolledAt >= 2000) {
        statsPolledAt = Date.now();
        const pcToPoll = statsPc;
        const base = q;
        Promise.resolve().then(() => pcToPoll.getStats()).then((rep) => {
          const parsed = phoneParseStatsReport(rep);
          const merged = phoneNormalizeQuality({
            codec: parsed.codec || (base && base.codec),
            rttMs: base && base.rttMs != null ? base.rttMs : parsed.rttMs,
            jitterMs: base && base.jitterMs != null ? base.jitterMs : parsed.jitterMs,
            lossPct: base && base.lossPct != null ? base.lossPct : parsed.lossPct,
            mos: base && base.mos,
          }, parsed.codec ? "webrtc" : "sdk");
          if (merged) em.emit("quality", { sessionId: p.SessionId || currentId, quality: merged });
        }).catch(() => {});
      }
    });
    sub("OnNetworkQuality", (p) => {
      if (!p || (currentId && p.SessionId && p.SessionId !== currentId)) return;
      const q = phoneNormalizeQuality({ mos: p.Mos }, "sdk");
      if (q) em.emit("quality", { sessionId: p.SessionId || currentId, quality: q });
    });
  }

  async function doRegister() {
    /* Gardes d'entrée (bogue rapporté le 2026-12-12 : la ligne
       « Connexion demandée » répétée 3 fois dans le journal,
       puis plus rien) : une seule tentative à la fois, et une
       pause « verrouillé » déjà signalée ne se rejoue pas tant
       que le mot de passe admin n'a pas été tapé. Sans elles,
       chaque toucher « Se connecter » repartait de zéro et
       réécrivait la même première ligne, pendant que la sortie
       verrouillée restait silencieuse — le téléphone avait
       l'air mort alors que le service allait bien. */
    if (registerBusy) return;
    if (phoneNativePhase.phase === "locked" && lockedPauseLogged && !phoneAdminPassword()) return;
    registerBusy = true;
    try { await doRegisterAttempt(); } finally { registerBusy = false; }
  }

  async function doRegisterAttempt() {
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
    if (!pwd) {
      /* Sortie « verrouillé » : jamais silencieuse. Avant ce
         correctif, la fonction repartait sans un mot — le
         journal gardait juste « Connexion demandée », répété à
         chaque toucher, et rien ne disait que l'amorce attend
         le mot de passe admin. On journalise la pause, on la
         montre dans la carte (registrationFailed) et on amène
         le champ de mot de passe à l'écran. Le modèle de
         sécurité ne change pas : l'amorce reste derrière le
         mot de passe admin. */
      phoneSetNativePhase("locked");
      if (!lockedPauseLogged) {
        lockedPauseLogged = true;
        phoneLogTiming("Amorce en pause — entre ton mot de passe admin pour déverrouiller le téléphone");
      }
      em.emit("registrationFailed", { reason: "Amorce en pause — entre ton mot de passe admin pour déverrouiller le téléphone" });
      phoneRerender();
      phoneFocusAdminPassword();
      return;
    }
    lockedPauseLogged = false;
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
      statsPc = null; statsPolledAt = 0;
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
      statsPc = null; statsPolledAt = 0;
      lockedPauseLogged = false;
      phoneSetNativePhase("idle");
      phoneNativeTimer = null;
      config = null;
    }
  };
}

/* ---------- Phase 5 : journal d'appels local (bilans) ----------
   Chaque appel terminé laisse une ligne dans
   goodone.phone.callLog (50 max, la plus récente d'abord —
   plafond porté de 20 à 50 au lot 2 pour donner de la
   profondeur au bilan qualité 7 jours et à la liste
   « À rappeler », tous deux dérivés de ce journal) :
   date, numéro, nom connu, sens, résultat, durée, et les
   mesures de qualité SI elles ont été reçues. Aucune donnée ne
   quitte l'appareil; Santé pourra agréger ces bilans plus tard
   (idée nº 7 du brainstorm), le module se contente de les
   écrire et d'afficher le dernier. */
const PHONE_CALLLOG_MAX = 50;
function phoneCallLog() {
  const l = phoneLsJson("callLog", []);
  return Array.isArray(l) ? l : [];
}
function phoneLogCall(entry) {
  const l = phoneCallLog();
  l.unshift(entry);
  phoneLsSetJson("callLog", l.slice(0, PHONE_CALLLOG_MAX));
}
function phoneMissedSince(ts) {
  return phoneCallLog().filter(e => e && e.result === "missed" && Date.parse(e.at) >= ts);
}
function phoneLogSessionEnd(kind) {
  const s = phoneSession;
  if (!s || s.logged) return;
  s.logged = true;
  let result;
  if (kind === "failed") result = "failed";
  else if (s.answered) result = "answered";
  else if (s.direction === "in") result = s.declined ? "rejected" : "missed";
  else result = "ended";
  const q = s.quality || phoneCallQuality;
  const entry = {
    at: new Date().toISOString(),
    number: s.number || "",
    name: phoneContactName(s.number || "") || s.name || "",
    dir: s.direction || "out",
    result: result,
    durationSeconds: s.durationSeconds != null ? s.durationSeconds : null,
    reason: s.reason || "",
    quality: q ? {
      codec: q.codec || null,
      rttMs: q.rttMs != null ? q.rttMs : null,
      jitterMs: q.jitterMs != null ? q.jitterMs : null,
      lossPct: q.lossPct != null ? q.lossPct : null,
      mos: q.mos != null ? q.mos : null,
    } : null,
    qualitySource: q ? (q.source || null) : null,
  };
  s.bilan = entry;
  phoneLogCall(entry);
}

/* ---------- Phase 5, lot 2 : boucle de rappel fermée (idée nº 4) ----------
   La section « À rappeler » du panneau, dérivée des seuls
   bilans du module : les entrants manqués, refusés ou échoués
   que le module a VUS (y compris pendant le mode réception —
   ce sont les mêmes bilans). Un numéro sort de la liste TOUT
   SEUL dès qu'un bilan sortant vers lui, plus récent que le
   manqué, apparaît : le rappel est fait, aucune case à
   cocher. Le vidage manuel pose un marqueur daté
   (goodone.phone.callbackDismissed : { numéro: ISO }) : les
   manqués jusqu'à cette date sont acquittés, mais un NOUVEAU
   manqué après la date refait surface. État local seulement.
   Limite dite dans le panneau : le module ne voit que les
   appels arrivés pendant que la page était ouverte. */
const PHONE_CALLBACK_RESULTS = { missed: true, rejected: true, failed: true };
const PHONE_CALLBACK_WORDS = { missed: "manqué", rejected: "refusé", failed: "échoué" };
function phoneCallbackDismissed() {
  const d = phoneLsJson("callbackDismissed", {});
  return d && typeof d === "object" && !Array.isArray(d) ? d : {};
}
function phoneDismissCallback(num, atIso) {
  const key = phoneNormNum(num);
  if (!key) return;
  const d = phoneCallbackDismissed();
  d[key] = atIso || new Date().toISOString();
  phoneLsSetJson("callbackDismissed", d);
}
function phoneCallbackList() {
  const log = phoneCallLog();
  const dismissed = phoneCallbackDismissed();
  const lastOut = {}; /* numéro normalisé -> ms du sortant le plus récent */
  for (const e of log) {
    if (!e || e.dir !== "out") continue;
    const k = phoneNormNum(e.number);
    const t = Date.parse(e.at);
    if (k && isFinite(t) && (lastOut[k] == null || t > lastOut[k])) lastOut[k] = t;
  }
  const byNum = new Map();
  for (const e of log) { /* le journal est du plus récent au plus ancien */
    if (!e || e.dir !== "in" || !PHONE_CALLBACK_RESULTS[e.result]) continue;
    const k = phoneNormNum(e.number);
    const t = Date.parse(e.at);
    if (!k || !isFinite(t)) continue;
    if (lastOut[k] != null && lastOut[k] >= t) continue; /* rappelé depuis */
    const dis = dismissed[k] ? Date.parse(dismissed[k]) : NaN;
    if (isFinite(dis) && t <= dis) continue; /* acquitté à la main */
    let row = byNum.get(k);
    if (!row) {
      row = {
        number: e.number || k, key: k,
        name: phoneContactName(e.number || "") || e.name || "",
        count: 0, lastAt: e.at, result: e.result,
      };
      byNum.set(k, row);
    }
    row.count++;
  }
  return [...byNum.values()].sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
}
function phoneCallbackWhen(iso) {
  const t = Date.parse(iso);
  if (!isFinite(t)) return "";
  const jour = new Date(t).toLocaleDateString("fr-CA", { weekday: "short", day: "numeric", month: "short" });
  return jour + " · " + phoneClock(t);
}
function phoneCallbackHTML() {
  const rows = phoneCallbackList();
  let h = '<section class="card admin-section"><h2>À rappeler</h2>';
  if (!rows.length) {
    h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:0">Aucun rappel en attente. Les appels entrants manqués, refusés ou échoués que le module voit apparaissent ici — et disparaissent tout seuls dès que tu les as rappelés.</p>';
  } else {
    for (const r of rows) {
      const label = r.name ? esc(r.name) + " (" + esc(r.number) + ")" : esc(r.number);
      h += '<p style="margin:.6rem 0 0"><b>' + label + '</b> <span class="muted" style="font-size:13px">— '
        + esc(PHONE_CALLBACK_WORDS[r.result] || r.result) + " · " + esc(phoneCallbackWhen(r.lastAt))
        + (r.count > 1 ? " · ×" + r.count : "") + "</span><br>"
        + '<button class="btn" data-phone="callback-call" data-num="' + esc(r.number) + '">Appeler</button> '
        + '<button class="btn secondary" data-phone="callback-done" data-num="' + esc(r.number) + '">Fait</button></p>';
    }
    if (rows.length > 1)
      h += '<p style="margin:.8rem 0 0"><button class="btn secondary" data-phone="callback-done-all">Tout marquer fait</button></p>';
  }
  h += '<p class="muted" style="font-size:13px;line-height:1.55;margin:.7rem 0 0">Le module ne voit que les appels arrivés pendant que cette page était ouverte (mode réception compris) — l\'historique complet du compte est dans l\'onglet Appels.</p>';
  return h + "</section>";
}

/* ---------- Phase 5, lot 2 : bilan qualité des 7 derniers jours ----------
   Version panneau de l'idée nº 7 : agrège les bilans du
   journal (fenêtre de 7 jours) — nombre d'appels, médianes
   RTT/jitter/perte/MOS calculées sur les seuls bilans QUI
   ONT des mesures, part des bilans sans mesures comptée et
   étiquetée, codecs négociés vus. Aucune mesure inventée :
   un bilan sans qualité compte comme « sans mesures »,
   jamais comme zéro. Ces chiffres alimenteront le verdict
   d'étape 5. Bilans gardés sur cet appareil seulement. */
const PHONE_QUALITY_WEEK_MS = 7 * 24 * 3600 * 1000;
function phoneMedian(vals) {
  const v = vals.filter(x => typeof x === "number" && isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
function phoneQualityWeek(now) {
  const t = now == null ? Date.now() : now;
  const since = t - PHONE_QUALITY_WEEK_MS;
  const entries = phoneCallLog().filter(e => {
    if (!e) return false;
    const at = Date.parse(e.at);
    return isFinite(at) && at >= since && at <= t;
  });
  const hasMeasure = (q) => !!q && (q.rttMs != null || q.jitterMs != null || q.lossPct != null || q.mos != null);
  const measured = entries.filter(e => hasMeasure(e.quality));
  const pick = (k) => measured.map(e => e.quality[k]).filter(x => typeof x === "number" && isFinite(x));
  const codecs = [];
  for (const e of entries) {
    if (e.quality && e.quality.codec && !codecs.includes(e.quality.codec)) codecs.push(e.quality.codec);
  }
  return {
    total: entries.length,
    measured: measured.length,
    unmeasured: entries.length - measured.length,
    rttMs: phoneMedian(pick("rttMs")),
    jitterMs: phoneMedian(pick("jitterMs")),
    lossPct: phoneMedian(pick("lossPct")),
    mos: phoneMedian(pick("mos")),
    codecs,
  };
}
function phoneQualityWeekHTML() {
  const w = phoneQualityWeek();
  let h = '<h3 style="margin:1rem 0 .4rem">Qualité — 7 derniers jours</h3>';
  if (!w.total) {
    h += '<p class="muted" style="font-size:13px;line-height:1.55;margin:0">Aucun bilan d\'appel du module dans les 7 derniers jours. Les appels passés d\'ici laissent un bilan, et leurs mesures — quand le moteur en fournit — s\'agrègent ici.</p>';
    return h;
  }
  h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:0">' + w.total + " appel(s) bilancé(s) : "
    + w.measured + " avec mesures, " + w.unmeasured + " sans mesures.</p>";
  if (w.measured) {
    /* Même format que le bilan d'un appel (phoneQualitySummary),
       appliqué aux médianes : codec laissé de côté, il a sa ligne. */
    const sum = phoneQualitySummary({ codec: null, rttMs: w.rttMs, jitterMs: w.jitterMs, lossPct: w.lossPct, mos: w.mos });
    if (sum) h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:.3rem 0 0">Médianes : ' + esc(sum) + "</p>";
  }
  if (w.codecs.length)
    h += '<p class="muted" style="font-size:13px;margin:.3rem 0 0">Codec(s) négocié(s) : ' + esc(w.codecs.join(", ")) + "</p>";
  h += '<p class="muted" style="font-size:13px;line-height:1.55;margin:.3rem 0 0">Bilans gardés sur cet appareil seulement (' + PHONE_CALLLOG_MAX + ' derniers). Un appel sans mesures compte comme « sans mesures », jamais comme zéro.</p>';
  return h;
}

/* ---------- Phase 5 : qualité mesurée (idée nº 1) ----------
   Deux sources, dans l'ordre où le SDK les offre :
   (a) son événement OnSessionStats — CallQuality calculé par
       le SDK lui-même depuis les stats RTP de la session;
   (b) notre propre getStats() sur le RTCPeerConnection de la
       session (getter public sessionDescriptionHandler.
       peerConnection, atteint via la session portée par les
       événements du SDK) — pour le codec négocié, que
       CallQuality ne donne pas.
   Si ni l'une ni l'autre n'arrive, phoneCallQuality reste null
   et le bilan le dit : aucune mesure n'est inventée. */
let phoneCallQuality = null; /* dernières mesures de l'appel courant */
let phoneQualityRenderAt = 0;
function phoneNumOrNull(v) { return typeof v === "number" && isFinite(v) ? v : null; }
function phoneNormalizeQuality(raw, source) {
  if (!raw) return null;
  const q = {
    codec: raw.codec ? String(raw.codec) : null,
    rttMs: phoneNumOrNull(raw.rttMs),
    jitterMs: phoneNumOrNull(raw.jitterMs),
    lossPct: phoneNumOrNull(raw.lossPct),
    mos: phoneNumOrNull(raw.mos),
    source: source || raw.source || null,
  };
  if (q.codec == null && q.rttMs == null && q.jitterMs == null && q.lossPct == null && q.mos == null) return null;
  return q;
}
function phoneParseStatsReport(report) {
  const out = { codec: null, rttMs: null, jitterMs: null, lossPct: null };
  if (!report || typeof report.forEach !== "function") return out;
  const codecs = {};
  let inbound = null, remoteInbound = null, pair = null;
  try {
    report.forEach((e) => {
      if (!e || !e.type) return;
      if (e.type === "codec" && e.id && e.mimeType) codecs[e.id] = String(e.mimeType);
      else if (e.type === "inbound-rtp" && (e.kind === "audio" || e.mediaType === "audio")) inbound = e;
      else if (e.type === "remote-inbound-rtp" && (e.kind === "audio" || e.mediaType === "audio" || e.kind == null)) remoteInbound = e;
      else if (e.type === "candidate-pair" && (e.state === "succeeded" || e.nominated)) pair = e;
    });
  } catch (e) { return out; }
  if (inbound) {
    if (inbound.codecId && codecs[inbound.codecId]) out.codec = codecs[inbound.codecId].replace(/^audio\//i, "");
    if (typeof inbound.jitter === "number") out.jitterMs = inbound.jitter * 1000;
    if (typeof inbound.packetsLost === "number" && typeof inbound.packetsReceived === "number") {
      const tot = inbound.packetsLost + inbound.packetsReceived;
      if (tot > 0) out.lossPct = inbound.packetsLost / tot;
    }
  }
  if (remoteInbound && typeof remoteInbound.roundTripTime === "number") out.rttMs = remoteInbound.roundTripTime * 1000;
  else if (pair && typeof pair.currentRoundTripTime === "number") out.rttMs = pair.currentRoundTripTime * 1000;
  if (out.jitterMs == null && remoteInbound && typeof remoteInbound.jitter === "number") out.jitterMs = remoteInbound.jitter * 1000;
  if (out.lossPct == null && remoteInbound && typeof remoteInbound.packetsLost === "number"
      && inbound && typeof inbound.packetsReceived === "number") {
    const tot = remoteInbound.packetsLost + inbound.packetsReceived;
    if (tot > 0) out.lossPct = remoteInbound.packetsLost / tot;
  }
  return out;
}
function phoneQualityWord(q) {
  if (!q) return "";
  if (typeof q.mos === "number" && q.mos > 0) return q.mos >= 4 ? "bonne" : q.mos >= 3.4 ? "moyenne" : "mauvaise";
  if (typeof q.lossPct === "number") {
    if (q.lossPct > 0.05) return "mauvaise";
    if (q.lossPct > 0.02 || (q.jitterMs || 0) > 60) return "moyenne";
    return "bonne";
  }
  if (typeof q.rttMs === "number") return q.rttMs > 400 ? "mauvaise" : q.rttMs > 200 ? "moyenne" : "bonne";
  return "";
}
function phoneQualitySummary(q) {
  if (!q) return "";
  const parts = [];
  if (q.codec) parts.push(q.codec);
  if (q.rttMs != null) parts.push("RTT " + Math.round(q.rttMs) + " ms");
  if (q.jitterMs != null) parts.push("jitter " + Math.round(q.jitterMs) + " ms");
  if (q.lossPct != null) parts.push("perte " + (Math.round(q.lossPct * 1000) / 10) + " %");
  if (q.mos != null) parts.push("MOS " + (Math.round(q.mos * 10) / 10));
  return parts.join(" · ");
}
function phoneQualityHTML(s) {
  const q = (s && s.quality) || phoneCallQuality;
  if (!q) return "";
  if (phoneSimple()) {
    const w = phoneQualityWord(q);
    return w ? '<p class="muted" style="font-size:13px;margin:.5rem 0 0">Qualité : ' + esc(w) + "</p>" : "";
  }
  const sum = phoneQualitySummary(q);
  return sum ? '<p class="muted" style="font-size:13px;margin:.5rem 0 0">Qualité mesurée : ' + esc(sum) + "</p>" : "";
}
function phoneBilanHTML(s) {
  const b = s && s.bilan;
  if (!b) return "";
  let t = '<p class="muted" style="font-size:13px;margin:.5rem 0 0">Bilan de l\'appel : '
    + esc(phoneFmtDuration(b.durationSeconds) || "0:00");
  if (b.quality) {
    const qs = phoneQualitySummary(b.quality);
    if (qs) t += " — " + esc(qs);
  } else {
    t += " — mesures de qualité non reçues pour cet appel (bilan limité aux événements du moteur)";
  }
  return t + "</p>";
}

/* ---------- Phase 5 : test d'écho pré-appel (idée nº 2) ----------
   Boucle 100 % locale : le micro est écouté 3 secondes, le
   niveau est mesuré (WebAudio), puis la prise est rejouée dans
   le casque/haut-parleur quand le navigateur sait enregistrer
   (MediaRecorder). Zéro réseau, zéro appel SIP, rien n'est
   conservé : la prise vit en mémoire et meurt avec le test. */
let phoneEcho = { phase: "idle", text: "", peak: 0 };
let phoneEchoRun = 0;
function phoneEchoVerdict(res) {
  if (res && res.error) {
    const name = (res.error && res.error.name) || "";
    if (name === "NotAllowedError" || name === "SecurityError")
      return { ok: false, text: "Permission micro refusée : le test n'a rien pu entendre. Autorise le microphone pour ce site (dans Chrome : le cadenas dans la barre d'adresse, puis Microphone → Autoriser), puis relance le test." };
    if (name === "NotFoundError" || name === "OverconstrainedError")
      return { ok: false, text: "Aucun microphone trouvé par le navigateur sur cet appareil. Branche un casque ou vérifie les réglages audio, puis relance le test." };
    return { ok: false, text: "Le test n'a pas pu démarrer (" + (name || "erreur inconnue") + "). Réessaie; si ça persiste, ouvre Good won dans Chrome." };
  }
  const peak = res && typeof res.peak === "number" ? res.peak : 0;
  if (peak < 0.02)
    return { ok: false, text: "Micro silencieux : le test a écouté 3 secondes et n'a rien entendu. Vérifie que le micro n'est pas coupé (bouton du casque, réglage de l'appareil) et que c'est le bon micro, puis relance le test." };
  return { ok: true, text: "Micro entendu — niveau " + Math.round(Math.min(1, peak) * 100) + " %. "
    + (res && res.played
      ? "Tu viens de réentendre ta voix : si elle était claire, ta chaîne audio est bonne dans les deux sens."
      : "Ta chaîne micro fonctionne; la réécoute n'est pas disponible dans ce navigateur.") };
}
function phoneAudioContextCtor() {
  try { if (typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext)) return window.AudioContext || window.webkitAudioContext; } catch (e) {}
  try { if (typeof AudioContext !== "undefined") return AudioContext; } catch (e) {}
  try { if (typeof webkitAudioContext !== "undefined") return webkitAudioContext; } catch (e) {}
  return null;
}
function phoneMediaRecorderCtor() {
  try { if (typeof window !== "undefined" && window.MediaRecorder) return window.MediaRecorder; } catch (e) {}
  try { if (typeof MediaRecorder !== "undefined") return MediaRecorder; } catch (e) {}
  return null;
}
async function phoneRunEchoTest() {
  const run = ++phoneEchoRun;
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : null;
  if (!md || typeof md.getUserMedia !== "function") {
    phoneEcho = { phase: "done", peak: 0, text: "Ce navigateur n'offre pas d'accès au microphone utilisable pour le test (getUserMedia absent) — le navigateur intégré de certaines applications fait ça; ouvre Good won dans Chrome pour tester ton audio." };
    phoneRerender();
    return;
  }
  phoneEcho = { phase: "recording", peak: 0, text: "Parle maintenant — le test écoute 3 secondes…" };
  phoneRerender();
  let stream = null, ctx = null, rec = null, sampler = null;
  const chunks = [];
  let peak = 0;
  const cleanup = () => {
    if (sampler) { try { clearInterval(sampler); } catch (e) {} sampler = null; }
    if (stream) { try { stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} }); } catch (e) {} stream = null; }
    if (ctx) { try { ctx.close(); } catch (e) {} ctx = null; }
  };
  try {
    stream = await md.getUserMedia({ audio: true });
    if (run !== phoneEchoRun) { cleanup(); return; }
    const AC = phoneAudioContextCtor();
    if (AC) {
      try {
        ctx = new AC();
        const srcNode = ctx.createMediaStreamSource(stream);
        const an = ctx.createAnalyser();
        an.fftSize = 2048;
        srcNode.connect(an);
        const buf = new Float32Array(an.fftSize);
        sampler = setInterval(() => {
          try {
            if (typeof an.getFloatTimeDomainData === "function") {
              an.getFloatTimeDomainData(buf);
              for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; }
            }
          } catch (e) {}
        }, 100);
        if (sampler && typeof sampler.unref === "function") sampler.unref();
      } catch (e) { ctx = null; }
    }
    const MR = phoneMediaRecorderCtor();
    if (MR) {
      try {
        rec = new MR(stream);
        rec.ondataavailable = (e) => { if (e && e.data && e.data.size) chunks.push(e.data); };
        rec.start();
      } catch (e) { rec = null; }
    }
    await new Promise(r => { const t = setTimeout(r, 3000); if (t && typeof t.unref === "function") t.unref(); });
    if (rec) { try { rec.stop(); } catch (e) {} }
    const heardPeak = peak;
    cleanup();
    let played = false;
    if (rec && chunks.length) {
      try {
        const A = (typeof window !== "undefined" && window.Audio) || (typeof Audio !== "undefined" ? Audio : null);
        if (A && typeof URL !== "undefined" && typeof URL.createObjectURL === "function" && typeof Blob !== "undefined") {
          const url = URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || "audio/webm" }));
          const au = new A();
          au.src = url;
          au.onended = () => { try { URL.revokeObjectURL(url); } catch (e) {} };
          const pr = au.play();
          if (pr && typeof pr.catch === "function") pr.catch(() => {});
          played = true;
        }
      } catch (e) { played = false; }
    }
    const v = phoneEchoVerdict({ peak: heardPeak, played: played });
    phoneEcho = { phase: "done", peak: heardPeak, text: v.text };
  } catch (e) {
    cleanup();
    const v = phoneEchoVerdict({ error: e });
    phoneEcho = { phase: "done", peak: 0, text: v.text };
  }
  phoneRerender();
}

/* ---------- Phase 5 : mode réception honnête (idée nº 5) ----------
   Fenêtre de 30 minutes où Jean-Martin veut être joignable au
   navigateur : Wake Lock demandé si le navigateur le permet
   (sinon c'est écrit), compte à rebours visible, état daté. À
   l'échéance ou au retour d'une absence, le panneau dit ce que
   le module a VU (ses bilans « missed ») — jamais une sonnerie
   rétroactive, jamais une couverture inventée : la sonnerie
   exige cette page vivante, et c'est écrit dans le panneau. */
const PHONE_RECEPTION_MS = 30 * 60 * 1000;
const PHONE_ABSENCE_MIN_MS = 5 * 60 * 1000;
let phoneReception = { active: false, startedAt: 0, until: 0, wakeLock: false, endNote: "" };
let phoneWakeSentinel = null;
let phoneReceptionTimer = null;
let phoneHiddenAt = 0;
let phoneAbsenceNote = "";
let phoneVisibilityWired = false;
let phoneNaming = null; /* numéro en cours de nommage (formulaire inline) */
function phoneClock(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes());
}
function phoneReceptionRemainingMs() {
  return phoneReception.active ? Math.max(0, phoneReception.until - Date.now()) : 0;
}
function phoneWakeLockSupported() {
  try { return typeof navigator !== "undefined" && !!navigator.wakeLock && typeof navigator.wakeLock.request === "function"; } catch (e) { return false; }
}
function phoneDocHidden() {
  try { return typeof document !== "undefined" && !!document.hidden; } catch (e) { return false; }
}
async function phoneWakeLockAcquire() {
  if (!phoneWakeLockSupported()) { phoneReception.wakeLock = false; return; }
  try {
    phoneWakeSentinel = await navigator.wakeLock.request("screen");
    phoneReception.wakeLock = true;
    if (phoneWakeSentinel && typeof phoneWakeSentinel.addEventListener === "function") {
      phoneWakeSentinel.addEventListener("release", () => {
        phoneReception.wakeLock = false;
        phoneWakeSentinel = null;
        /* Le navigateur relâche le verrou quand la page passe en
           arrière-plan : on le redemande au retour au premier
           plan seulement (voir visibilitychange), jamais en
           boucle. */
      });
    }
  } catch (e) { phoneReception.wakeLock = false; phoneWakeSentinel = null; }
}
function phoneWakeLockRelease() {
  if (phoneWakeSentinel) { try { phoneWakeSentinel.release(); } catch (e) {} phoneWakeSentinel = null; }
  phoneReception.wakeLock = false;
}
function phoneUpdateReceptionDom() {
  try {
    const el = typeof document !== "undefined" ? document.getElementById("phone-reception-count") : null;
    if (el && phoneReception.active) el.textContent = phoneFmtDuration(Math.ceil(phoneReceptionRemainingMs() / 1000));
  } catch (e) {}
}
async function phoneReceptionStart() {
  phoneReception = { active: true, startedAt: Date.now(), until: Date.now() + PHONE_RECEPTION_MS, wakeLock: false, endNote: "" };
  phoneAbsenceNote = "";
  await phoneWakeLockAcquire();
  if (phoneReceptionTimer) { try { clearInterval(phoneReceptionTimer); } catch (e) {} }
  phoneReceptionTimer = setInterval(() => {
    phoneUpdateReceptionDom();
    if (phoneReception.active && Date.now() >= phoneReception.until) phoneReceptionStop("expired");
  }, 1000);
  if (phoneReceptionTimer && typeof phoneReceptionTimer.unref === "function") phoneReceptionTimer.unref();
  phoneRerender();
}
function phoneReceptionStop(how) {
  if (!phoneReception.active) return;
  const missed = phoneMissedSince(phoneReception.startedAt);
  phoneReception.active = false;
  if (phoneReceptionTimer) { try { clearInterval(phoneReceptionTimer); } catch (e) {} phoneReceptionTimer = null; }
  phoneWakeLockRelease();
  phoneReception.endNote = "Mode réception terminé à " + phoneClock(Date.now())
    + (how === "expired" ? " (fenêtre de 30 minutes écoulée)" : "")
    + " — " + (missed.length
      ? missed.length + " appel(s) manqué(s) vu(s) par le module pendant la fenêtre."
      : "aucun appel manqué vu par le module pendant la fenêtre.");
  phoneRerender();
}
function phoneNoteAbsence(hiddenAt, now) {
  const missed = phoneMissedSince(hiddenAt);
  let t = "Pendant ton absence (depuis " + phoneClock(hiddenAt) + ") : ";
  t += missed.length
    ? missed.length + " appel(s) manqué(s) vu(s) par le module, le dernier à " + phoneClock(Date.parse(missed[0].at)) + "."
    : "aucun appel manqué vu par le module.";
  t += " Le module ne voit que les appels arrivés pendant que cette page était ouverte — l'historique complet est dans l'onglet Appels.";
  return t;
}
function phoneMaybeReregister() {
  try {
    const adapter = phoneAdapter();
    if (adapter && adapter.mode === "native" && phoneLine.state !== "ready" && phoneAdminPassword()) {
      phoneInit().then(() => phoneAdapter().register()).catch(() => {});
    }
  } catch (e) {}
}
function phoneWireVisibility() {
  if (phoneVisibilityWired) return;
  try {
    const doc = typeof document !== "undefined" ? document : null;
    if (!doc || typeof doc.addEventListener !== "function") return;
    phoneVisibilityWired = true;
    doc.addEventListener("visibilitychange", () => {
      if (doc.hidden) { phoneHiddenAt = Date.now(); return; }
      const hiddenAt = phoneHiddenAt;
      phoneHiddenAt = 0;
      if (phoneReception.active) phoneWakeLockAcquire();
      if (hiddenAt && Date.now() - hiddenAt >= PHONE_ABSENCE_MIN_MS) {
        phoneAbsenceNote = phoneNoteAbsence(hiddenAt, Date.now());
        phoneMaybeReregister();
      }
      phoneRerender();
    });
  } catch (e) {}
}
function phoneNamingHTML(s) {
  if (!s || !s.number) return "";
  if (phoneNaming && phoneNormNum(phoneNaming) === phoneNormNum(s.number)) {
    return '<div class="frow" style="margin-top:.6rem"><input class="field" id="phone-naming-name" type="text" placeholder="Nom pour ' + esc(s.number) + '" aria-label="Nom pour ce numéro"><button class="btn" data-phone="contact-name-save" data-num="' + esc(s.number) + '">Enregistrer le nom</button> <button class="btn secondary" data-phone="contact-name-cancel">Annuler</button></div>';
  }
  if (!phoneContactName(s.number))
    return '<p style="margin:.6rem 0 0"><button class="btn secondary" data-phone="contact-name" data-num="' + esc(s.number) + '">Nommer ce numéro</button></p>';
  return "";
}
function phoneAudioReceptionHTML() {
  let h = '<section class="card admin-section"><h2>Audio et réception</h2>';
  h += '<p style="margin:0 0 .6rem"><button class="btn secondary" data-phone="echo-test"'
    + (phoneEcho.phase === "recording" ? " disabled" : "") + ">Tester mon audio</button></p>";
  if (phoneEcho.phase === "recording")
    h += '<p class="muted" style="font-size:14px;margin:0">Parle maintenant — écoute de 3 secondes en cours…</p>';
  else if (phoneEcho.text)
    h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:0">' + esc(phoneEcho.text) + "</p>";
  else
    h += '<p class="muted" style="font-size:13px;line-height:1.55;margin:0">Boucle locale de 3 secondes, du micro vers tes écouteurs : aucun réseau, aucun appel, rien n\'est gardé.</p>';
  const r = phoneReception;
  if (r.active) {
    h += '<p style="margin:.9rem 0 0">Mode réception : <b>actif</b> — joignable tant que cet écran reste allumé, jusqu\'à '
      + phoneClock(r.until) + ' (<span id="phone-reception-count">'
      + phoneFmtDuration(Math.ceil(phoneReceptionRemainingMs() / 1000)) + "</span> restantes).</p>";
    h += '<p class="muted" style="font-size:13px;margin:.4rem 0 0">Écran gardé allumé : '
      + (r.wakeLock ? "oui (Wake Lock)." : (phoneWakeLockSupported()
        ? "non — le navigateur a refusé ou relâché le verrou; garde l'écran allumé toi-même."
        : "non — ce navigateur ne sait pas garder l'écran allumé; le mode tient tant que l'écran reste allumé."))
      + "</p>";
    h += '<p style="margin:.6rem 0 0"><button class="btn secondary" data-phone="reception-off">Arrêter le mode réception</button></p>';
  } else {
    h += '<p style="margin:.9rem 0 0"><button class="btn secondary" data-phone="reception-on">Mode réception — 30 min</button></p>';
    if (r.endNote) h += '<p class="muted" style="font-size:13px;margin:.4rem 0 0">' + esc(r.endNote) + "</p>";
  }
  if (phoneAbsenceNote)
    h += '<p class="muted" style="font-size:13px;line-height:1.55;margin:.6rem 0 0">' + esc(phoneAbsenceNote) + "</p>";
  h += phoneQualityWeekHTML();
  h += '<p class="muted" style="font-size:13px;line-height:1.55;margin:.7rem 0 0">La sonnerie entrante exige cette page ouverte et la ligne connectée. Page fermée ou téléphone en veille profonde : pas de sonnerie — Acrobits reste le chemin fiable pour être joint en tout temps.</p>';
  return h + "</section>";
}
function phoneContactsHTML() {
  const c = phoneContacts();
  const nums = Object.keys(c).sort();
  let h = '<h3 style="margin:1rem 0 .4rem">Carnet de noms (local)</h3>';
  if (!nums.length)
    h += '<p class="muted" style="font-size:13px;margin:0">Aucun nom pour le moment. Nomme un numéro et l\'écran d\'appel affichera son nom au lieu du seul numéro.</p>';
  else
    for (const n of nums)
      h += '<p class="muted" style="font-size:14px;margin:.3rem 0">' + esc(n) + " — " + esc(c[n])
        + ' <button class="btn secondary" data-phone="contact-del" data-num="' + esc(n) + '">Retirer</button></p>';
  h += '<div class="frow" style="margin-top:.6rem"><input class="field" id="phone-contact-num" type="tel" placeholder="Numéro" aria-label="Numéro du contact"><input class="field" id="phone-contact-name" type="text" placeholder="Nom" aria-label="Nom du contact"></div>'
    + '<p style="margin:.6rem 0 0"><button class="btn secondary" data-phone="contact-add">Ajouter au carnet</button></p>'
    + '<p class="muted" style="font-size:13px;line-height:1.55;margin:.6rem 0 0">Carnet gardé dans ce navigateur seulement, jamais envoyé au serveur. Si le carnet « Mes gens » du tableau existe, il a priorité sur celui-ci.</p>';
  return h;
}

/* ---------- Registre d'adaptateurs + cœur du module ---------- */
/* Ordre du registre = ordre d'affichage dans les réglages :
   l'intégré d'abord (c'est le défaut), le délégué ensuite. */
const phoneAdapters = { "siperb-native": createSiperbNativeAdapter, siperb: createSiperbAdapter };
let phoneCurrent = null; /* {adapter, config} */
let phoneLine = { state: "idle", did: "", reason: "" };
let phoneSession = null; /* {id, state, number, name, startedAt, durationSeconds, reason} */
let phonePrefill = ""; /* numéro pré-composé (boutons « Appeler » des listes) */

/* ---------- Test 2 appels assisté (SDK couplé au script de test) ----------
   Le script de test (pré-vol, délai de 5 000 ms entre les deux
   appels, journal horodaté, écart mesuré) vit ici, branché sur le
   SDK via l'adaptateur natif. Règle non négociable : le script ne
   compose JAMAIS tout seul — chaque appel part du toucher de
   Jean-Martin sur « Composer l'appel N », exactement comme le
   bouton Appeler ordinaire. Le script arme les étapes, compte le
   délai après la fin de l'appel 1 et mesure l'écart réel. */
const PHONE_TEST_DELAY_MS = 5000;
let phoneCallTest = { step: "idle", t1: 0, t2: 0, nextAt: 0, baseline: null, timerArmed: false };
function phoneTestTarget() {
  const st = phoneSettings();
  return String(st.recallNumber || "8734730882").replace(/\D/g, "") || "8734730882";
}
function phoneTestBaseline() {
  try {
    if (typeof state !== "undefined" && state && state.data && state.data.cdr)
      return state.data.cdr.total != null ? state.data.cdr.total : null;
  } catch (e) {}
  return null;
}
function phoneTestSync() {
  const t = phoneCallTest;
  const ended = !!(phoneSession && phoneSession.state === "ended");
  if (t.step === "dialed1" && ended) {
    t.step = "wait"; t.nextAt = Date.now() + PHONE_TEST_DELAY_MS;
  }
  if (t.step === "wait" && !t.timerArmed) {
    t.timerArmed = true;
    const wait = Math.max(0, t.nextAt - Date.now());
    const tt = setTimeout(() => {
      if (phoneCallTest.step === "wait") { phoneCallTest.step = "ready2"; phoneCallTest.timerArmed = false; phoneRerender(); }
    }, wait + 60);
    if (tt && typeof tt.unref === "function") tt.unref();
  }
  if (t.step === "dialed2" && ended) t.step = "done";
}
function phoneTestHTML() {
  const adapter = phoneAdapter();
  /* Mode natif seulement : l'adaptateur délégué ne peut pas
     composer dans la page, la carte y serait un faux bouton. */
  if (!adapter || adapter.mode !== "native") return "";
  phoneTestSync();
  const t = phoneCallTest;
  const target = phoneTestTarget();
  const fmtT = (ts) => ts ? new Date(ts).toLocaleTimeString("fr-CA", { hour12: false }) : "—";
  let body = "";
  if (t.step === "idle") {
    body = '<p class="muted" style="font-size:14px;line-height:1.55;margin:0 0 .8rem">Deux appels vers ton propre numéro <b>' + esc(target) + '</b>, espacés de <b>5 secondes</b> après la fin du premier. Le script prépare, chronomètre et journalise — mais <b>chaque appel part de ton toucher</b>, il ne compose jamais tout seul.</p>'
      + '<button class="btn" data-phone="test-start">Démarrer le test</button>';
  } else if (t.step === "ready1") {
    body = '<p style="font-size:14px;margin:0 0 .8rem">Étape 1 sur 2 — prêt. Ligne de base CDR : <b>' + (t.baseline == null ? "inconnue" : esc(t.baseline) + " appels") + '</b>.</p>'
      + '<button class="btn" data-phone="test-call">Composer l\'appel 1</button> <button class="btn ghost" data-phone="test-reset">Annuler</button>';
  } else if (t.step === "dialed1") {
    body = '<p style="font-size:14px;margin:0">Appel 1 parti à <b>' + esc(fmtT(t.t1)) + '</b>. Confirme la sonnerie chez toi, puis raccroche : le délai de 5 s partira tout seul dès la fin de l\'appel.</p>';
  } else if (t.step === "wait") {
    body = '<p style="font-size:14px;margin:0">Appel 1 terminé ✔ — délai de <b>5,0 s</b> en cours… le bouton de l\'appel 2 arrive.</p>';
  } else if (t.step === "ready2") {
    body = '<p style="font-size:14px;margin:0 0 .8rem">Délai écoulé ✔ — étape 2 sur 2, à toi :</p>'
      + '<button class="btn" data-phone="test-call">Composer l\'appel 2</button> <button class="btn ghost" data-phone="test-reset">Annuler</button>';
  } else if (t.step === "dialed2") {
    body = '<p style="font-size:14px;margin:0">Appel 2 parti à <b>' + esc(fmtT(t.t2)) + '</b>. Confirme la sonnerie, puis raccroche pour fermer le test.</p>';
  } else if (t.step === "done") {
    const ecart = t.t1 && t.t2 ? ((t.t2 - t.t1) / 1000).toFixed(1) : "—";
    body = '<p style="font-size:14px;line-height:1.55;margin:0 0 .8rem">Test terminé ✔<br>Appel 1 : <b>' + esc(fmtT(t.t1)) + '</b> · Appel 2 : <b>' + esc(fmtT(t.t2)) + '</b><br>Écart entre les départs : <b>' + esc(ecart) + ' s</b> (délai de 5,0 s après la fin de l\'appel 1, plus ton temps de toucher).<br><span class="muted">Dis « reçu » à Gazizazi : elle confirme les deux appels au CDR.</span></p>'
      + '<button class="btn ghost" data-phone="test-reset">Recommencer</button>';
  }
  return '<div class="phone-script"><h3 style="margin:0 0 .5rem">Test 2 appels — SDK + script</h3>' + body + "</div>";
}

/* ---------- Bloc « Scripts d'action » (2026-12-12) ----------
   Le bloc qui regroupe les outils préparés du panneau
   Téléphone : le test 2 appels, le rappel du dernier
   manqué et le mini-script. Le mini-script calcule ET agit :
   ses instructions call/wait/sms s'exécutent toutes seules,
   dans l'ordre, dès le toucher sur « Exécuter » (décision de
   Jean-Martin du 2026-12-12 : « arrêt les restrictions » —
   plus d'étapes armées, plus de plan à confirmer).
   Mode natif seulement : l'adaptateur délégué ne compose
   pas dans la page, le bloc y serait des faux boutons. */
function phoneScriptsHTML() {
  const adapter = phoneAdapter();
  if (!adapter || adapter.mode !== "native") return "";
  let h = '<section class="card admin-section"><h2>Scripts d\'action</h2>'
    + '<p class="muted" style="font-size:13.5px;line-height:1.55;margin:0 0 .9rem">Des outils préparés d\'avance : le test et le rappel partent des <b>boutons</b>, et le mini-script <b>calcule et agit</b> — ses actions call/wait/sms partent toutes seules, dans l\'ordre, dès que tu touches « Exécuter ».</p>';
  h += phoneTestHTML();
  h += phoneRecallScriptHTML();
  h += phoneScriptCalcHTML();
  return h + "</section>";
}

/* Script « Rappeler le dernier manqué » : prend la tête de
   la liste « À rappeler » (dérivée du journal du module)
   et l'offre prête à composer d'un toucher — le bouton
   réutilise l'action callback-call ordinaire. Rien en
   attente = le script le dit, il n'invente aucun numéro. */
function phoneRecallScriptHTML() {
  const rows = phoneCallbackList();
  let body = "";
  if (!rows.length) {
    body = '<p class="muted" style="font-size:14px;line-height:1.55;margin:0">Aucun manqué en attente dans le journal du module : rien à rappeler. Le premier entrant manqué, refusé ou échoué vu par le module apparaîtra ici, prêt à rappeler d\'un toucher.</p>';
  } else {
    const r = rows[0];
    const label = r.name ? esc(r.name) + " (" + esc(r.number) + ")" : esc(r.number);
    body = '<p style="font-size:14px;line-height:1.55;margin:0 0 .8rem">Dernier manqué en attente : <b>' + label + '</b> <span class="muted" style="font-size:13px">— '
      + esc(PHONE_CALLBACK_WORDS[r.result] || r.result) + " · " + esc(phoneCallbackWhen(r.lastAt))
      + (r.count > 1 ? " · ×" + r.count : "")
      + (rows.length > 1 ? " · " + (rows.length - 1) + " autre(s) en attente dans « À rappeler » ci-dessous" : "")
      + "</span></p>"
      + '<button class="btn" data-phone="callback-call" data-num="' + esc(r.number) + '">Composer le rappel</button>';
  }
  return '<div class="phone-script" style="margin-top:1rem;border-top:1px solid #1d2c4d;padding-top:.9rem"><h3 style="margin:0 0 .5rem">Rappeler le dernier manqué</h3>' + body + "</div>";
}

/* ---------- Mini-script : syntaxe Lua simple, maths et variables (2026-12-12) ----------
   Demandé par Jean-Martin : dans les scripts, les maths et
   les variables doivent MARCHER. Syntaxe Lua simple (son
   choix de famille, tranché « à toi » : Lua plutôt que JS
   ou visuel), évaluée par un parseur maison — jamais
   d'eval() : son texte ne devient pas du code du module.
   Une instruction par ligne :
     nom = expression          (variable; « local » accepté)
     print(expression)         (affiche une ligne de résultat)
     call numéro               (compose, à l'exécution automatique)
     wait secondes             (attend, 1 à 3600)
     sms numéro, "message"     (envoie un vrai SMS via l'Admin)
     -- commentaire
   Expressions : nombres, "chaînes", variables, + - * / % ^,
   « .. » pour coller du texte (comme en Lua), parenthèses,
   moins unaire. « + » est strictement numérique, comme en
   Lua : pour du texte, c'est « .. ». Variables fournies :
   journal (bilans du journal du module), manques (rappels
   en attente), cible (numéro cible du test), solde (le
   solde de la photo du compte, 0 si illisible). Une erreur
   arrête le script et nomme sa ligne — rien n'est deviné.
   ACTIONS (remises le 2026-12-12, « arrêt les
   restrictions ») : call/wait/sms sont collectées pendant
   le run, puis exécutées AUTOMATIQUEMENT dans l'ordre par
   phoneScriptRunActions — un toucher sur « Exécuter »
   lance tout, sans étape intermédiaire. Seule restriction
   qui reste : aucune action dans un corps de boucle for
   (scan statique, erreur nommée avant de rouler). */
function phoneScriptSolde() {
  try {
    if (typeof state !== "undefined" && state && state.data && typeof state.data.balance === "number")
      return state.data.balance;
  } catch (e) {}
  return 0;
}
function phoneScriptBuiltins() {
  return {
    journal: phoneCallLog().length,
    manques: phoneCallbackList().length,
    cible: phoneTestTarget(),
    solde: phoneScriptSolde(),
    debug: 5143828498,
    admin: 8734730882,
  };
}
function phoneScriptFmt(v) {
  if (typeof v === "string") return v;
  if (typeof v !== "number" || !isFinite(v)) return String(v);
  return String(Math.round(v * 10000) / 10000);
}
function phoneScriptTokens(line) {
  const toks = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (c === "-" && line[i + 1] === "-") break; /* commentaire Lua */
    if (c === '"' || c === "'") {
      let j = i + 1, s = "";
      while (j < line.length && line[j] !== c) { s += line[j]; j++; }
      if (j >= line.length) throw new Error("chaîne non fermée");
      toks.push({ t: "str", v: s }); i = j + 1; continue;
    }
    if (c >= "0" && c <= "9") {
      let j = i, s = "";
      while (j < line.length && /[0-9.]/.test(line[j])) { s += line[j]; j++; }
      const n = Number(s);
      if (!isFinite(n)) throw new Error("nombre illisible : " + s);
      toks.push({ t: "num", v: n }); i = j; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i, s = "";
      while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) { s += line[j]; j++; }
      toks.push({ t: "id", v: s }); i = j; continue;
    }
    if (c === "." && line[i + 1] === ".") { toks.push({ t: "op", v: ".." }); i += 2; continue; }
    if ("+-*/%^()=,".indexOf(c) >= 0) { toks.push({ t: "op", v: c }); i++; continue; }
    throw new Error("caractère inconnu : " + c);
  }
  return toks;
}
function phoneScriptParse(toks, vars) {
  let pos = 0;
  const peek = () => toks[pos];
  const next = () => toks[pos++];
  function num2(a, b, op) {
    if (typeof a !== "number" || typeof b !== "number")
      throw new Error("« " + op + " » exige des nombres (pour du texte, utilise « .. »)");
    if ((op === "/" || op === "%") && b === 0) throw new Error("division par zéro");
    if (op === "+") return a + b;
    if (op === "-") return a - b;
    if (op === "*") return a * b;
    if (op === "/") return a / b;
    if (op === "%") return a % b;
    return Math.pow(a, b);
  }
  function parseExpr() { return parseConcat(); }
  function parseConcat() {
    const left = parseAdd();
    const tk = peek();
    if (tk && tk.t === "op" && tk.v === "..") { next(); return phoneScriptFmt(left) + phoneScriptFmt(parseConcat()); }
    return left;
  }
  function parseAdd() {
    let left = parseMul();
    for (;;) {
      const tk = peek();
      if (tk && tk.t === "op" && (tk.v === "+" || tk.v === "-")) { next(); left = num2(left, parseMul(), tk.v); }
      else return left;
    }
  }
  function parseMul() {
    let left = parsePow();
    for (;;) {
      const tk = peek();
      if (tk && tk.t === "op" && (tk.v === "*" || tk.v === "/" || tk.v === "%")) { next(); left = num2(left, parsePow(), tk.v); }
      else return left;
    }
  }
  function parsePow() {
    const base = parseUnary();
    const tk = peek();
    if (tk && tk.t === "op" && tk.v === "^") { next(); return num2(base, parsePow(), "^"); }
    return base;
  }
  function parseUnary() {
    const tk = peek();
    if (tk && tk.t === "op" && tk.v === "-") {
      next();
      const v = parseUnary();
      if (typeof v !== "number") throw new Error("« - » exige un nombre");
      return -v;
    }
    return parseAtom();
  }
  function parseAtom() {
    const tk = next();
    if (!tk) throw new Error("expression incomplète");
    if (tk.t === "num" || tk.t === "str") return tk.v;
    if (tk.t === "id") {
      if (!(tk.v in vars)) throw new Error("variable inconnue : " + tk.v);
      return vars[tk.v];
    }
    if (tk.t === "op" && tk.v === "(") {
      const v = parseExpr();
      const close = next();
      if (!close || close.t !== "op" || close.v !== ")") throw new Error("« ) » attendu");
      return v;
    }
    throw new Error("élément inattendu : " + tk.v);
  }
  return {
    parseExpr: parseExpr,
    done: () => pos >= toks.length,
    expectOp: (v) => {
      const tk = next();
      if (!tk || tk.t !== "op" || tk.v !== v) throw new Error("« " + v + " » attendu");
    },
    expectId: (v) => {
      const tk = next();
      if (!tk || tk.t !== "id" || tk.v !== v) throw new Error("« " + v + " » attendu");
    },
    peekOp: (v) => {
      const tk = peek();
      return !!(tk && tk.t === "op" && tk.v === v);
    },
  };
}
const PHONE_SCRIPT_FOR_MAX = 1000; /* tours de boucle max, anti-emballement */
function phoneScriptRun(src) {
  const vars = phoneScriptBuiltins();
  const out = [];
  const steps = [];
  const lines = String(src == null ? "" : src).split(/\r?\n/);
  const err = phoneScriptExec(lines, 0, lines.length, vars, out, steps, 0);
  return { out: out, error: err, steps: steps };
}
/* Une instruction d'action (call / wait / sms) : validée ici
   et collectée dans steps — l'exécution réelle est ailleurs
   (phoneScriptRunActions), le moteur ne fait que préparer.
   Validations : call/sms exigent un numéro d'au moins 7
   chiffres; wait, un nombre de secondes entre 1 et 3600;
   sms, une virgule puis un message non vide de 320
   caractères max. */
function phoneScriptAction(kw, rest, vars, out, steps) {
  const ps = phoneScriptParse(rest, vars);
  if (kw === "call") {
    const v = ps.parseExpr();
    if (!ps.done()) throw new Error("éléments en trop en fin de ligne");
    const num = String(v == null ? "" : v).replace(/\D/g, "");
    if (num.length < 7) throw new Error("call exige un numéro d'au moins 7 chiffres");
    steps.push({ type: "call", number: num });
    out.push("Action " + steps.length + " : appeler le " + num);
    return;
  }
  if (kw === "wait") {
    const v = ps.parseExpr();
    if (!ps.done()) throw new Error("éléments en trop en fin de ligne");
    if (typeof v !== "number" || !(v >= 1 && v <= 3600))
      throw new Error("wait exige un nombre de secondes entre 1 et 3600");
    steps.push({ type: "wait", seconds: Math.round(v) });
    out.push("Action " + steps.length + " : attendre " + Math.round(v) + " s");
    return;
  }
  const v = ps.parseExpr();
  ps.expectOp(",");
  const m = ps.parseExpr();
  if (!ps.done()) throw new Error("éléments en trop en fin de ligne");
  const num = String(v == null ? "" : v).replace(/\D/g, "");
  if (num.length < 7) throw new Error("sms exige un numéro d'au moins 7 chiffres");
  const text = typeof m === "string" ? m : phoneScriptFmt(m);
  if (!text) throw new Error("sms exige un message non vide");
  if (text.length > 320) throw new Error("sms : message trop long (320 caractères max)");
  steps.push({ type: "sms", number: num, message: text });
  out.push("Action " + steps.length + " : SMS au " + num + " : « " + text + " »");
}
/* Exécute les lignes [start, end) ; retourne le numéro de
   ligne en erreur, ou 0. Les boucles for rappellent cette
   fonction pour leur corps (profondeur max 4). */
function phoneScriptExec(lines, start, end, vars, out, steps, depth) {
  for (let i = start; i < end; i++) {
    const lineNo = i + 1;
    let toks;
    try { toks = phoneScriptTokens(lines[i]); } catch (e) {
      out.push("Erreur ligne " + lineNo + " : " + e.message);
      return lineNo;
    }
    if (!toks.length) continue;
    try {
      if (toks[0].t === "id" && toks[0].v === "end")
        throw new Error("« end » sans boucle for ouverte");
      if (toks[0].t === "id" && toks[0].v === "for") {
        i = phoneScriptFor(lines, i, end, vars, out, steps, depth);
        continue;
      }
      let start2 = 0;
      let assignTo = null;
      if (toks[0].t === "id" && toks[0].v === "local") start2 = 1;
      if (toks[start2] && toks[start2].t === "id" && toks[start2 + 1] && toks[start2 + 1].t === "op" && toks[start2 + 1].v === "=") {
        assignTo = toks[start2].v;
        start2 += 2;
      } else if (toks[0].t === "id" && toks[0].v === "print") {
        start2 = 1; /* print(expr) : l'atome parenthèse fait le reste */
      }
      /* Les instructions d'action — call / sms / wait — en
         position d'instruction : validées et collectées par
         phoneScriptAction. Une affectation (call = 3) n'est
         PAS une action : c'est une variable comme une autre. */
      const kw = !assignTo && toks[start2] && toks[start2].t === "id" ? toks[start2].v : "";
      if (kw === "call" || kw === "wait" || kw === "sms") {
        phoneScriptAction(kw, toks.slice(start2 + 1), vars, out, steps);
        continue;
      }
      const ps = phoneScriptParse(toks.slice(start2), vars);
      const value = ps.parseExpr();
      if (!ps.done()) throw new Error("éléments en trop en fin de ligne");
      if (assignTo) vars[assignTo] = value;
      else out.push(phoneScriptFmt(value));
    } catch (e) {
      if (e && e.scriptError) return e.scriptError;
      out.push("Erreur ligne " + lineNo + " : " + e.message);
      return lineNo;
    }
  }
  return 0;
}
/* Boucle for numérique, façon Lua : for i = a, b[, pas] do
   … end. Corps calcul/print seulement : les actions
   (call/sms/wait) y sont refusées par un scan statique
   AVANT le premier tour, erreur nommée à la ligne de
   l'action — c'est la seule restriction qui reste.
   Max 1000 tours, imbrication max 4. */
function phoneScriptFor(lines, i, end, vars, out, steps, depth) {
  if (depth >= 4) throw new Error("boucles imbriquées : max 4 niveaux");
  const toks = phoneScriptTokens(lines[i]);
  if (!toks[1] || toks[1].t !== "id" || !toks[2] || toks[2].t !== "op" || toks[2].v !== "=")
    throw new Error("for mal formé — attendu : for i = début, fin do");
  const varName = toks[1].v;
  const ps = phoneScriptParse(toks.slice(3), vars);
  const a = ps.parseExpr();
  ps.expectOp(",");
  const b = ps.parseExpr();
  let step = 1;
  if (ps.peekOp(",")) { ps.expectOp(","); step = ps.parseExpr(); }
  ps.expectId("do");
  if (!ps.done()) throw new Error("éléments en trop après « do »");
  if (typeof a !== "number" || typeof b !== "number" || typeof step !== "number")
    throw new Error("for exige des nombres (début, fin, pas)");
  if (step === 0) throw new Error("le pas d'un for ne peut pas être 0");
  /* Trouver le « end » qui ferme, en comptant les for imbriqués. */
  let bodyEnd = -1, nest = 0;
  for (let j = i + 1; j < end; j++) {
    let tj = null;
    try { tj = phoneScriptTokens(lines[j]); } catch (e) { tj = null; }
    if (!tj || !tj.length || tj[0].t !== "id") continue;
    if (tj[0].v === "for") nest++;
    else if (tj[0].v === "end") { if (nest === 0) { bodyEnd = j; break; } nest--; }
  }
  if (bodyEnd < 0) throw new Error("boucle for sans « end »");
  /* Scan statique : aucune action (call/sms/wait) dans un
     corps de boucle — refusée nommément AVANT de rouler, pas
     au fil des tours. La plage [i+1, bodyEnd) couvre aussi
     les corps des boucles imbriquées. Une affectation
     (call = 3) n'est pas une action. */
  for (let j = i + 1; j < bodyEnd; j++) {
    let tj = null;
    try { tj = phoneScriptTokens(lines[j]); } catch (e) { tj = null; }
    if (!tj || !tj.length || tj[0].t !== "id") continue;
    if ((tj[0].v === "call" || tj[0].v === "wait" || tj[0].v === "sms")
        && !(tj[1] && tj[1].t === "op" && tj[1].v === "=")) {
      out.push("Erreur ligne " + (j + 1) + " : les actions (call/sms/wait) ne vont pas dans une boucle");
      throw { scriptError: j + 1 };
    }
  }
  let count = 0;
  for (let v = a; step > 0 ? v <= b : v >= b; v += step) {
    if (++count > PHONE_SCRIPT_FOR_MAX)
      throw new Error("boucle trop longue (max " + PHONE_SCRIPT_FOR_MAX + " tours)");
    vars[varName] = v;
    const err = phoneScriptExec(lines, i + 1, bodyEnd, vars, out, steps, depth + 1);
    if (err) throw { scriptError: err };
  }
  return bodyEnd;
}

let phoneScriptText = null; /* null = pas encore lu du stockage */
let phoneScriptOut = null;  /* dernières lignes de résultat */
/* Exemples prêts à charger (boutons au-dessus de l'éditeur) :
   chacun roule tel quel, sans erreur, même journal vide.
   L'exemple 6 (« Plan d'action ») contient call/wait/sms :
   le charger ne fait que l'afficher — les actions ne
   partent qu'au toucher sur « Exécuter ». */
const PHONE_SCRIPT_EXAMPLES = [
  { title: "Coût d'appels", code: "-- Exemple 1 : coût d'appels\nprix = 0.009\nnb = 120\ntotal = prix * nb\nprint(\"Coût pour \" .. nb .. \" minutes : \" .. total .. \" $\")" },
  { title: "Mon solde en minutes", code: "-- Exemple 2 : combien de minutes mon solde peut payer?\n-- « solde » est fourni par le module (photo du compte).\ntarif = 0.009\nminutes = solde / tarif\nprint(\"Solde : \" .. solde .. \" $\")\nprint(\"Minutes possibles : \" .. minutes)" },
  { title: "Durée décomposée", code: "-- Exemple 3 : décomposer une durée en secondes\nduree = 3661\nmin = (duree - duree % 60) / 60\nsec = duree % 60\nprint(duree .. \" s = \" .. min .. \" min \" .. sec .. \" s\")" },
  { title: "Budget mensuel", code: "-- Exemple 4 : budget mensuel estimé\npar_numero = 1.10\nnumeros = 3\nminutes = 200\ncout_minutes = minutes * 0.009\ntotal = numeros * par_numero + cout_minutes\nprint(\"Numéros : \" .. numeros * par_numero .. \" $\")\nprint(\"Minutes : \" .. cout_minutes .. \" $\")\nprint(\"Total estimé : \" .. total .. \" $ / mois\")" },
  { title: "Mon journal", code: "-- Exemple 5 : les chiffres du module, fournis tout seuls\nprint(\"Bilans au journal : \" .. journal)\nprint(\"Manqués en attente : \" .. manques)\nprint(\"Numéro cible du test : \" .. cible)" },
  { title: "Plan d'action", code: "-- Exemple 6 : le coût des minutes, puis le plan d'action\n-- Au toucher sur « Exécuter », les actions partent toutes seules, dans l'ordre.\nprix_par_minute = 0.54\ncout_total = 0\nfor minute = 1, 3 do\n  cout_total = cout_total + prix_par_minute\n  print(\"Après \" .. minute .. \" minute(s) : \" .. cout_total .. \" $\")\nend\ncall cible\nwait 5\nsms cible, \"Le coût total est de \" .. cout_total .. \" $\"" },
  { title: "Boucle for", code: "-- Exemple 7 : boucle for — coût cumulé, minute par minute\ntotal = 0\nfor i = 1, 5 do\n  total = total + i * 0.009 * 60\n  print(\"Minute \" .. i .. \" : cumul \" .. total .. \" $\")\nend\nprint(\"Total : \" .. total .. \" $\")" },
];
function phoneScriptLoad() {
  if (phoneScriptText == null) {
    const saved = phoneLsJson("script", null);
    phoneScriptText = typeof saved === "string" && saved ? saved : PHONE_SCRIPT_EXAMPLES[0].code;
  }
  return phoneScriptText;
}
function phoneScriptCalcHTML() {
  let body = '<p class="muted" style="font-size:13.5px;line-height:1.55;margin:0 0 .6rem">Un mini-script en <b>syntaxe Lua simple</b> qui marche pour vrai : <b>variables</b> (<code>x = 5</code>), <b>maths</b> (<code>+ - * / % ^</code>, parenthèses), <code>print(...)</code> pour afficher, <code>..</code> pour coller du texte, <code>--</code> pour commenter. Variables fournies : <code>journal</code>, <code>manques</code>, <code>cible</code>, <code>solde</code>, <code>debug</code> (5143828498), <code>admin</code> (8734730882). Boucle : <code>for i = 1, 5 do … end</code> (actions interdites dedans). <b>Actions</b> : <code>call numéro</code>, <code>wait secondes</code>, <code>sms numéro, "message"</code> — au toucher sur <b>Exécuter</b>, le calcul roule, puis les actions partent <b>toutes seules, dans l\'ordre</b>, sans étape intermédiaire; chaque résultat s\'écrit dans la sortie. Le SMS part via l\'Admin (déverrouille-le d\'abord). Ton texte est gardé sur cet appareil.</p>'
    + '<p style="margin:0 0 .6rem">' + PHONE_SCRIPT_EXAMPLES.map((ex, i) => '<button class="btn secondary" data-phone="script-example" data-idx="' + i + '" style="margin:0 .35rem .35rem 0">' + (i + 1) + ". " + esc(ex.title) + "</button>").join("") + "</p>"
    + '<textarea id="phone-script-src" rows="7" style="width:100%;box-sizing:border-box;font-family:ui-monospace,monospace;font-size:13.5px;line-height:1.5;padding:.6rem;border-radius:10px;border:1px solid #1d2c4d;background:transparent;color:inherit">' + esc(phoneScriptLoad()) + "</textarea>"
    + '<p style="margin:.6rem 0 0"><button class="btn" data-phone="script-run">Exécuter</button></p>';
  if (phoneScriptOut) {
    body += '<div style="margin-top:.7rem;padding:.6rem .7rem;border:1px solid #1d2c4d;border-radius:10px;font-family:ui-monospace,monospace;font-size:13px;line-height:1.6">'
      + (phoneScriptOut.length ? phoneScriptOut.map((l) => esc(l)).join("<br>") : '<span class="muted">Aucune sortie — ajoute des lignes print(...).</span>')
      + "</div>";
  }
  return '<div class="phone-script" style="margin-top:1rem;border-top:1px solid #1d2c4d;padding-top:.9rem"><h3 style="margin:0 0 .5rem">Mini-script — calcul et actions (Lua simple)</h3>' + body + "</div>";
}

/* ---------- Exécution automatique des actions du mini-script ----------
   Décision de Jean-Martin (2026-12-12, « arrêt les
   restrictions ») : plus d'étapes armées, plus de plan à
   confirmer. Un toucher sur « Exécuter » roule le calcul,
   puis les actions collectées partent toutes seules, dans
   l'ordre, par les MÊMES chemins que les boutons : la
   composition du panneau pour call, l'envoi SMS de l'Admin
   pour sms. Chaque résultat s'ajoute à la sortie du script,
   avec re-rendu à chaque étape. Un seul run automatique à
   la fois (garde-fou phoneScriptRunning). */
let phoneScriptRunning = false;

/* Le chemin de composition du panneau, partagé : le bouton
   « Appeler », le rappel « À rappeler » ET les actions call
   des scripts passent par ici — un seul chemin, jamais un
   parallèle. Retourne l'identifiant de session, ou null si
   l'adaptateur n'a pas pu composer (ligne non connectée). */
async function phoneDialNumber(num) {
  phonePrefill = ""; /* consommé : le prochain rendu ne réimpose pas le numéro */
  /* Le geste (ou le script) qui mène ici est le moment de
     réveiller l'audio (politique autoplay) AVANT l'appel. */
  phoneResumeAudioContexts();
  phoneLogTiming("Appel composé : " + num);
  phoneCallQuality = null;
  await phoneInit();
  const id = phoneAdapter().call(num);
  if (id != null) { phoneSession = { id: id, state: "ringing", number: num, direction: "out", name: phoneContactName(num) }; }
  return id;
}

/* Chargeur paresseux du module Admin (admin.js) : réutilise
   ensureAdmin() du cœur quand il existe; la promesse est
   mémorisée, un échec est oublié (on peut réessayer). */
let phoneAdminLoadPromise = null;
function phoneLoadAdminModule() {
  const ready = typeof window !== "undefined" && window.GWAdmin ? window.GWAdmin : null;
  if (ready) return Promise.resolve(ready);
  if (phoneAdminLoadPromise) return phoneAdminLoadPromise;
  phoneAdminLoadPromise = new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const a = typeof window !== "undefined" && window.GWAdmin ? window.GWAdmin : null;
      if (!a) phoneAdminLoadPromise = null;
      resolve(a);
    };
    try {
      if (typeof ensureAdmin === "function") ensureAdmin().then(finish, finish);
      else finish();
    } catch (e) { finish(); }
  });
  return phoneAdminLoadPromise;
}

/* L'envoi SMS d'une étape : même mécanisme que le bouton
   Envoyer de l'Admin (GWAdmin.sendSms → action serveur
   send_sms), expéditeur = le DID cible du module. Retourne
   la ligne de journal à afficher — le vrai résultat, jamais
   un succès simulé. */
async function phoneScriptSendSms(step) {
  if (!phoneAdminPassword()) return "SMS non envoyé : déverrouille l'Admin d'abord";
  const admin = await phoneLoadAdminModule();
  if (!admin || typeof admin.sendSms !== "function")
    return "SMS non envoyé au " + step.number + " : le module Admin n'a pas pu être chargé";
  let res = null;
  try { res = await admin.sendSms(phoneTestTarget(), step.number, step.message); } catch (e) { res = null; }
  if (res && res.ok) return "SMS envoyé au " + step.number;
  return "SMS non envoyé au " + step.number + " : " + ((res && res.error) || "échec inconnu");
}

/* Le runner automatique : exécute les étapes dans l'ordre,
   sans aucun toucher de plus, et journalise chaque résultat
   dans la sortie du script (le tableau « out » du run, qui
   est aussi phoneScriptOut à l'écran). */
async function phoneScriptRunActions(steps, out) {
  if (phoneScriptRunning) {
    out.push("Exécution automatique déjà en cours — celle-ci est ignorée.");
    phoneRerender();
    return;
  }
  phoneScriptRunning = true;
  const log = (line) => { out.push(line); phoneRerender(); };
  try {
    for (const step of steps) {
      if (step.type === "call") {
        const id = await phoneDialNumber(step.number);
        log(id != null
          ? "Appel lancé vers le " + step.number
          : "Appel non lancé vers le " + step.number + " : le téléphone n'est pas connecté");
      } else if (step.type === "wait") {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, step.seconds * 1000);
          if (t && typeof t.unref === "function") t.unref();
        });
        log("Attente de " + step.seconds + " s terminée");
      } else if (step.type === "sms") {
        log(await phoneScriptSendSms(step));
      }
    }
  } finally {
    phoneScriptRunning = false;
  }
}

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
  adapter.on("incoming", p => {
    const num = (p && p.fromNumber) || "";
    phoneCallQuality = null;
    phoneSession = { id: p && p.sessionId, state: "ringing-in", number: num, direction: "in", name: phoneContactName(num) || (p && p.fromName) || "" };
    phoneRerender();
  });
  adapter.on("quality", p => {
    adopt(p);
    if (!p || !p.quality) return;
    phoneCallQuality = p.quality;
    if (phoneSession) phoneSession.quality = p.quality;
    const now = Date.now();
    if (now - phoneQualityRenderAt >= 2000) { phoneQualityRenderAt = now; phoneRerender(); }
  });
  adapter.on("progress", p => { adopt(p); if (phoneSession && (!p || p.sessionId === phoneSession.id)) { phoneSession.state = "ringing"; phoneLogTiming("Ça sonne — la passerelle signale la progression"); phoneRerender(); } });
  adapter.on("connected", p => {
    adopt(p);
    if (!phoneSession) phoneSession = { id: p && p.sessionId, state: "connected", number: "" };
    phoneSession.state = "connected"; phoneSession.answered = true; phoneSession.startedAt = (p && p.startedAt) || Date.now();
    phoneLogTiming("Appel répondu — le son devrait suivre immédiatement");
    phoneRerender();
  });
  adapter.on("ended", p => { adopt(p); if (phoneSession) { phoneSession.state = "ended"; phoneSession.durationSeconds = p && p.durationSeconds; phoneSession.reason = (p && p.reason) || "raccroché"; phoneLogTiming("Appel terminé (" + phoneSession.reason + ")"); phoneLogSessionEnd("ended"); } phoneRerender(); });
  adapter.on("failed", p => { adopt(p); if (phoneSession) { phoneSession.state = "failed"; phoneSession.reason = (p && p.reason) || "Échec de l'appel"; phoneLogSessionEnd("failed"); } phoneRerender(); });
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
  phoneCallQuality = null; phoneNaming = null;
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
/* Après un atterrissage « verrouillé », le champ de mot de
   passe admin est la prochaine action : on l'amène à l'écran
   et on lui donne le focus, sinon la carte verrouillée a
   l'air d'une impasse (bogue du 2026-12-12 : connexion
   demandée, rien ne se passe, aucun champ en vue). Différé :
   le re-rendu vient de remplacer le DOM. Tout est défensif —
   aucun environnement (tests compris) ne peut planter là. */
function phoneFocusAdminPassword() {
  try {
    if (typeof document === "undefined" || !document || typeof document.getElementById !== "function") return;
    const go = () => {
      try {
        const el = document.getElementById("phone-admin-pwd");
        if (!el) return;
        if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center" });
        if (typeof el.focus === "function") el.focus({ preventScroll: true });
      } catch (e) {}
    };
    if (typeof setTimeout === "function") setTimeout(go, 60); else go();
  } catch (e) {}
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
    h += '<p class="muted" style="font-size:14px;line-height:1.55;margin:0 0 .6rem">Le téléphone intégré se déverrouille avec le mot de passe admin du tableau (le même que l\'onglet Admin) : le serveur prépare alors la session Siperb, gardée en mémoire seulement.</p>';
    if (phoneLine.state === "failed" && phoneLine.reason)
      h += '<p style="font-size:14px;line-height:1.55;margin:0 0 .6rem"><b>' + esc(phoneLine.reason) + "</b></p>";
    h += '<label class="flabel" for="phone-admin-pwd">Mot de passe admin</label>'
      + '<div class="frow"><input class="field" id="phone-admin-pwd" type="password" placeholder="Mot de passe admin" aria-label="Mot de passe admin"><button class="btn" data-phone="native-unlock">Déverrouiller et connecter</button></div>'
      + phoneDelegatedFallbackHTML()
      + phoneTimingHTML();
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
    if (s.state === "ringing-in") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Appel entrant — ' + esc(phoneSessionLabel(s)) + '</p><p style="margin:.6rem 0 0"><button class="btn" data-phone="answer">Répondre</button> <button class="btn secondary" data-phone="reject">Refuser</button></p>' + phoneNamingHTML(s);
    else if (s.state === "ringing") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Ça sonne… ' + esc(phoneSessionLabel(s)) + '</p><p style="margin:.6rem 0 0"><button class="btn secondary" data-phone="hangup">Annuler</button></p>';
    else if (s.state === "connected") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">En communication — ' + esc(phoneSessionLabel(s)) + ' · <span id="phone-timer">' + phoneFmtDuration(phoneNativeTimer) + '</span></p><p style="margin:.6rem 0 0"><button class="btn secondary" data-phone="mute">' + (s.muted ? "Micro actif" : "Muet") + '</button> <button class="btn" data-phone="hangup">Raccrocher</button></p>' + phoneQualityHTML(s) + '<p class="muted" style="font-size:13px;margin:.5rem 0 0">En appel, le clavier envoie les tons (DTMF).</p>';
    else if (s.state === "ended") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Terminé — ' + esc(s.reason || "raccroché") + (s.durationSeconds != null ? " · " + phoneFmtDuration(s.durationSeconds) : "") + "</p>" + phoneBilanHTML(s) + phoneNamingHTML(s);
    else if (s.state === "failed") h += '<p class="muted" style="font-size:14px;margin:.7rem 0 0">Échec de l\'appel — ' + esc(s.reason || "") + "</p>" + phoneBilanHTML(s);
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
    + phoneContactsHTML()
    + '<p class="muted" style="font-size:13px;line-height:1.55;margin:.8rem 0 0">Réglages gardés dans ce navigateur seulement (clés goodone.phone.*). Aucun mot de passe ici : il reste chez la passerelle et chez toi.</p></section>';
}
function viewPhoneImpl() {
  phoneWireVisibility();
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
  h += phoneScriptsHTML();
  h += phoneCallbackHTML();
  h += phoneAudioReceptionHTML();
  if (!phoneSimple()) h += phoneSettingsHTML(adapter, st);
  return h;
}

/* ---------- Actions (délégation data-phone du script principal) ---------- */
async function handlePhoneAction(act, el) {
  const adapter = phoneAdapter();
  if (act === "open" || act === "register") { await phoneInit(); await adapter.register().catch(() => {}); phoneRerender(); return; }
  if (act === "unregister") { await adapter.unregister().catch(() => {}); phoneRerender(); return; }
  if (act === "call" || act === "callback-call") {
    /* « Appeler » d'une ligne « À rappeler » : même chemin que
       le bouton Appeler du panneau, le numéro vient de la
       ligne (et remplit le champ, pour que l'écran le montre). */
    let num;
    if (act === "callback-call") {
      num = el && el.dataset ? String(el.dataset.num || "").trim() : "";
      if (!num) return;
      try {
        const input = typeof document !== "undefined" ? document.getElementById("phone-number") : null;
        if (input) input.value = num;
      } catch (e) {}
    } else {
      num = phoneFieldVal("phone-number").trim();
    }
    /* Le clic est un vrai geste : phoneDialNumber réveille
       l'audio (politique autoplay) AVANT que l'appel parte.
       C'est le même chemin que les actions call des scripts. */
    await phoneDialNumber(num);
    phoneRerender(); return;
  }
  if (act === "test-start") {
    phoneCallTest = { step: "ready1", t1: 0, t2: 0, nextAt: 0, baseline: phoneTestBaseline(), timerArmed: false };
    phoneRerender(); return;
  }
  if (act === "test-reset") {
    phoneCallTest = { step: "idle", t1: 0, t2: 0, nextAt: 0, baseline: null, timerArmed: false };
    phoneRerender(); return;
  }
  if (act === "test-call") {
    /* Même chemin que « Appeler », mais le numéro est la cible du
       test (le propre DID de Jean-Martin) et l'heure de départ est
       journalisée. Le déclencheur reste son toucher sur le bouton :
       le script ne compose jamais de lui-même. */
    if (phoneCallTest.step !== "ready1" && phoneCallTest.step !== "ready2") return;
    const num = phoneTestTarget();
    try {
      const input = typeof document !== "undefined" ? document.getElementById("phone-number") : null;
      if (input) input.value = num;
    } catch (e) {}
    phoneResumeAudioContexts();
    phoneLogTiming("Test 2 appels : appel composé : " + num);
    phoneCallQuality = null;
    await phoneInit();
    const id = adapter.call(num);
    if (id != null) {
      phoneSession = { id: id, state: "ringing", number: num, direction: "out", name: phoneContactName(num) };
      if (phoneCallTest.step === "ready1") { phoneCallTest.t1 = Date.now(); phoneCallTest.step = "dialed1"; }
      else { phoneCallTest.t2 = Date.now(); phoneCallTest.step = "dialed2"; }
    }
    phoneRerender(); return;
  }
  if (act === "script-example") {
    /* Charge un exemple prêt dans l'éditeur (et le garde) :
       l'exécution reste au bouton Exécuter, rien ne roule
       tout seul au chargement. */
    const idx = el && el.dataset ? parseInt(el.dataset.idx || "", 10) : NaN;
    const ex = PHONE_SCRIPT_EXAMPLES[idx];
    if (ex) {
      phoneScriptText = ex.code;
      phoneLsSetJson("script", ex.code);
      phoneScriptOut = null;
    }
    phoneRerender();
    if (ex) {
      /* Le rendu de l'app restaure les valeurs des champs d'avant
         le rendu (anti-perte de frappe) : il remettrait l'ancien
         texte dans l'éditeur. On impose donc l'exemple directement
         dans le champ APRÈS le rendu, comme le composeur le fait
         pour le numéro. */
      try {
        const ta = typeof document !== "undefined"
          ? document.getElementById("phone-script-src") : null;
        if (ta) ta.value = ex.code;
      } catch (e) {}
    }
    return;
  }
  if (act === "script-run") {
    /* Mini-script Lua simple : le texte vient du champ du
       panneau, il est gardé tel quel (stockage du module) et
       exécuté par le parseur maison — jamais d'eval(). Si le
       run produit des actions (call/wait/sms) sans erreur,
       elles s'exécutent AUTOMATIQUEMENT dans l'ordre, sans
       autre toucher (décision « arrêt les restrictions »). */
    const src = phoneFieldVal("phone-script-src");
    phoneScriptText = src;
    phoneLsSetJson("script", src);
    const res = phoneScriptRun(src);
    phoneScriptOut = res.out;
    phoneRerender();
    if (!res.error && res.steps.length) await phoneScriptRunActions(res.steps, phoneScriptOut);
    return;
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
  if (act === "reject") { if (phoneSession) { phoneSession.declined = true; await adapter.reject(phoneSession.id).catch(() => {}); } return; }
  if (act === "hangup") { if (phoneSession) await adapter.hangup(phoneSession.id).catch(() => {}); return; }
  if (act === "save-settings") {
    const before = phoneSettings().adapter;
    phoneSetSetting("adapter", phoneFieldVal("phone-adapter") || "siperb-native");
    phoneSetSetting("recallNumber", phoneFieldVal("phone-recall").trim());
    if (phoneSettings().adapter !== before) phoneResetAdapter();
    phoneRerender(); return;
  }
  if (act === "reset-settings") { phoneClearSettings(); phoneResetAdapter(); phoneRerender(); return; }
  if (act === "echo-test") { phoneRunEchoTest(); return; }
  if (act === "reception-on") { await phoneReceptionStart(); return; }
  if (act === "reception-off") { phoneReceptionStop("manual"); return; }
  if (act === "contact-add") {
    phoneSetContact(phoneFieldVal("phone-contact-num"), phoneFieldVal("phone-contact-name"));
    phoneRerender(); return;
  }
  if (act === "contact-del") {
    phoneSetContact(el && el.dataset ? el.dataset.num || "" : "", "");
    phoneRerender(); return;
  }
  if (act === "contact-name") {
    phoneNaming = el && el.dataset ? String(el.dataset.num || "") : "";
    if (!phoneNaming) phoneNaming = null;
    phoneRerender(); return;
  }
  if (act === "contact-name-save") {
    const num = el && el.dataset ? String(el.dataset.num || "") : (phoneNaming || "");
    const name = phoneFieldVal("phone-naming-name");
    if (num && name.trim()) {
      phoneSetContact(num, name);
      if (phoneSession && phoneNormNum(phoneSession.number) === phoneNormNum(num)) phoneSession.name = name.trim();
    }
    phoneNaming = null;
    phoneRerender(); return;
  }
  if (act === "contact-name-cancel") { phoneNaming = null; phoneRerender(); return; }
  if (act === "callback-done") {
    const num = el && el.dataset ? String(el.dataset.num || "") : "";
    if (num) {
      /* Marqueur posé à la date du manqué le plus récent de la
         ligne : tout ce que la liste montrait est acquitté, un
         manqué PLUS récent refera surface tout seul. */
      const row = phoneCallbackList().find(r => r.key === phoneNormNum(num));
      phoneDismissCallback(num, row ? row.lastAt : undefined);
    }
    phoneRerender(); return;
  }
  if (act === "callback-done-all") {
    for (const r of phoneCallbackList()) phoneDismissCallback(r.key, r.lastAt);
    phoneRerender(); return;
  }
}

window.GWPhone={viewPhone:viewPhoneImpl,handle:handlePhoneAction,prefill:phonePrefillNumber,init:phoneInit,registerAdapter:phoneRegisterAdapter,adapter:phoneAdapter,settings:phoneSettings,clearSettings:phoneClearSettings,lineState:()=>phoneLine,sessionState:()=>phoneSession,liveState:()=>phoneLiveState,refreshLiveState:phoneFetchLiveState,nativePhase:()=>phoneNativePhase,timingLog:()=>phoneTiming.slice(),callLog:phoneCallLog,contacts:phoneContacts,contactName:phoneContactName,setContact:phoneSetContact,parseStats:phoneParseStatsReport,qualityWord:phoneQualityWord,qualityNow:()=>phoneCallQuality,echoState:()=>phoneEcho,echoVerdict:phoneEchoVerdict,receptionState:()=>phoneReception,noteAbsence:phoneNoteAbsence,callbacks:phoneCallbackList,dismissCallback:phoneDismissCallback,qualityWeek:phoneQualityWeek,testState:()=>phoneCallTest,testTarget:phoneTestTarget,runScript:phoneScriptRun,runScriptActions:phoneScriptRunActions,scriptRunning:()=>phoneScriptRunning,scriptExamples:PHONE_SCRIPT_EXAMPLES,SIPERB_PHONE_URL:SIPERB_PHONE_URL};
