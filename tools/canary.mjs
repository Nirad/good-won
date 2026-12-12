// Canary de rendu Good won (Phase 5, item CANARY) — moteur Node.
// Exécute le HTML RÉELLEMENT SERVI par la production dans jsdom,
// avec trois graines d'état local (vide, frais, empoisonnée — la
// famille qui plantait le boot avant le correctif page blanche),
// un fetch stubbé par le snapshot et le data.json live capturés
// par tools/canary.py, puis vérifie que le rendu initial se
// produit : #app rempli, autre chose que le « Lecture… » initial,
// au moins un marqueur métier, aucune erreur de la famille des
// plantages d'init. Verdict en dernière ligne : CANARY: PASS ou
// CANARY: FAIL — <cause>. Code de sortie 0 / 1.
// Lancé par tools/canary.py; à la main :
//   node tools/canary.mjs <dossier avec page.html snapshot.json data.json>
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

let pkg;
try {
  pkg = await import("jsdom");
} catch {
  const fallback = process.env.CANARY_JSDOM_PATH;
  if (!fallback) throw new Error("jsdom introuvable (tools/node_modules absent et CANARY_JSDOM_PATH non défini)");
  pkg = await import(pathToFileURL(fallback).href);
}
const { JSDOM, VirtualConsole } = pkg.default || pkg;

const dir = process.argv[2];
if (!dir) { console.error("usage: canary.mjs <dossier>"); process.exit(2); }
const html = readFileSync(dir + "/page.html", "utf8");
const snapshot = JSON.parse(readFileSync(dir + "/snapshot.json", "utf8"));
const dataJson = readFileSync(dir + "/data.json", "utf8");

function photosSeries() {
  const rows = [];
  const t0 = Date.now() - 40 * 60000;
  for (let i = 0; i < 20; i++) {
    const t = new Date(t0 + i * 2 * 60000);
    rows.push({ measuredAt: t.toISOString(), balance: 9.35, calls: 13, answered: 11, registered: true, minutes: 5.5, cost: 0.036 });
  }
  return rows;
}
const lastReg = JSON.stringify({ server: "ca.voip.ms", pop: "105", protocol: "UDP", clientApp: "Acrobits SIPIS", registerNext: "2026-12-11 18:50:46" });

const SEEDS = {
  "vide": {},
  "frais-enregistre": {
    "goodone.snapshotCache": JSON.stringify(snapshot),
    "goodone.photos": JSON.stringify(photosSeries()),
    "goodone.lastReg": lastReg,
    "goodone.mode": "simple", "goodone.period": "tout",
    "goodone.views": "[]", "goodone.audit": "[]",
    "goodone.phone.adapter": "siperb-native",
  },
  // La famille exacte des plantages corrigés par test_page_blanche :
  // un JSON non-tableau là où le code attend un tableau.
  "etat-empoisonne": {
    "goodone.snapshotCache": JSON.stringify(snapshot),
    "goodone.photos": JSON.stringify(photosSeries()),
    "goodone.lastReg": lastReg, "goodone.mode": "simple",
    "goodone.cards": JSON.stringify({ hero: true }),
    "goodone.views": JSON.stringify({ calls: [] }),
    "goodone.dropLog": JSON.stringify({ from: "2026-12-11T10:00:00-05:00" }),
    "goodone.audit": JSON.stringify({ pas: "un tableau" }),
  },
};

const CRASH_RE = /is not a function|Cannot read propert|is not defined|is not iterable/;
const MARKERS = ["Enregistré", "Non enregistré", "Solde", "Appels", "Injoignable"];

// Un plantage dur du script de la page (exception dans un timer
// jsdom) peut remonter jusqu'au processus Node : on le capture
// ici pour rendre quand même un verdict FAIL propre au lieu de
// mourir sans ligne CANARY.
let fatal = null;
process.on("uncaughtException", (e) => { if (!fatal) fatal = "exception non capturée : " + (e && e.stack || e); });
process.on("unhandledRejection", (e) => { if (!fatal) fatal = "rejet non géré : " + (e && e.stack || e); });

async function run(name, seed) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push("jsdomError: " + (e.detail && e.detail.stack || e.message)));
  vc.on("error", (m) => errors.push("console.error: " + m));
  const dom = new JSDOM(html, {
    url: "https://good-one-live.vercel.app/",
    runScripts: "dangerously",
    resources: "usable",
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.addEventListener("error", (e) => errors.push("window.onerror: " + (e.error && e.error.stack || e.message)));
      window.addEventListener("unhandledrejection", (e) => errors.push("unhandledrejection: " + (e.reason && e.reason.stack || e.reason)));
      window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
      window.scrollTo = () => {}; // jsdom ne l'implémente pas (bruit jsdomError sinon)
      for (const [k, v] of Object.entries(seed)) window.localStorage.setItem(k, v);
      window.fetch = (url, opts = {}) => {
        const u = String(url);
        const jsonRes = (obj, status = 200) => Promise.resolve({ ok: status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) });
        if (opts.method === "HEAD") return Promise.resolve({ ok: true, status: 200 });
        if (u.includes("/api/snapshot")) return jsonRes(snapshot);
        if (u.endsWith("data.json")) return jsonRes(JSON.parse(dataJson));
        if (u.includes("/api/admin")) {
          if ((opts.method || "GET") === "POST") return jsonRes({ ok: false, error: "stub" });
          return jsonRes(snapshot);
        }
        return jsonRes({}, 404);
      };
    },
  });
  await new Promise((r) => setTimeout(r, 3500));
  const app = dom.window.document.getElementById("app");
  const appHTML = app ? app.innerHTML : "";
  const markers = MARKERS.filter((m) => appHTML.includes(m));
  const rendered = appHTML.length > 200 && !appHTML.startsWith("Lecture") && markers.length > 0;
  const crashes = errors.filter((e) => CRASH_RE.test(e));
  dom.window.close();
  console.log(`[${name}] rendu=${rendered} #app=${appHTML.length} octets marqueurs=[${markers.join(", ")}] erreurs=${errors.length} plantages=${crashes.length}`);
  for (const e of errors.slice(0, 3)) console.log(`[${name}]   ${e.split("\n")[0]}`);
  return { name, rendered, crashes, errors };
}

let fail = null;
for (const [name, seed] of Object.entries(SEEDS)) {
  const r = await run(name, seed);
  if (!r.rendered && !fail) fail = `scénario « ${name} » : le rendu initial ne se produit pas (#app vide ou figé)`;
  if (r.crashes.length && !fail) fail = `scénario « ${name} » : ${r.crashes[0].split("\n")[0]}`;
  if (fatal) { fail = fail || fatal.split("\n")[0]; break; }
}
if (!fail && fatal) fail = fatal.split("\n")[0];
if (fail) {
  console.log("CANARY: FAIL — " + fail);
  process.exit(1);
}
console.log("CANARY: PASS");
