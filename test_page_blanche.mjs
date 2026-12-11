// Tests « page blanche » pour Good won :
// une valeur localStorage goodone.* dont le JSON n'est PAS un tableau
// là où le code attend un tableau plantait le rendu (boot compris) :
//   - goodone.cards  (objet/nombre) → showCard : state.cards.includes
//   - goodone.views  (objet/chaîne) → savedViewsHTML : forEach
//   - goodone.dropLog (objet/chaîne) → knownDrops : forEach
// Correctif : lecture tolérante lsArr + normalisation à l'init —
// les entrées valides sont conservées, rien n'est effacé.
// Même patron que les autres suites : extraction de tranches, stubs,
// aucun vrai DOM. Lancer : node --test test_page_blanche.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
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

/* ============ lsGet / lsJSON / lsArr avec un localStorage simulé ============ */
function makeLs(store) {
  const code = slice(script, "const lsGet=", "const ssGet=");
  const factory = new Function("localStorage",
    code + ";return {lsGet, lsJSON, lsArr}");
  return factory({ getItem: (k) => (k in store ? store[k] : null), setItem: () => {}, removeItem: () => {} });
}

test("lsArr : un vrai tableau passe tel quel, entrées conservées", () => {
  const { lsArr } = makeLs({ "goodone.cards": JSON.stringify(["hero", "solde"]) });
  assert.deepEqual(lsArr("goodone.cards", null), ["hero", "solde"]);
});

test("lsArr : objet, nombre, chaîne, null, JSON tronqué → repli, aucun plantage", () => {
  const { lsArr } = makeLs({
    "k.obj": JSON.stringify({ hero: true }),
    "k.num": "42",
    "k.str": JSON.stringify("hero"),
    "k.nul": "null",
    "k.tronque": "[{\"hero\":",
  });
  for (const k of ["k.obj", "k.num", "k.str", "k.nul", "k.tronque", "k.absent"]) {
    assert.deepEqual(lsArr(k, []), [], k);
    assert.equal(lsArr(k, null), null, k);
  }
});

/* ============ showCard : les formes qui plantaient l'Aperçu au boot ============ */
function makeShowCard(cards, mode) {
  const code = slice(script, "const SIMPLE_CARDS=", "function segModeHTML")
    + "let state={mode:" + JSON.stringify(mode || "simple") + ",cards:undefined};"
    + "function setCards(c){state.cards=c}";
  const f = new Function(code + ";return {showCard, setCards, isSimple}");
  const api = f();
  api.setCards(cards);
  return api;
}

test("showCard : cards objet ou nombre (le plantage d'origine) → aucun plantage, cartes visibles", () => {
  for (const bad of [{ hero: true }, 42, "hero"]) {
    const { showCard } = makeShowCard(bad);
    assert.doesNotThrow(() => showCard("hero"));
    assert.equal(showCard("hero"), true, "forme invalide = tout visible, comme cards=null");
  }
});

test("showCard : cards tableau → comportement inchangé", () => {
  const { showCard } = makeShowCard(["hero", "sms"]);
  assert.equal(showCard("hero"), true);
  assert.equal(showCard("solde"), false);
  assert.equal(showCard("flow"), false, "hors univers Simple");
  const all = makeShowCard(null);
  assert.equal(all.showCard("solde"), true, "null = tout visible");
});

/* ============ knownDrops : les formes qui plantaient Santé ============ */
function makeDrops(store, localPhotos) {
  const pre = 'const LS_DROPS="goodone.dropLog";'
    + "let __store=" + JSON.stringify(store) + ";let __written=null;"
    + "const localStorage={getItem:k=>(k in __store?__store[k]:null),setItem:(k,v)=>{if(k===LS_DROPS)__written=v},removeItem:()=>{}};"
    + "let state={localPhotos:" + JSON.stringify(localPhotos || []) + ",data:null};";
  const code = pre
    + slice(script, "const lsGet=", "const ssGet=")
    + slice(script, "function localSeries", "function dropLogHTML")
    + "function getWritten(){return __written}";
  return new Function("parseDate", code + ";return {knownDrops, getWritten}")(parseDate);
}
const PHOTOS_CHUTE = [
  { measuredAt: "2026-12-11T17:40:00-05:00", registered: true },
  { measuredAt: "2026-12-11T17:42:00-05:00", registered: false },
  { measuredAt: "2026-12-11T17:44:00-05:00", registered: false },
  { measuredAt: "2026-12-11T17:59:00-05:00", registered: true },
];

test("knownDrops : dropLog objet ou chaîne (le plantage d'origine) → aucun plantage, chutes reconstruites", () => {
  for (const bad of [JSON.stringify({ from: "2026-12-11T10:00:00-05:00" }), JSON.stringify("chute")]) {
    const { knownDrops } = makeDrops({ "goodone.dropLog": bad }, PHOTOS_CHUTE);
    let list;
    assert.doesNotThrow(() => { list = knownDrops(); });
    assert.equal(list.length, 1);
    assert.equal(list[0].from, "2026-12-11T22:42:00.000Z");
  }
});

test("knownDrops : entrées valides du journal conservées et fusionnées", () => {
  const garde = JSON.stringify([{ from: "2026-12-10T09:00:00.000Z", to: "2026-12-10T09:05:00.000Z" }]);
  const { knownDrops, getWritten } = makeDrops({ "goodone.dropLog": garde }, PHOTOS_CHUTE);
  const list = knownDrops();
  assert.equal(list.length, 2, "l'ancienne chute reste, la nouvelle s'ajoute");
  assert.equal(list[0].from, "2026-12-10T09:00:00.000Z");
  assert.ok(JSON.parse(getWritten()).length === 2, "le journal réécrit contient les deux");
});

/* ============ savedViewsHTML : les formes qui plantaient Appels ============ */
function makeViews(views) {
  const esc = (v) => String(v == null ? "" : v);
  const code = "let state={views:undefined};"
    + "function setViews(v){state.views=v}"
    + slice(script, "function chipsHTML", "function callStatusKey")
    + "return {savedViewsHTML, setViews}";
  const api = new Function("esc", code)(esc);
  api.setViews(views);
  return api;
}

test("savedViewsHTML : views objet ou chaîne (le plantage d'origine) → aucun plantage", () => {
  for (const bad of [{ calls: [] }, "vue", 42]) {
    const { savedViewsHTML } = makeViews(bad);
    assert.doesNotThrow(() => savedViewsHTML("calls"));
    assert.ok(savedViewsHTML("calls").includes("Enregistrer la vue"));
  }
});

test("savedViewsHTML : views tableau → puces inchangées", () => {
  const { savedViewsHTML } = makeViews([{ n: "Matin", c: "calls" }, { n: "Autre", c: "sms" }]);
  const h = savedViewsHTML("calls");
  assert.ok(h.includes("Matin") && !h.includes("Autre"));
});

/* ============ Gardes de source : l'init normalise les clés-tableaux ============ */
test("init : views, cards, audit et photos passent par lsArr", () => {
  assert.ok(script.includes("views:lsArr(LS_VIEWS,[])"), "views non normalisé");
  assert.ok(script.includes("cards:lsArr(LS_CARDS,null)"), "cards non normalisé");
  assert.ok(script.includes("audit:lsArr(LS_AUDIT,[])"), "audit non normalisé");
  assert.ok(script.includes("localPhotos:lsArr(LS_PHOTOS,[])"), "photos non normalisé");
  assert.ok(script.includes("lsArr(LS_DROPS,[])"), "knownDrops non tolérant");
  assert.ok(script.includes("return!Array.isArray(state.cards)||state.cards.includes(id)"), "showCard non durci");
});
